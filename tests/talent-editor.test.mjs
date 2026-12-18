import assert from "node:assert/strict";
import test from "node:test";
import { moveEditorTalent } from "../module/item/talent-editor.mjs";

globalThis.game = {
  user: { isGM: true },
  i18n: { localize: key => key, format: (key, values) => key + JSON.stringify(values) }
};
globalThis.foundry = {
  appv1: { sheets: { ItemSheet: class { async getData() { return {}; } } } },
  applications: { ux: { TextEditor: {} } },
  utils: { deepClone: structuredClone }
};
const { TalentTreeSheet } = await import("../module/item/talent-tree-sheet.js");

function sheet(scope, nodes, mode = "mixed") {
  const system = { scope, mode, nodes, tiers: [{ id: "base", threshold: 0 }, { id: "next", threshold: 1 }] };
  const editor = new TalentTreeSheet();
  editor.item = { system, toObject: () => ({ name: "Test", system: structuredClone(system) }) };
  editor.isEditable = true;
  return editor;
}

const gear = (id, options = {}) => ({ id, tierId: "base", reward: {
  type: "eqp_modifier", name: id, system: { points: 3 }
}, ...options });

test("editor previews replacements and independent prerequisites without changing the definition", async () => {
  const nodes = [gear("I"), gear("guard", { budget: "quantity", choices: 2 }),
    gear("II", { tierId: "next", replaces: "I", requires: ["guard", "I"] })];
  const editor = sheet("equipment", nodes);
  editor.activeId = "II";
  editor.playing = true;
  editor.selected = ["I", "guard", "II"];
  const data = await editor.getData();
  assert.equal(data.active.links.length, 2);
  assert.equal(data.active.links.filter(link => link.replacement).length, 1);
  assert.equal(data.tiers[0].nodes[0].retired, true);
  assert.equal(data.budgets.find(b => b.key === "points").drafted, 6);
  assert.equal(data.budgets.find(b => b.key === "quantity").drafted, 2);
  editor.grants.quantity = 1;
  assert.deepEqual((await editor.getData()).pendingIds, ["I"]);
  await editor._updateObject();
  assert.deepEqual(editor.draft.system.nodes, nodes);
});

test("moving a card preserves its ID, links and stored reward", () => {
  const a = gear("a"), b = gear("b", { requires: ["a"] });
  const system = sheet("equipment", [a, b]).item.system;
  moveEditorTalent(system, "b", "base", "a");
  assert.deepEqual(system.nodes, [b, a]);
  moveEditorTalent(system, "b", "next");
  assert.equal(system.nodes.at(-1), b);
  assert.equal(b.tierId, "next");
  assert.deepEqual(b.requires, ["a"]);
  moveEditorTalent(system, "b", "unknown");
  assert.equal(b.tierId, "next");
});

test("the inspector keeps scope-specific controls and supports empty definitions", async () => {
  const empty = await sheet("actor", [], "points").getData();
  assert.equal(empty.settings, true);
  assert.equal(empty.modes.mixed, undefined);
  for (const [scope, type, field] of [
    ["actor", "advantage", "inheritEnabled"], ["equipment", "spell", "usesEnergy"],
    ["trait", "modifier", "traitModifier"], ["power", "modifier", "traitModifier"],
    ["spell", "effect", "activationTrigger"]
  ]) {
    const app = sheet(scope, [{ id: "a", tierId: "base", reward: { type, system: { points: 1 } },
      effect: { trigger: "success", recipient: "target" } }], scope === "actor" ? "quantity" : "mixed");
    const data = await app.getData();
    assert.equal(data.active[field], true, scope);
    assert.equal(data.active.id, "a");
    assert.equal(data.canChangeScope, false);
  }
});

test("editor refreshes clean drafts, preserves conflicts and verifies writes", async t => {
  const editor = sheet("equipment", [gear("one")], "points");
  const notices = [];
  const notify = key => notices.push(key);
  globalThis.ui = { notifications: { warn: notify, info: notify, error: notify } };
  t.after(() => { delete globalThis.ui; });
  editor.form = { querySelectorAll: () => [] };
  editor.render = () => {};
  let writes = 0;
  editor.item.update = async () => { writes++; };
  await editor.getData();
  editor.item.system.tiers.push({ id: "new", threshold: 2 });
  assert.equal((await editor.getData()).tiers.length, 3);
  editor.draft.name = "Local";
  editor.item.system.tiers.push({ id: "other", threshold: 3 });
  await editor.getData();
  await editor._updateObject();
  assert.equal(notices.at(-1), "GUM.Talents.EditorConflict");
  assert.equal(writes, 0);
  assert.equal(editor.item.system.tiers.length, 4);
  assert.equal(editor.draft.name, "Local");
  editor.item.system.tiers.pop();
  await editor._updateObject();
  assert.equal(writes, 1);
  assert.equal(notices.at(-1), "GUM.Talents.EditorWriteFailed");
  assert.equal(editor.draft.name, "Local");
  editor.item.update = async data => { editor.item.toObject = () => structuredClone(data); };
  await editor._updateObject();
  assert.equal(notices.at(-1), "GUM.Talents.Saved");
  assert.equal(editor.draft, null);
});
