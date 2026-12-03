import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { attackDefenseConfiguration, resolveAttackDefense } from "../module/utils/attack-defense.mjs";
import { resolveEquipment } from "../module/utils/equipment-resolution.mjs";
import { resolveAttackDamageDisplay } from "../module/utils/attack-damage-display.mjs";
import { collectSkillLinkCandidates, normalizeSkillLinkSearch } from "../module/utils/skill-link.mjs";
import { appendRollReference } from "../module/utils/roll-reference-resolver.mjs";

const source = readFileSync(new URL("../module/apps/attack-editor.js", import.meta.url), "utf8");

function harness() {
  const templates = [];
  const errors = [];
  const dialogs = [];
  class Dialog {
    constructor(data) { this.data = data; dialogs.push(this); }
    render() { this.rendered = true; }
    bringToTop() { this.raised = true; }
    async close() { this.closed = true; this.rendered = false; }
  }
  const setProperty = (object, path, value) => {
    const parts = path.split(".");
    const last = parts.pop();
    for (const part of parts) object = object[part] ||= {};
    object[last] = value;
  };
  const context = vm.createContext({
    Dialog, console: { error() {} }, clearTimeout, setTimeout,
    game: { i18n: { localize: key => key } },
    ui: { notifications: { error: message => errors.push(message), warn: message => errors.push(message) } },
    foundry: { utils: { deepClone: structuredClone, getProperty: (object, path) => path.split(".").reduce((value, key) => value?.[key], object), setProperty } },
    attackDefenseConfiguration, resolveEquipment, resolveAttackDamageDisplay, collectSkillLinkCandidates, normalizeSkillLinkSearch, appendRollReference,
    loadTemplates: async () => {}, renderTemplate: async (path, data) => { templates.push({ path, data }); return "<form></form>"; }
  });
  const editor = vm.runInContext(source.replace(/^import .*;\r?\n/gm, "").replace("export async function", "async function") + "\n({ openAttackEditor });", context);
  return { ...editor, templates, errors, dialogs };
}

test("editor saves base fields and explicit defenses without persisting preview bonuses", async () => {
  const h = harness();
  const updates = [];
  const original = { mode: "Corte", damage_formula: "GdB+1", skill_name: "Espada", parry_default: true, parry: "12", block_default: false, block: "0", onDamageEffects: {}, custom: "preserved" };
  const item = { update: async data => updates.push(data) };
  const dialog = await h.openAttackEditor(item, { attackType: "melee", attackId: "stable", attackData: original, isEdit: true });
  assert.equal(original.parry, "12");
  assert.equal(h.templates[0].data.draft.parry, "0");
  const fields = [
    { type: "text", dataset: { attackField: "mode" }, value: "Estocada" },
    { type: "text", dataset: { attackField: "parry" }, value: "4" },
    { type: "select-one", dataset: { attackField: "parry_mode" }, value: "fixed" }
  ];
  const form = { reportValidity: () => true, querySelector: () => null, querySelectorAll: selector => selector === "[data-attack-field]" ? fields : [] };
  dialog.element = { find: () => [form] };
  await dialog.submit(dialog.data.buttons.save);
  assert.equal(dialog.closed, true);
  assert.equal(updates[0]["system.melee_attacks.stable.parry_mode"], "fixed");
  assert.equal(updates[0]["system.melee_attacks.stable.parry"], "4");
  assert.equal(updates[0]["system.melee_attacks.stable.parry_default"], false);
  assert.equal(updates[0]["system.melee_attacks.stable.damage_formula"], undefined);
  assert.equal(updates[0]["system.melee_attacks.stable.custom"], undefined);
});

test("explicit imported defense stays selected when a reimport has no calculated GCS value", async () => {
  const h = harness();
  await h.openAttackEditor({}, {
    attackType: "melee", attackId: "a",
    attackData: { mode: "Corte", parry_mode: "imported", parry: "0", gcs_calculated_parry: "" }
  });
  const parry = h.templates[0].data.defenses.find(defense => defense.type === "parry");
  assert.equal(parry.modes.find(mode => mode.selected).value, "imported");
});

test("skill search uses a separate dialog, preserves drafts on cancel and writes only on attack save", async () => {
  const h = harness();
  let writes = 0;
  const actor = { items: [
    { id: "sword", name: "Espada", type: "skill", system: { final_nh: 14 } },
    { id: "bow", name: "Arco", type: "skill", system: { final_nh: 12 } }
  ] };
  const parent = await h.openAttackEditor({ actor, update: async () => { writes++; } }, {
    attackType: "melee", attackId: "a", attackData: { mode: "Corte", skill_name: "DX-4", damage_formula: "GdB+2" }
  });
  const input = { type: "textarea", value: "DX-4", dataset: { attackField: "skill_name" }, getClientRects: () => [] };
  const output = {};
  const form = {
    querySelector: selector => {
      if (selector === '[data-attack-field="skill_name"]' || selector === "textarea[data-attack-field='skill_name']") return input;
      if (selector === ".attack-editor-search-skill") return { focus() {} };
      if (selector === ".attack-editor-preview") return output;
      return null;
    },
    querySelectorAll: selector => selector === "[data-attack-field]" ? [input] : []
  };
  const handlers = new Map();
  parent.data.render({ find: () => [form], on: (event, selector, callback) => handlers.set(event + ":" + selector, callback) });
  const search = handlers.get("click:.attack-editor-search-skill");
  await search();
  const firstPicker = h.dialogs[1];
  await search();
  assert.equal(h.dialogs.length, 2);
  assert.equal(firstPicker.raised, true);
  await firstPicker.submit(firstPicker.data.buttons.cancel);
  assert.equal(input.value, "DX-4");
  assert.equal(writes, 0);
  await search();
  const picker = h.dialogs[2];
  const choices = h.templates.at(-1).data.skills;
  let selected = null;
  const pickerForm = { querySelector: () => selected };
  picker.element = { find: () => [pickerForm] };
  await picker.submit(picker.data.buttons.select);
  assert.equal(picker.closed, undefined);
  assert.equal(input.value, "DX-4");
  selected = { value: String(choices.findIndex(skill => skill.id === "sword")) };
  await picker.submit(picker.data.buttons.select);
  assert.equal(picker.closed, true);
  assert.equal(input.value, "DX-4, Espada");
  assert.equal(parent.closed, undefined);
  assert.equal(writes, 0);
  await search();
  const replacementPicker = h.dialogs[3];
  replacementPicker.element = { find: () => [pickerForm] };
  await replacementPicker.submit(replacementPicker.data.buttons.replace);
  assert.equal(input.value, "Espada");
  assert.equal(writes, 0);
  input.value = "";
  await search();
  const emptyPicker = h.dialogs[4];
  assert.equal(emptyPicker.data.buttons.replace, undefined);
  assert.equal(emptyPicker.data.buttons.select.label, "GUM.AttackEditor.useReference");
  emptyPicker.element = { find: () => [pickerForm] };
  await emptyPicker.submit(emptyPicker.data.buttons.select);
  assert.equal(input.value, "Espada");
  assert.equal(writes, 0);
});

test("invalid forms and failed saves keep the editor open, and ranged attacks gain no defense fields", async () => {
  const h = harness();
  let valid = false;
  let attempts = 0;
  const item = { update: async () => { attempts++; throw Error("write failed"); } };
  const dialog = await h.openAttackEditor(item, { attackType: "ranged", attackId: "a", attackData: { mode: "Tiro" } });
  assert.equal(h.templates[0].data.draft.parry_mode, undefined);
  const form = { reportValidity: () => valid, querySelector: () => null, querySelectorAll: () => [] };
  dialog.element = { find: () => [form] };
  await dialog.submit(dialog.data.buttons.save);
  assert.equal(attempts, 0);
  assert.equal(dialog.closed, undefined);
  valid = true;
  await dialog.submit(dialog.data.buttons.save);
  assert.equal(attempts, 1);
  assert.equal(dialog.closed, undefined);
  assert.deepEqual(h.errors, ["write failed"]);
  await dialog.submit(dialog.data.buttons.cancel);
  assert.equal(dialog.closed, true);
});

test("switching defense modes preserves independent fixed values and calculated adjustments", async () => {
  const h = harness();
  let saved;
  const item = { update: async data => { saved = data; } };
  const dialog = await h.openAttackEditor(item, {
    attackType: "melee", attackId: "a",
    attackData: { mode: "Corte", parry: "12", parry_default: true }
  });
  let onChange;
  const select = { type: "select-one", value: "calculated", dataset: { attackField: "parry_mode" }, addEventListener: (_name, callback) => { onChange = callback; } };
  const input = { type: "text", value: "0", dataset: { attackField: "parry" } };
  const label = {};
  const valueLabel = {};
  const row = { dataset: { defenseRow: "parry" }, querySelector: selector => ({ select, input, "[data-defense-value]": valueLabel, "[data-defense-value-label]": label })[selector] };
  const form = {
    reportValidity: () => true,
    querySelectorAll: selector => selector === "[data-defense-row]" ? [row] : selector === "[data-attack-field]" ? [select, input] : [],
    querySelector: () => null
  };
  const html = { find: () => [form], on() {} };
  dialog.element = html;
  dialog.data.render(html);
  select.value = "fixed";
  onChange();
  assert.equal(input.value, "12");
  input.value = "17";
  select.value = "calculated";
  onChange();
  assert.equal(input.value, "0");
  input.value = "-2";
  select.value = "unavailable";
  onChange();
  assert.equal(input.disabled, true);
  select.value = "fixed";
  onChange();
  assert.equal(input.value, "17");
  assert.equal(input.disabled, false);
  select.value = "calculated";
  onChange();
  assert.equal(input.value, "-2");
  await dialog.submit(dialog.data.buttons.save);
  assert.equal(saved["system.melee_attacks.a.parry_fixed"], "17");
  assert.equal(saved["system.melee_attacks.a.parry_adjustment"], "-2");
  const reopened = await h.openAttackEditor(item, {
    attackType: "melee", attackId: "a", isEdit: true,
    attackData: { mode: "Corte", parry: "-2", parry_mode: "calculated", parry_default: true, parry_fixed: "17", parry_adjustment: "-2" }
  });
  reopened.data.render(html);
  select.value = "fixed";
  onChange();
  assert.equal(input.value, "17");
});

test("preview prepares an unsaved actor copy from base data and includes equipment modifiers", async () => {
  const h = harness();
  const baseAttack = { mode: "Corte", damage_formula: "GdB+1", damage_type: "cort", parry_mode: "calculated", parry: "0", block_mode: "unavailable" };
  const actorSource = { items: [{ _id: "weapon", type: "equipment", system: {
    melee_attacks: { a: baseAttack }, eqp_modifiers: {
      fine: { name: "Qualidade", features_data: { damage: { type: "attack_property", attack_type: "melee", path: "damage_formula", operation: "add", value: 2 } } }
    }
  } }] };
  const attributes = { swing_damage: "2d6", thrust_damage: "1d6" };
  let clones = 0;
  let writes = 0;
  const actor = {
    items: [], toObject: () => structuredClone(actorSource),
    clone: ({ items }, options) => {
      assert.equal(options.save, false);
      assert.equal(options.keepId, true);
      assert.equal(items[0].system.melee_attacks.a.damage_formula, "GdB+1");
      clones++;
      const resolution = resolveEquipment(items[0].system);
      const attack = resolution.meleeAttacks.a;
      attack.final_nh = 14;
      attack.final_parry = resolveAttackDefense(attack, "parry", { nh: 14 });
      attack.final_block = resolveAttackDefense(attack, "block", { nh: 14 });
      attack.effective_damage = { main: { formula: resolveAttackDamageDisplay(attack.damage_formula, attributes), type: attack.damage_type } };
      return { system: { attributes }, items: new Map([["weapon", { system: { melee_attacks: { a: attack }, equipmentResolution: resolution } }]]) };
    }
  };
  const item = { id: "weapon", actor, update: async () => { writes++; } };
  const dialog = await h.openAttackEditor(item, { attackType: "melee", attackId: "a", attackData: baseAttack, isEdit: true });
  const output = {};
  const sources = {};
  const form = {
    querySelectorAll: () => [],
    querySelector: selector => ({ ".attack-editor-preview": output, ".attack-editor-sources": sources })[selector] || null
  };
  dialog.data.render({ find: () => [form], on() {} });
  assert.equal(clones, 1);
  assert.match(output.textContent, /2d6\+3/);
  assert.match(output.textContent, /parry 10/);
  assert.match(sources.textContent, /Qualidade/);
  assert.equal(actorSource.items[0].system.melee_attacks.a.damage_formula, "GdB+1");
  await dialog.submit(dialog.data.buttons.cancel);
  assert.equal(writes, 0);
});

test("tabs retain all fields, navigate by keyboard and reveal invalid fields before saving", async () => {
  const h = harness();
  let saved;
  const dialog = await h.openAttackEditor({ update: async data => { saved = data; } }, {
    attackType: "ranged", attackId: "a", isEdit: true,
    attackData: { mode: "Tiro", damage_formula: "1d6", groups: "" }
  });
  const buttons = ["general", "damage", "effects"].map(tab => ({
    dataset: { attackTab: tab }, attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    focus() { this.focused = true; }
  }));
  const panels = buttons.map(button => ({ dataset: { attackPanel: button.dataset.attackTab }, hidden: button.dataset.attackTab !== "general" }));
  let invalid = true;
  const fields = [
    { type: "text", dataset: { attackField: "mode" }, value: "Rajada" },
    { type: "text", dataset: { attackField: "damage_formula" }, value: "2d6+1", closest: () => panels[1], reportValidity() { this.reported = true; } },
    { type: "text", dataset: { attackField: "groups" }, value: "fogo" }
  ];
  const details = { open: false, contains: input => input === fields[1] };
  const form = {
    reportValidity: () => !invalid,
    querySelector: selector => selector === ":invalid" && invalid ? fields[1] : null,
    querySelectorAll: selector => ({
      "[data-attack-tab]": buttons, "[data-attack-panel]": panels,
      "[data-defense-row]": [], "[data-attack-field]": fields, details: [details]
    })[selector] || []
  };
  const handlers = new Map();
  const html = { find: () => [form], on: (event, selector, handler) => handlers.set(`${event}:${selector}`, handler) };
  dialog.element = html;
  dialog.data.render(html);
  handlers.get("click:[data-attack-tab]")({ currentTarget: buttons[2] });
  assert.equal(panels[0].hidden, true);
  assert.equal(panels[2].hidden, false);
  assert.equal(fields[0].value, "Rajada");
  await dialog.submit(dialog.data.buttons.save);
  assert.equal(saved, undefined);
  assert.equal(dialog.closed, undefined);
  assert.equal(panels[1].hidden, false);
  assert.equal(panels[2].hidden, true);
  assert.equal(details.open, true);
  assert.equal(fields[1].reported, true);
  handlers.get("keydown:[data-attack-tab]")({ currentTarget: buttons[1], key: "ArrowRight", preventDefault() {}, stopPropagation() {} });
  assert.equal(buttons[2].focused, true);
  assert.equal(buttons[2].attributes["aria-selected"], "true");
  invalid = false;
  await dialog.submit(dialog.data.buttons.save);
  assert.equal(saved["system.ranged_attacks.a.mode"], "Rajada");
  assert.equal(saved["system.ranged_attacks.a.damage_formula"], "2d6+1");
  assert.equal(saved["system.ranged_attacks.a.groups"], "fogo");
  assert.equal(dialog.closed, true);
});
