import assert from "node:assert/strict";
import test from "node:test";
import { collectActiveEquipmentGrantedEffects, hasEquipmentGrantRelevantChange } from "../module/utils/equipment-granted-effects.mjs";
import { resolveEquipment } from "../module/utils/equipment-resolution.mjs";
import { evaluateTalentDraft, validateTalentDefinition } from "../module/utils/talent-tree.mjs";
import {
  adjustTalentBudget, enrollInTalentTree, equipmentTalentOwnsModifier, getEnrolledTalentTree, purchaseTalents, revokeTalent,
  talentEnrollments, talentPurchaseSignature
} from "../module/services/talent-tree-service.mjs";

const tiers = [{ id: "base", threshold: 0 }, { id: "second", threshold: 1 }];
const nodes = [
  { id: "reinforcement", tierId: "base", points: 1, level: 2, sourceUuid: "Item.reinforcement", reward: {
    type: "eqp_modifier", name: "Reinforcement", system: { level: 1, enabled: false, adjustment_schema: 1,
      cost_adjustment_data: { expression: "+0.5 CF", stage: "base" },
      features_data: { dr: { id: "dr", type: "equipment_dr", location: "all", operation: "add", value: 1, per_level: true } }
    }
  } },
  { id: "lining", tierId: "second", points: 2, level: 1, sourceUuid: "Item.lining", requires: ["reinforcement"], reward: {
    type: "eqp_modifier", name: "Lining", system: {
      features_data: { effect: { id: "effect", type: "granted_effect", effect_uuid: "Item.warmth", effect_domain: "wearer", lifecycle: "while_equipped" } }
    }
  } }
];
const tree = { type: "talent_tree", name: "Armor", uuid: "Item.armor-upgrades", system: { scope: "equipment", mode: "points", selfEnroll: true, nodes, tiers } };

function equipment(uuid, stored) {
  const data = stored ?? { records: [], system: { quantity: 1, cost: 100, location: "carried", dr_locations: { torso: { base: 2 } }, eqp_modifiers: {} } };
  return {
    type: "equipment", uuid, isOwner: true, parent: { documentName: "Actor" }, system: data.system,
    getFlag() { return data.records; },
    async setFlag(namespace, key, records) { data.records = structuredClone(records); },
    async update(changes) {
      this.lastUpdate = changes;
      for (const [path, value] of Object.entries(changes)) {
        if (path === "flags.gum.talentTrees") data.records = structuredClone(value);
        else if (path.startsWith("system.eqp_modifiers.-=")) delete this.system.eqp_modifiers[path.split("-=")[1]];
        else this.system.eqp_modifiers[path.split(".").at(-1)] = structuredClone(value);
      }
    },
    toObject() { return structuredClone(data); }
  };
}

test("equipment trees price native modifiers independently of their cost factor", () => {
  assert.equal(validateTalentDefinition(tiers, nodes), "UnsupportedReward");
  assert.equal(validateTalentDefinition(tiers, nodes, "equipment"), null);
  assert.equal(validateTalentDefinition(tiers, [{ ...nodes[0], points: -1 }], "equipment"), "InvalidUpgradePrice");
  const selected = ["reinforcement", "lining"];
  const enrollment = { grants: { points: 3, quantity: 2 }, acquisitions: [] };
  const points = evaluateTalentDraft(tree.system, enrollment, selected);
  const choices = evaluateTalentDraft({ ...tree.system, mode: "quantity" }, enrollment, selected);
  assert.equal(points.drafted, 3);
  assert.equal(choices.drafted, 2);
  assert.equal(points.pending.get("reinforcement").reward.system.level, 2);
  assert.equal(points.pending.get("reinforcement").reward.system.enabled, true);
  assert.equal(nodes[0].reward.system.level, 1);
});

test("purchases install onto one piece, preserve native effects and carry progress with the item", async t => {
  let id = 0;
  let visible = true;
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => `upgrade${++id}` } };
  globalThis.fromUuid = async () => visible ? tree : null;
  globalThis.game = { user: { isGM: true } };
  t.after(() => { for (const key of ["foundry", "fromUuid", "game"]) delete globalThis[key]; });
  const first = equipment("Actor.a.Item.first");
  const second = equipment("Actor.a.Item.second");
  second.system.quantity = 2;
  assert.equal(await enrollInTalentTree(second, tree.uuid), "SingleEquipment");
  second.system.quantity = 1;
  await enrollInTalentTree(first, tree.uuid);
  await enrollInTalentTree(second, tree.uuid);
  await adjustTalentBudget(first, tree.uuid, 3);
  const ids = ["reinforcement", "lining"];
  const draft = evaluateTalentDraft(tree.system, talentEnrollments(first)[0], ids);
  const signature = talentPurchaseSignature("points", draft.pending);
  assert.equal(await purchaseTalents(first, tree.uuid, ids, signature), undefined);
  assert.ok(hasEquipmentGrantRelevantChange(first.lastUpdate));
  const paid = talentEnrollments(first)[0];
  assert.deepEqual(paid.acquisitions.map(entry => entry.points), [1, 2]);
  assert.equal(equipmentTalentOwnsModifier(first, paid.acquisitions[0].modifierId), true);
  assert.deepEqual(second.system.eqp_modifiers, {});
  assert.equal(talentEnrollments(second)[0].grants.points, 0);
  assert.equal(resolveEquipment(first.system).drLocations.torso.base, 4);
  assert.equal(resolveEquipment(first.system).cost.unitFinal, 150);
  assert.equal(collectActiveEquipmentGrantedEffects(first.system).length, 0);
  assert.deepEqual(collectActiveEquipmentGrantedEffects({ ...first.system, location: "equipped" }).map(grant => grant.effectUuid), ["Item.warmth"]);
  assert.equal(await revokeTalent(first, tree.uuid, "reinforcement"), "DependentTalent");

  visible = false;
  const transferred = equipment("Actor.b.Item.copied", first.toObject());
  const transferredRecord = talentEnrollments(transferred)[0];
  const portableTree = await getEnrolledTalentTree(transferred, transferredRecord);
  assert.equal(portableTree.system.scope, "equipment");
  assert.equal(evaluateTalentDraft(portableTree.system, transferredRecord, []).status.get("lining").state, "acquired");
  assert.equal(await revokeTalent(transferred, tree.uuid, "lining"), undefined);
  assert.equal(evaluateTalentDraft(portableTree.system, talentEnrollments(transferred)[0], []).balance, 2);
  assert.equal(collectActiveEquipmentGrantedEffects({ ...transferred.system, location: "equipped" }).length, 0);
  assert.equal(Object.keys(first.system.eqp_modifiers).length, 2);
});
