import test from "node:test";
import assert from "node:assert/strict";
import { talentRewardSnapshot, purchaseTalents, talentPurchaseSignature, revokeTalent } from "../module/services/talent-tree-service.mjs";
import { inspectTalentTrees, talentDifferences } from "../module/services/talent-integrity.mjs";
import { evaluateTalentDraft } from "../module/utils/talent-tree.mjs";

const definition = (id, scope, nodes = []) => ({ uuid: "Item." + id, name: id,
  system: { mode: "points", scope, tiers: [{ id: "base", threshold: 0 }], nodes } });
const ledger = tree => ({ uuid: tree.uuid, name: tree.name, definition: tree, grants: { points: 10, quantity: 0 }, acquisitions: [] });
function setup(t) {
  globalThis.game = { user: { isGM: true } };
  globalThis.fromUuid = async () => null;
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => "reward" } };
  t.after(() => { for (const key of ["game", "fromUuid", "foundry"]) delete globalThis[key]; });
}

function source(type = "advantage", scope = "trait") {
  const record = ledger(definition("Elements", scope));
  record.revision = "discard";
  record.acquisitions.push({ nodeId: "fire", modifierId: "mod", effectLink: { collection: "stateEffectGroups", id: "bonus" } });
  return { toObject: () => ({ type, name: "Magic", flags: { gum: { talentTrees: [record], talentGrant: { nodeId: "other" } } },
    system: { points: 2, level: 2, modifiers: { mod: { name: "Fire" } }, stateEffectGroups: { bonus: {}, native: {} } } }) };
}

test("inheritance is limited to compatible permanent item trees and strips purchased attachments", t => {
  setup(t);
  for (const [type, scope] of [["advantage", "trait"], ["power", "power"], ["spell", "spell"]]) {
    const { reward, inheritedTrees } = talentRewardSnapshot(source(type, scope));
    assert.deepEqual(Object.keys(reward.system.modifiers), []);
    assert.deepEqual(Object.keys(reward.system.stateEffectGroups), ["native"]);
    assert.equal(inheritedTrees.length, 1);
    assert.deepEqual(inheritedTrees[0].grants, { points: 0, quantity: 0 });
    assert.deepEqual(inheritedTrees[0].acquisitions, []);
    assert.equal(inheritedTrees[0].revision, undefined);
    assert.equal(inheritedTrees[0].definition.system.scope, scope);
    assert.deepEqual(talentRewardSnapshot(source(type, scope), "equipment").inheritedTrees, []);
  }
  assert.deepEqual(talentRewardSnapshot(source("spell", "trait")).inheritedTrees, []);
  assert.deepEqual(talentRewardSnapshot(source("skill", "trait")).inheritedTrees, []);
});

for (const inheritTrees of [true, false]) test("actor reward and nested revocation, inheritance=" + inheritTrees, async t => {
  setup(t);
  const node = { id: "magic", tierId: "base", inheritTrees, ...talentRewardSnapshot(source()) };
  const tree = definition("Path", "actor", [node]);
  const actor = {
    documentName: "Actor", uuid: "Actor.test", name: "Test", isOwner: true,
    items: Object.assign(new Map(), { find: () => null }),
    records: [ledger(tree)], getFlag() { return this.records; },
    async setFlag(ns, key, data) { this.records = structuredClone(data); },
    async createEmbeddedDocuments(type, docs) {
      return docs.map(data => {
        const item = { ...data, id: data._id, getFlag() { return this.flags.gum.talentTrees; }, toObject: () => data };
        this.items.set(item.id, item);
        return item;
      });
    },
    async deleteEmbeddedDocuments(type, ids) { for (const id of ids) this.items.delete(id); }
  };
  const draft = evaluateTalentDraft(tree.system, actor.records[0], ["magic"]);
  const signature = talentPurchaseSignature("points", draft.pending);
  assert.equal(await purchaseTalents(actor, tree.uuid, ["magic"], signature), undefined);
  const item = actor.items.get("reward");
  assert.equal(item.getFlag()?.length ?? 0, inheritTrees ? 1 : 0);
  const original = structuredClone(actor.records);
  item.system.level = 3;
  item.name = "Magic III";
  const report = await inspectTalentTrees(actor);
  assert.equal(report.trees, inheritTrees ? 2 : 1);
  const change = report.findings.find(row => row.key === "ChangedOnSheet");
  assert.equal(change.difference.currentLevel, 3);
  assert.equal(change.difference.acquiredLevel, 2);
  assert.equal(change.difference.currentName, item.name);
  assert.deepEqual(actor.records, original);
  if (inheritTrees) {
    item.getFlag()[0].grants.points = 3;
    assert.equal(await revokeTalent(actor, tree.uuid, node.id), "NestedTreeProgress");
    assert.equal(actor.items.size, 1);
    assert.equal(node.inheritedTrees[0].grants.points, 0);
    item.getFlag()[0].grants.points = 0;
  }
  assert.equal(await revokeTalent(actor, tree.uuid, node.id), undefined);
  assert.equal(actor.items.size, 0);
});

test("integrity review identifies lost links and ignores replaced ranks; only GMs may run it", async t => {
  setup(t);
  const tree = definition("Armor", "equipment", [{ id: "I" }, { id: "II" }, { id: "effect" }]);
  const record = ledger(tree);
  record.acquisitions = [
    { nodeId: "I", modifierId: "old" },
    { nodeId: "II", modifierId: "new", replaces: "I", level: 2 },
    { nodeId: "effect", effect: { effectUuid: "Item.missing" }, effectLink: { collection: "stateEffectGroups", id: "e" } }
  ];
  const owner = { name: "Vest", type: "equipment", system: { eqp_modifiers: { new: { level: 2 } } }, getFlag: () => [record] };
  assert.equal(talentDifferences(owner, record).size, 0);
  const report = await inspectTalentTrees(owner);
  assert.deepEqual(report.findings.map(x => x.key), ["LocalVersion", "BrokenAttachment", "UnavailableEffect"]);
  game.user.isGM = false;
  assert.equal(await inspectTalentTrees(owner), null);
});
