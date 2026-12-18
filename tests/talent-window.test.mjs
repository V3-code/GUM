import assert from "node:assert/strict";
import test from "node:test";

globalThis.Application = class {};
globalThis.TextEditor = {};
globalThis.foundry = { utils: { deepClone: structuredClone } };
globalThis.game = {
  user: { isGM: true },
  i18n: { lang: "en", localize: key => key, format: (key, values) => key + JSON.stringify(values) }
};
const { TalentTreeWindow } = await import("../module/apps/talent-tree-window.js");

async function preview(type, scope, mode, reward, options = {}) {
  const tree = { uuid: "Item.tree", type: "talent_tree", system: {
    scope, mode, tiers: [{ id: "base", threshold: 0 }],
    nodes: [{ id: "first", tierId: "base", sourceUuid: "Item.first", reward, ...options },
      { id: "second", tierId: "base", sourceUuid: "Item.second", reward, requires: ["first"] }]
  } };
  globalThis.fromUuid = async () => tree;
  const subject = {
    type, items: [{ type: reward.type }], parent: { documentName: "Actor" },
    system: { points: type === "disadvantage" ? -20 : 20, points_skill: 2 },
    getFlag: () => [{ uuid: tree.uuid, grants: { points: 20, quantity: 4 }, acquisitions: [] }]
  };
  const app = new TalentTreeWindow(subject);
  app.drafts.set(tree.uuid, ["first"]);
  const data = await app.getData();
  assert.equal(data.valid, true);
  assert.equal(data.changes.length, 1);
  assert.equal(data.relationships[0].numeral, "I");
  assert.deepEqual(data.relationships[0].sections.map(s => s.key), ["Unlocks"]);
  assert.equal(data.relationships[1].sections[0].entries[0].met, true);
  for (const row of data.budgets) assert.equal(row.total - row.invested, row.balance);
  return data;
}

test("character trees separate choice expenditure from native points and retain GM linking", async () => {
  const reward = { type: "advantage", name: "Voice", system: { points: 5 } };
  const choices = await preview("character", "actor", "quantity", reward);
  assert.equal(choices.budgets[0].invested, 1);
  assert.equal(choices.changes[0].price, "GUM.Talents.OneChoice");
  assert.match(choices.relationships[0].itemPrice, /"points":5/);
  assert.equal(choices.relationships[0].canLink, true);
  const points = await preview("character", "actor", "points", reward);
  assert.equal(points.budgets[0].invested, 5);
  assert.equal(points.relationships[0].itemPrice, null);
});

test("traits and powers keep their own cost previews independent of the mixed tree budget", async () => {
  const reward = { type: "modifier", name: "Surge", system: { cost: "+50%", points: 2 } };
  for (const type of ["advantage", "disadvantage", "power"]) {
    const data = await preview(type, type === "power" ? "power" : "trait", "mixed", reward, { budget: "points" });
    assert.deepEqual(data.budgets.map(b => b.invested), [0, 2]);
    assert.match(data.traitCostPreview, type === "power" ? /PowerAcquisitionPreview/ : /TraitCostPreview/);
    assert.match(data.traitCostPreview, type === "disadvantage" ? /"after":-30/ : /"after":30/);
  }
});

test("spell trees show activation and recipient without a trait cost preview", async () => {
  const data = await preview("spell", "spell", "mixed", { type: "effect", name: "Flash", system: {} },
    { effect: { trigger: "success", recipient: "target" }, budget: "quantity", choices: 2 });
  assert.deepEqual(data.budgets.map(b => b.invested), [2, 0]);
  assert.match(data.relationships[0].activationLabel, /success.*Target/);
  assert.equal(data.traitCostPreview, null);
});

test("a GM sees the saved version, compatibility warning and legacy recovery list", async () => {
  const definition = { name: "Leadership", uuid: "Item.leadership",
    system: { mode: "points", tiers: [{ id: "start", threshold: 0 }], nodes: [] } };
  const record = { uuid: definition.uuid, definition, definitionVersion: 3, name: definition.name,
    grants: { points: 5, quantity: 0 }, acquisitions: [] };
  const subject = { items: [], getFlag: () => [record] };
  globalThis.fromUuid = async () => ({ ...definition, type: "talent_tree", system: { ...definition.system, mode: "quantity" } });
  const app = new TalentTreeWindow(subject);
  const view = await app.getData();
  assert.equal(view.version, 3);
  assert.equal(view.tree.system.mode, "points");
  assert.equal(view.syncProblem, "GUM.Talents.VersionBudgetConflict");
  globalThis.fromUuid = async () => null;
  assert.equal((await app.getData()).localCopy, true);
  delete record.definition;
  delete record.definitionVersion;
  record.acquisitions.push({ name: "Voice", nodeId: "v", points: 2 });
  const archived = await app.getData();
  assert.equal(archived.recovery, true);
  assert.equal(archived.archived[0].name, "Voice");
  assert.equal(archived.valid, false);
});

test("the sidebar compares current and acquired levels without repricing an edited item", async () => {
  const reward = { type: "advantage", name: "Voice", system: { points: 10, level: 2 } };
  const definition = { uuid: "Item.tree", name: "Leadership", system: { mode: "points", scope: "actor",
    tiers: [{ id: "start", threshold: 0 }], nodes: [{ id: "voice", tierId: "start", reward }] } };
  const record = { uuid: definition.uuid, definition, grants: { points: 15, quantity: 0 },
    acquisitions: [{ name: reward.name, nodeId: "voice", itemId: "a", level: 2, payment: { budget: "points", amount: 10 } }] };
  globalThis.fromUuid = async () => null;
  const items = new Map([["a", { ...reward, system: { points: 18, level: 3 } }]]);
  const app = new TalentTreeWindow({ items, getFlag: () => [record] });
  const data = await app.getData();
  assert.equal(data.relationships[0].difference.acquiredLevel, 2);
  assert.equal(data.relationships[0].difference.currentLevel, 3);
  assert.equal(data.budgets[0].balance, 5);
  items.get("a").system.level = 2;
  assert.equal((await app.getData()).relationships[0].difference, undefined);
});
