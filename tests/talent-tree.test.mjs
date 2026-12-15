import test from "node:test";
import assert from "node:assert/strict";
import { canRevokeTalent, evaluateTalentDraft, prepareTalentReward, validateTalentDefinition } from "../module/utils/talent-tree.mjs";
import { enrollInTalentTree, grantTalentBudget, linkTalentItem, purchaseTalents, revokeTalent, talentPurchaseSignature } from "../module/services/talent-tree-service.mjs";

const tiers = [{ id: "start", threshold: 0 }, { id: "trained", threshold: 5 }, { id: "veteran", threshold: 9 }];
const talent = (id, points, tierId = "start", requires = "") => ({ id, tierId, requires, level: null,
  reward: { name: id, type: "advantage", system: { points } } });
const nodes = [talent("voice", 2), talent("presence", 3), talent("order", 3, "trained", "voice"),
  talent("effort", 4, "trained", "presence"), talent("command", 6, "veteran", "order"), talent("rescue", 5, "veteran", "effort")];
const tree = { mode: "points", selfEnroll: true, tiers, nodes };
const enrollment = { grants: { points: 9, quantity: 3 }, acquisitions: [] };

test("a point draft unlocks tiers before confirming while retaining unmet requirements", () => {
  const initial = evaluateTalentDraft(tree, enrollment, []);
  assert.equal(initial.status.get("voice").state, "available");
  assert.equal(initial.status.get("effort").state, "blocked");
  const draft = evaluateTalentDraft(tree, enrollment, ["voice", "presence", "effort"]);
  assert.equal(draft.valid, true);
  assert.equal(draft.drafted, 9);
  assert.equal(draft.balance, 0);
  assert.equal(draft.status.get("rescue").reason, "NeedsBalance");
  assert.equal(draft.status.get("command").reason, "NeedsTalent");
  assert.equal(evaluateTalentDraft(tree, enrollment, ["presence", "effort"]).valid, false);
  assert.equal(evaluateTalentDraft(tree, enrollment, ["effort", "presence", "voice"]).valid, true);
});

test("the native cost uses the configured level and leaves the source immutable", () => {
  const node = talent("command", 0, "veteran");
  Object.assign(node.reward.system, { can_level: true, points_per_level: 3, level: 1 });
  node.level = 2;
  const { reward, points } = prepareTalentReward(node);
  assert.equal(reward.system.level, 2);
  assert.equal(points, 6);
  assert.equal(node.reward.system.level, 1);
  const spell = { level: 2, reward: { type: "spell", system: { points: 1, difficulty: "M", auto_points: true } } };
  assert.equal(prepareTalentReward(spell).points, 8);
  assert.equal(prepareTalentReward({ ...spell, reward: { ...spell.reward, system: { ...spell.reward.system, auto_points: false } } }).points, 1);
});

test("quantity mode counts linked talents toward tiers while leaving their balance intact", () => {
  const quantityTree = { ...tree, mode: "quantity", tiers: [{ id: "start", threshold: 0 }, { id: "trained", threshold: 2 }] };
  const linked = { ...enrollment, acquisitions: [{ nodeId: "voice", points: 0, waived: true }] };
  const draft = evaluateTalentDraft(quantityTree, linked, ["presence", "effort"]);
  assert.equal(draft.valid, true);
  assert.equal(draft.drafted, 2);
  assert.equal(draft.balance, 1);
});

test("definitions reject cycles and corrections preserve dependent acquisitions", () => {
  assert.equal(validateTalentDefinition(tiers, nodes), null);
  assert.equal(validateTalentDefinition(tiers, [talent("a", 2, "start", "b"), talent("b", 2, "start", "a")]), "InvalidPrerequisite");
  const record = { acquisitions: [{ nodeId: "voice", points: 2 }, { nodeId: "presence", points: 3 }, { nodeId: "effort", points: 4 }] };
  assert.equal(canRevokeTalent(tree, record, "presence"), false);
  assert.equal(canRevokeTalent(tree, record, "voice"), false);
  assert.equal(canRevokeTalent(tree, record, "effort"), true);
});

test("shared definitions support independent actors and undo only the purchased item", async t => {
  const definition = { name: "Leadership", uuid: "Item.leadership", type: "talent_tree", system: tree,
    ownership: { default: 2 }, testUserPermission: () => true };
  let id = 0;
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => `id${++id}` } };
  globalThis.fromUuid = async () => definition;
  globalThis.game = { user: { isGM: true } };
  globalThis.CONST = { DOCUMENT_OWNERSHIP_LEVELS: { OBSERVER: 2 } };
  t.after(() => { for (const key of ["foundry", "fromUuid", "game", "CONST"]) delete globalThis[key]; });
  const makeActor = uuid => ({
    uuid, isOwner: true, items: Object.assign(new Map(), { find(predicate) { return [...this.values()].find(predicate); } }),
    records: [], getFlag() { return this.records; },
    async setFlag(namespace, key, records) { this.records = records; },
    async createEmbeddedDocuments(type, records) {
      return records.map(data => {
        const item = { ...data, id: data._id, toObject: () => data };
        this.items.set(item.id, item);
        return item;
      });
    },
    async deleteEmbeddedDocuments(type, ids) { ids.forEach(itemId => this.items.delete(itemId)); }
  });
  const first = makeActor("Actor.first");
  const second = makeActor("Actor.second");
  await enrollInTalentTree(first, definition.uuid);
  await enrollInTalentTree(second, definition.uuid);
  await grantTalentBudget(first, definition.uuid, 9);
  const selection = ["voice", "presence", "effort"];
  const plan = evaluateTalentDraft(tree, first.records[0], selection);
  const signature = talentPurchaseSignature(tree.mode, plan.pending);
  assert.equal(await purchaseTalents(first, definition.uuid, selection, signature), undefined);
  assert.equal(first.items.size, 3);
  assert.equal(second.records[0].grants.points, 0);
  assert.equal(await purchaseTalents(first, definition.uuid, selection, signature), "DraftChanged");
  assert.equal(await revokeTalent(first, definition.uuid, "effort"), undefined);
  assert.equal(first.items.size, 2);
  assert.equal(evaluateTalentDraft(tree, first.records[0], []).balance, 4);
  const remaining = evaluateTalentDraft(tree, first.records[0], ["effort"]);
  const updatedSignature = talentPurchaseSignature(tree.mode, remaining.pending);
  const saveFailure = t.mock.method(first, "setFlag", async () => { throw new Error("save failed"); });
  await assert.rejects(purchaseTalents(first, definition.uuid, ["effort"], updatedSignature), /save failed/);
  assert.equal(first.items.size, 2);
  saveFailure.mock.restore();
  assert.equal(await purchaseTalents(first, definition.uuid, ["effort"], updatedSignature), undefined);
  assert.equal(first.items.size, 3);
  second.items.set("existing", { id: "existing", name: "Existing trait", type: "advantage" });
  assert.equal(await linkTalentItem(second, definition.uuid, "voice", "existing"), undefined);
  assert.equal(second.items.size, 1);
  assert.equal(await revokeTalent(second, definition.uuid, "voice"), undefined);
  assert.equal(second.items.has("existing"), true);
});
