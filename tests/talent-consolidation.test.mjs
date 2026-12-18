import test from "node:test";
import assert from "node:assert/strict";
import { talentLedgerIssues } from "../module/utils/talent-tree.mjs";
import { inspectTalentTrees } from "../module/services/talent-integrity.mjs";
import { talentVersionState, talentReview, syncTalentDefinition } from "../module/services/talent-tree-service.mjs";
import { deletionProgress, deleteSheetItems, installTalentDeletionGuard } from "../module/services/talent-deletion.mjs";

const node = (id, more = {}) => ({ id, tierId: "base", reward: { name: id, type: "advantage", img: "a.png",
  system: { level: 1, points: 5, description: "old" } }, ...more });
const purchase = (nodeId, amount = 5) => ({ nodeId, name: nodeId, level: 1, requires: [], itemId: nodeId,
  payment: { budget: "points", amount } });
const definition = () => ({ name: "Path", uuid: "Item.path", system: { scope: "actor", mode: "points",
  tiers: [{ id: "base", threshold: 0 }, { id: "high", threshold: 5 }],
  nodes: [node("a"), node("b"), node("c", { tierId: "high" })] } });
function setup(t) {
  const saved = definition();
  const live = { ...structuredClone(saved), type: "talent_tree" };
  globalThis.game = { user: { isGM: true }, i18n: { format: (key, params) => key + JSON.stringify(params) } };
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => "nonce", escapeHTML: s => s.replaceAll("<", "&lt;") } };
  globalThis.fromUuid = async uuid => uuid === saved.uuid ? live : null;
  globalThis.ui = { notifications: { info() {}, warn() {} } };
  t.after(() => {
    for (const key of ["game", "foundry", "fromUuid", "Dialog", "ui"]) delete globalThis[key];
  });
  const record = { uuid: saved.uuid, name: saved.name, definition: saved, grants: { points: 10, quantity: 0 },
    acquisitions: [purchase("a"), purchase("b")] };
  const actor = { name: "Test", uuid: "Actor.test", documentName: "Actor", isOwner: true,
    items: new Map(saved.system.nodes.map(n => [n.id, { ...structuredClone(n.reward), id: n.id }])),
    records: [record], getFlag() { return this.records; },
    async setFlag(ns, key, rows) { this.records = structuredClone(rows); } };
  return { actor, record, live };
}

test("cosmetic, future price and valid rule changes preserve paid amounts and the installed item", async t => {
  const { actor, record, live } = setup(t);
  const original = structuredClone(actor.items);
  const b = live.system.nodes[1];
  Object.assign(b.reward, { name: "Corrected", img: "new.png" });
  Object.assign(b.reward.system, { description: "new", points: 12 });
  Object.assign(b, { requires: ["a"], exclusiveGroup: "Branch", tierId: "high" });
  const state = await talentVersionState(actor, record);
  assert.equal(state.problem, null);
  assert.equal(await syncTalentDefinition(actor, record.uuid, talentReview(state.tree, record), state.target), undefined);
  const updated = actor.records[0];
  assert.equal(updated.definition.system.nodes[1].reward.system.points, 12);
  assert.equal(updated.acquisitions[1].payment.amount, 5);
  assert.equal(updated.acquisitions[1].name, "b");
  assert.deepEqual(updated.acquisitions[1].requires, ["a"]);
  assert.equal(updated.acquisitions[1].exclusiveGroup, "Branch");
  assert.deepEqual(actor.items, original);
  assert.deepEqual((await inspectTalentTrees(actor)).findings, []);
});

test("incompatible level, exclusivity, replacement, threshold and dependency changes stay blocked", async t => {
  const { actor, record, live } = setup(t);
  for (const patch of [
    ([a]) => { a.reward.system.level = 2; },
    ([a, b]) => { a.exclusiveGroup = "Foco"; b.exclusiveGroup = " foco "; },
    ([a, b]) => { b.replaces = a.id; },
    ([a, b]) => { a.tierId = b.tierId = "high"; },
    ([a]) => { a.requires = ["c"]; },
    ([a, b]) => { a.requires = ["b"]; b.requires = ["a"]; }
  ]) {
    live.system = structuredClone(record.definition.system);
    patch(live.system.nodes);
    assert.equal((await talentVersionState(actor, record)).problem, "VersionNodeConflict");
  }
});

test("diagnosis catches exclusivity even when ordinary purchases would never allow it", async t => {
  const { actor, record } = setup(t);
  for (const entry of record.acquisitions) entry.exclusiveGroup = "Foco";
  actor.items.get("c").flags = { gum: { talentGrant: { treeUuid: record.uuid, nodeId: "c" } } };
  const before = structuredClone(record);
  const { findings } = await inspectTalentTrees(actor);
  assert.deepEqual(findings.map(row => row.key), ["ExclusiveConflict", "OrphanBenefit"]);
  assert.ok(findings.every(row => row.severity === "error"));
  assert.deepEqual(record, before);
});

test("tiers use reachable historical spending and replacement chains exclude siblings only", () => {
  const tree = definition().system;
  const record = { acquisitions: [purchase("c"), purchase("a", 4)] };
  assert.equal(talentLedgerIssues(tree, record)[0].key, "UnfundedTier");
  record.acquisitions[1].payment.amount = 5;
  assert.deepEqual(talentLedgerIssues(tree, record), []);
  tree.scope = "equipment";
  for (const n of tree.nodes) n.exclusiveGroup = "rank";
  tree.nodes[1].replaces = "a";
  tree.nodes[2].replaces = "b";
  record.acquisitions = tree.nodes.map(n => ({ ...purchase(n.id), replaces: n.replaces }));
  assert.deepEqual(talentLedgerIssues(tree, record), []);
  record.acquisitions[2].replaces = tree.nodes[2].replaces = "a";
  assert.deepEqual(talentLedgerIssues(tree, record).map(r => r.key), ["ExclusiveConflict", "BrokenReplacement"]);
});

test("orphaned attachments and impossible charge costs are reported, empty batteries are allowed", async t => {
  setup(t);
  const record = { uuid: "Item.gear", grants: { points: 5 }, acquisitions: [
    { nodeId: "flash", ability: { energy: { source: "charges", cost: 2 } } }
  ] };
  const item = { type: "equipment", getFlag: () => [record], system: { quantity: 1, location: "carried",
    eqp_modifiers: { manual: {}, lost: { name: "lost", talentGrant: { treeUuid: "Item.gear", nodeId: "missing" } } },
    stateEffectGroups: { missing: { equipmentUpgrade: true }, manual: {} } } };
  const keys = async () => (await inspectTalentTrees(item)).findings.map(f => f.key);
  assert.deepEqual(await keys(), ["TreeUnavailable", "EquipmentNeedsCharges", "OrphanBenefit", "OrphanBenefit"]);
  Object.assign(item.system, { uses_mode: "charges", current_uses: 0, max_uses: 1 });
  assert.ok((await keys()).includes("EquipmentChargeCapacity"));
  item.system.max_uses = 2;
  assert.deepEqual(await keys(), ["TreeUnavailable", "OrphanBenefit", "OrphanBenefit"]);
});

test("deletion confirms the whole batch once, preserves Foundry vetoes and cancels stale reviews", async t => {
  const { actor, record } = setup(t);
  class Item { static async _preDeleteOperation(items, options) { if (options.veto) return false; } }
  installTalentDeletionGuard(Item);
  installTalentDeletionGuard(Item);
  const bag = { id: "bag", uuid: "Actor.test.Item.bag", parent: actor, name: "Bag" };
  const ring = { id: "ring", uuid: "Actor.test.Item.ring", parent: actor, name: "<Ring>", getFlag: () => [record] };
  const items = [bag, ring];
  items.forEach(item => actor.items.set(item.id, item));
  record.grants.quantity = 3;
  record.acquisitions[1].payment = { budget: "quantity", amount: 2 };
  assert.deepEqual(deletionProgress(items), [{ name: "<Ring>", trees: 1, count: 2, points: 5, quantity: 2, leftPoints: 5, leftQuantity: 1 }]);
  let dialogs = 0, deletes = 0;
  actor.deleteEmbeddedDocuments = async (type, ids, options) => {
    if (await Item._preDeleteOperation(items, options) === false) return [];
    deletes++;
    return items;
  };
  game.i18n.localize = key => key;
  let confirm = () => ++dialogs === 1;
  globalThis.Dialog = class {
    constructor(data) { this.data = data; }
    render() {
      const { content, buttons, close } = this.data;
      assert.equal(this.data.default, "cancel");
      assert.match(content, /&lt;Ring>/);
      assert.ok(content.includes(`<td>5</td><td>${record.grants.points - 5}</td>`));
      assert.match(content, /<td>2<\/td><td>1<\/td>/);
      buttons[confirm() ? "apply" : "cancel"].callback();
      close();
    }
  };
  await deleteSheetItems(actor, items, {});
  assert.equal(dialogs, 1);
  assert.equal(deletes, 1);
  assert.equal(await Item._preDeleteOperation(items, {}), false);
  assert.equal(await Item._preDeleteOperation(items, { veto: true }), false);
  assert.equal(await Item._preDeleteOperation([bag], {}), undefined);
  assert.equal(dialogs, 2);
  confirm = () => { record.grants.points++; return true; };
  await deleteSheetItems(actor, items, {});
  assert.equal(deletes, 1);
  assert.equal(await Item._preDeleteOperation([ring], {}), false);
});
