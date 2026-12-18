import test from "node:test";
import assert from "node:assert/strict";
import { adminOptions, planTalentAdmin, applyTalentAdmin, versionChanges } from "../module/services/talent-administration.mjs";

function setup(t) {
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => "generated" } };
  globalThis.game = { user: { isGM: true } };
  t.after(() => { delete globalThis.game; delete globalThis.foundry; });
  const node = (id, cost) => ({ id, tierId: "t", reward: { name: id, type: "advantage", system: { level: 1, points: cost } } });
  const definition = { name: "Path", uuid: "Item.path", system: { mode: "points", scope: "actor",
    tiers: [{ id: "t", threshold: 0 }], nodes: [node("one", 2), node("two", 3), node("manual", 1)] } };
  const record = { definition, uuid: definition.uuid, name: definition.name, grants: { points: 10, quantity: 0 },
    acquisitions: definition.system.nodes.map(n => ({ nodeId: n.id, itemId: n.id, name: n.id,
      level: 1, created: n.id !== "manual", waived: n.id === "manual", payment: { budget: "points", amount: n.reward.system.points } })) };
  const actor = { isOwner: true, uuid: "Actor.x", documentName: "Actor", records: [record, { uuid: "other", acquisitions: [], grants: { points: 7 } }],
    getFlag() { return this.records; }, async setFlag(ns, key, rows) { this.records = structuredClone(rows); },
    items: Object.assign(new Map(), { find(fn) { return [...this.values()].find(fn); } }),
    async createEmbeddedDocuments(type, docs) {
      for (const d of docs) this.items.set(d._id, { ...d, id: d._id, toObject: () => structuredClone(d) });
    },
    async deleteEmbeddedDocuments(type, ids) { for (const key of ids) this.items.delete(key); }
  };
  for (const n of definition.system.nodes) {
    const flags = { gum: n.id === "manual" ? {} : { talentGrant: { treeUuid: definition.uuid, nodeId: n.id } } };
    const data = { ...structuredClone(n.reward), _id: n.id, flags };
    actor.items.set(n.id, { ...data, id: n.id, toObject: () => structuredClone(data) });
  }
  return { actor, record, definition };
}
function plan(subject, action, id) { return planTalentAdmin(subject, "Item.path", action, id); }
async function run(subject, action, id, token = plan(subject, action, id).token) {
  return applyTalentAdmin(subject, "Item.path", action, id, token);
}

test("GM can still refund, reset and detach an empty tree", async t => {
  const { actor, record } = setup(t);
  const before = structuredClone(actor.records[1]);
  const review = plan(actor, "refund");
  assert.deepEqual(review.preserved, ["manual"]);
  assert.equal(review.budgets[0].spent, 5);
  game.user.isGM = false;
  assert.deepEqual(adminOptions(actor, record), []);
  assert.equal(await run(actor, "refund", undefined, review.token), "NoPermission");
  game.user.isGM = true;
  assert.equal(await run(actor, "refund"), undefined);
  assert.deepEqual([...actor.items.keys()], ["manual"]);
  assert.deepEqual(actor.records[0].acquisitions, []);
  assert.equal(actor.records[0].grants.points, 10);
  assert.equal(await run(actor, "reset"), undefined);
  assert.equal(actor.records[0].grants.points, 0);
  assert.equal(await run(actor, "detach"), undefined);
  assert.deepEqual(actor.records, [before]);
});

test("stale previews, wrong origins and nested progress prevent every deletion", async t => {
  const { actor, record } = setup(t);
  const review = plan(actor, "reset");
  record.grants.points++;
  assert.equal(await run(actor, "reset", undefined, review.token), "DraftChanged");
  const flags = actor.items.get("two").flags.gum;
  flags.talentTrees = [{ acquisitions: [], grants: { quantity: 2 } }];
  assert.equal(await run(actor, "reset"), "NestedTreeProgress");
  delete flags.talentTrees;
  flags.talentGrant.nodeId = "wrong";
  assert.equal(await run(actor, "reset"), "TalentOriginMismatch");
  assert.equal(actor.items.size, 3);
});

test("vetoed batch deletion and vetoed ledger writes restore the original items", async t => {
  const { actor } = setup(t);
  const normal = actor.deleteEmbeddedDocuments;
  actor.deleteEmbeddedDocuments = async () => actor.items.delete("one");
  assert.equal(await run(actor, "refund"), "AdminFailed");
  assert.equal(actor.items.size, 3);
  actor.deleteEmbeddedDocuments = normal;
  actor.setFlag = async () => {};
  assert.equal(await run(actor, "reset"), "AdminFailed");
  assert.equal(actor.items.size, 3);
  assert.equal(actor.records[0].acquisitions.length, 3);
});

test("repair restores a purchased reward at its saved level and never fabricates a manual link", async t => {
  const { actor, record } = setup(t);
  actor.items.delete("one");
  actor.items.delete("manual");
  const original = structuredClone(record);
  assert.equal(await run(actor, "repair", "manual"), "DraftChanged");
  assert.equal(await run(actor, "repair", "one"), undefined);
  assert.equal(actor.items.get("one").flags.gum.talentGrant.nodeId, "one");
  assert.deepEqual(actor.records[0], original);
  assert.equal(await run(actor, "repair", "one"), "DraftChanged");
});

test("version review identifies future prices, renames, additions and removals", t => {
  const { record, definition } = setup(t);
  const next = structuredClone(definition);
  next.system.nodes[0].reward.system.points = 8;
  next.system.nodes[1].reward.name = "Two";
  next.system.nodes[2].id = "other";
  const changes = versionChanges(record, next);
  assert.deepEqual(changes.map(c => c.key), ["PriceChange", "NameChange", "AddedNode", "RemovedNode"]);
  assert.equal(changes[0].from.amount, 2);
  assert.equal(changes[0].to.amount, 8);
});

function itemCase(t, type) {
  const { record, actor } = setup(t);
  const equipment = type === "equipment";
  const scope = ["advantage", "disadvantage"].includes(type) ? "trait" : type;
  const key = equipment ? "eqp_modifiers" : "modifiers";
  const marker = { treeUuid: record.uuid, nodeId: "rank" };
  const effect = { effectUuid: "Item.fire", trigger: equipment ? "equipped" : "present", name: "Fire" };
  record.definition.system = { mode: "mixed", scope, nodes: [
    { id: "rank", sourceUuid: "Item.rank", reward: { type: equipment ? "eqp_modifier" : "modifier", name: "Rank", system: { level: 1, cost: "+10%", points: 1 } } },
    { id: "fire", sourceUuid: "Item.fire", reward: { type: "effect", name: "Fire", system: {} } }
  ] };
  record.grants.quantity = 5;
  record.acquisitions = [{ nodeId: "fire", name: "Fire", payment: { budget: "quantity", amount: 2 }, effect,
    effectLink: { collection: "stateEffectGroups", id: "fire" }, effectBackup: { uuid: effect.effectUuid, system: {} } }];
  if (type !== "spell") record.acquisitions.push({ nodeId: "rank", name: "Rank", modifierId: "rank", payment: { budget: "points", amount: 1 } });
  const item = { type, parent: actor, isOwner: true, uuid: "Actor.x.Item.gear", records: [record],
    getFlag: actor.getFlag, setFlag: actor.setFlag, system: { quantity: 1, [key]: { native: { name: "Native" } }, stateEffectGroups: { native: {} } },
    async update(changes) {
      for (const [path, value] of Object.entries(changes)) {
        if (path === "flags.gum.talentTrees") this.records = structuredClone(value);
        else {
          const [, collection, id] = path.split(".");
          if (id.startsWith("-=")) delete this.system[collection][id.slice(2)];
          else this.system[collection][id] = structuredClone(value);
        }
      }
    } };
  if (equipment) {
    record.acquisitions.push({ nodeId: "retired", modifierId: "retired", name: "I" });
    record.acquisitions[1].replaces = "retired";
  }
  return { item, key, marker };
}

for (const type of ["equipment", "advantage", "disadvantage", "power", "spell"]) {
  test(type + " repairs missing attachments and refunds only the selected tree", async t => {
    const { item, key, marker } = itemCase(t, type);
    assert.equal(await run(item, "repair", "fire"), undefined);
    assert.equal(item.system.stateEffectGroups.fire.effects.fire.effectUuid, "Item.fire");
    if (type !== "spell") {
      assert.equal(await run(item, "repair", "rank"), undefined);
      assert.deepEqual(item.system[key].rank.talentGrant, marker);
    }
    assert.equal(await run(item, "refund"), undefined);
    assert.deepEqual(item.records[0].grants, { points: 10, quantity: 5 });
    assert.equal(item.records[0].acquisitions.length, 0);
    assert.deepEqual(Object.keys(item.system[key]), ["native"]);
    assert.deepEqual(Object.keys(item.system.stateEffectGroups), ["native"]);
  });
}

test("interrupted item write restores lost attachments and receipts", async t => {
  const { item } = itemCase(t, "equipment");
  await run(item, "repair", "rank");
  await run(item, "repair", "fire");
  const initial = structuredClone({ system: item.system, records: item.records });
  const update = item.update;
  let first = true;
  item.update = async function(changes) {
    if (first) {
      first = false;
      delete changes["system.stateEffectGroups.-=fire"];
    }
    await update.call(this, changes);
  };
  assert.equal(await run(item, "reset"), "AdminFailed");
  assert.deepEqual({ system: item.system, records: item.records }, initial);
  assert.equal(await run(item, "reset"), undefined);
  assert.deepEqual(item.records[0].grants, { points: 0, quantity: 0 });
});

test("a changed or manually installed effect cannot be deleted as part of a refund", async t => {
  const { item } = itemCase(t, "power");
  item.system.stateEffectGroups.fire = { effects: { fire: { effectUuid: "Item.fire" } } };
  assert.equal(await run(item, "refund"), "BrokenAttachment");
  assert.equal(item.records[0].acquisitions.length, 2);
});

test("repair neither duplicates equivalent items nor restores a retired rank", async t => {
  const { item } = itemCase(t, "equipment");
  assert.equal(await run(item, "repair", "retired"), "DraftChanged");
  const { actor } = setup(t);
  actor.items.delete("two");
  actor.items.set("alternate", { id: "alternate", type: "advantage", name: "two" });
  assert.equal(await run(actor, "repair", "two"), "EquivalentItem");
});

test("a missing equipment ability can be restored while equipped without another payment", async t => {
  const { item } = itemCase(t, "equipment");
  item.id = "staff";
  item.system.location = "equipped";
  item.records[0].acquisitions.push({ name: "Bolt", nodeId: "bolt", ability: {
    id: "grant", reward: { name: "Bolt", type: "spell", system: {} }
  } });
  const original = structuredClone(item.records);
  assert.equal(await run(item, "repair", "bolt"), undefined);
  assert.deepEqual(item.parent.items.get("generated").flags.gum.equipmentAbility, { equipmentId: "staff", grantId: "grant" });
  assert.deepEqual(item.records, original);
  assert.equal(await run(item, "repair", "bolt"), "DraftChanged");
});

test("version preview shows removed purchases even for blocked updates", t => {
  const { record, definition } = setup(t);
  const next = structuredClone(definition);
  next.system.nodes.shift();
  const rows = versionChanges(record, next);
  assert.deepEqual(rows, [{ key: "RemovedNode", name: "one", installed: true }]);
  assert.equal(record.definition.system.nodes.length, 3);
});

test("detaching with progress preserves manual items, refuses stale reviews and leaves other trees intact", async t => {
  const { actor, record } = setup(t);
  const other = structuredClone(actor.records[1]);
  const review = plan(actor, "detach");
  assert.deepEqual(review.preserved, ["manual"]);
  assert.deepEqual(review.names, ["one", "two"]);
  record.grants.points++;
  assert.equal(await run(actor, "detach", undefined, review.token), "DraftChanged");
  assert.equal(actor.items.size, 3);
  actor.items.get("one").flags.gum.talentTrees = [{ grants: { quantity: 1 } }];
  assert.equal(await run(actor, "detach"), "NestedTreeProgress");
  delete actor.items.get("one").flags.gum.talentTrees;
  assert.equal(await run(actor, "detach"), undefined);
  assert.deepEqual(actor.records, [other]);
  assert.deepEqual([...actor.items.keys()], ["manual"]);
});

for (const type of ["equipment", "advantage", "disadvantage", "power", "spell"]) {
  test(type + " detaches a funded tree and its grants together", async t => {
    const { item, key } = itemCase(t, type);
    await run(item, "repair", "fire");
    if (type !== "spell") await run(item, "repair", "rank");
    assert.ok(item.system.stateEffectGroups.fire);
    assert.equal(await run(item, "detach"), undefined);
    assert.deepEqual(item.records, []);
    assert.deepEqual(Object.keys(item.system[key]), ["native"]);
    assert.deepEqual(Object.keys(item.system.stateEffectGroups), ["native"]);
  });
}
