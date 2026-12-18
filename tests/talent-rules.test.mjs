import { talentEffectFlags } from "../module/services/talent-effect.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { validateTalentDefinition, canRevokeTalent } from "../module/utils/talent-tree.mjs";
import { equipmentLocation } from "../module/utils/equipment-location.mjs";
import { isStateEffectGroupDesired } from "../module/utils/state-effect-groups.mjs";
import { isGrantedEffectLifecycleActive } from "../module/utils/equipment-resolution.mjs";
import { activeEquipmentAbility } from "../module/services/equipment-ability-service.mjs";
import { talentOriginLabels, talentAttachmentLabels, activeEffectOriginLabel } from "../module/services/talent-tree-service.mjs";

const tiers = [{ id: "first", threshold: 0 }, { id: "second", threshold: 5 }];
const node = (id, points, options = {}) => ({ id, tierId: "first", requires: [],
  reward: { type: "advantage", name: id, system: { points } }, ...options });
const a = node("a", 5, { exclusiveGroup: "Path" });
const b = node("b", 3, { exclusiveGroup: " path " });
const c = node("c", 2, { tierId: "second" });

test("the editor checks first tier, indirect exclusions and feasible investment per branch", () => {
  assert.equal(validateTalentDefinition([{ id: "first", threshold: 1 }], [a]), "FirstTierLocked");
  const report = {};
  assert.equal(validateTalentDefinition(tiers, [a, b, node("sub", 1, { requires: ["a"] }),
    { ...c, requires: ["sub", "b"] }], "actor", "points", report), "ConflictingPath");
  assert.equal(report.name, "c");
  assert.equal(validateTalentDefinition(tiers, [a, b, { ...c, requires: ["b"] }]), "UnreachableTier");
  assert.equal(validateTalentDefinition(tiers, [b, a, c]), null);
  assert.equal(validateTalentDefinition(tiers, [a, b, c], "actor", "quantity"), "UnreachableTier");
  assert.equal(validateTalentDefinition(tiers, [b, node("d", 1), c]), "UnreachableTier");
  assert.equal(validateTalentDefinition(tiers, [a, b, node("d", 2), { ...c, requires: ["b"] }]), null);
});

test("revocation reorders the remaining purchases and uses historical prices without self-funding", () => {
  const tree = { mode: "points", tiers, nodes: [node("a", 5), c, node("d", 1)] };
  const record = { acquisitions: ["a", "c", "d"].map(nodeId => ({ nodeId, payment: { budget: "points", amount: 5 } })) };
  assert.equal(canRevokeTalent(tree, record, "a"), true);
  record.acquisitions[2].payment.amount = 4;
  assert.equal(canRevokeTalent(tree, record, "a"), false);
  record.acquisitions[2].payment.amount = 5;
  record.acquisitions[1].requires = ["a"];
  assert.equal(canRevokeTalent(tree, record, "a"), false);
});

test("equipment abilities and persistent effects honor explicit location, with legacy flag fallback", () => {
  const item = { flags: { gum: { equipmentAbility: { equipmentId: "ring", grantId: "fire" } } }, type: "spell" };
  const ring = { type: "equipment", getFlag: () => [{ acquisitions: [{ ability: { id: "fire", reward: { type: "spell" } } }] }] };
  const actor = { items: new Map([["ring", ring]]) };
  for (const [system, location] of [
    [{ location: "carried", equipped: true }, "carried"],
    [{ location: "stored", equipped: true }, "stored"],
    [{ location: "equipped", stored: true }, "equipped"],
    [{ equipped: true }, "equipped"], [{ stored: true }, "stored"]
  ]) {
    ring.system = system;
    assert.equal(equipmentLocation(system), location);
    assert.equal(Boolean(activeEquipmentAbility(item, actor)), location === "equipped");
    assert.equal(isGrantedEffectLifecycleActive(system, { lifecycle: "while_equipped" }), location === "equipped");
    assert.equal(isStateEffectGroupDesired({ mode: "equipped" }, system), location === "equipped");
    assert.equal(isStateEffectGroupDesired({ mode: "carried" }, system), location !== "stored");
  }
});

test("origin labels follow the equipment grant and keep same-ID attachments separate", t => {
  globalThis.game = { i18n: { format: (_, { owner, name }) => owner + "/" + name } };
  t.after(() => { delete globalThis.game; });
  const ring = { id: "ring", name: "Ring", getFlag: () => [{ name: "Fire", acquisitions: [{ ability: { id: "x" } }] }] };
  const spell = { documentName: "Item", id: "fire", name: "Spark", flags: { gum: { equipmentAbility: { equipmentId: ring.id, grantId: "x" } } },
    getFlag: () => [{ name: "A", acquisitions: [{ modifierId: "x", effectLink: { collection: "activationEffects.success", id: "x" }, effect: { effectUuid: "Item.fire" } }] },
      { name: "B", acquisitions: [{ effectLink: { collection: "stateEffectGroups", id: "x" }, effect: { effectUuid: "Item.fire" } }] }] };
  const actor = { documentName: "Actor", items: new Map([[ring.id, ring], [spell.id, spell]]), getFlag: () => [] };
  spell.parent = actor;
  assert.equal(talentOriginLabels(actor).fire, "Ring/Fire");
  const labels = talentAttachmentLabels(spell);
  assert.equal(labels.success.x, "Spark/A");
  assert.equal(labels.modifiers.x, "Spark/A");
  assert.equal(labels.stateEffectGroups.x, "Spark/B");
  assert.equal(labels.failure.x, undefined);
  assert.equal(activeEffectOriginLabel(spell, { effectUuid: "Item.fire", stateEffectGroupId: "x" }), "Spark/B");
  assert.equal(activeEffectOriginLabel(spell, { effectUuid: "Item.fire" }), "Spark/A");
  const snapshot = talentEffectFlags(spell, "activationEffects.success", "x", "Item.fire");
  assert.equal(activeEffectOriginLabel(null, snapshot), "Spark/A");
  assert.deepEqual(talentEffectFlags(spell, "activationEffects.failure", "x", "Item.fire"), {});
  actor.items.delete(ring.id);
  assert.equal(talentOriginLabels(actor).fire, undefined);
});
