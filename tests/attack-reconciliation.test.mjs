import test from "node:test";
import assert from "node:assert/strict";
import { reconcileEquipmentAttackModes } from "../module/utils/attack-reconciliation.mjs";

const equipment = attacks => ({ type: "equipment", system: { melee_attacks: attacks, ranged_attacks: {} } });

test("reimport keeps attack IDs, ammunition and effects while updating GCS mechanics", () => {
  const previous = equipment({ stable: { mode: "Corte", skill_name: "Espada", damage_formula: "1d6", groups: "lâmina", ammunition_ids: ["ammo"], ammunition_loadout: { shots: 2 }, onDamageEffects: { poison: { effectUuid: "Item.poison" } }, parry_mode: "fixed", parry: "12", parry_default: false } });
  const incoming = equipment({ random: { mode: "Corte", skill_name: "Espada", damage_formula: "2d6", groups: "", ammunition_ids: [], onDamageEffects: {} } });
  const resolved = reconcileEquipmentAttackModes(previous, incoming);
  assert.deepEqual(Object.keys(resolved.system.melee_attacks), ["stable"]);
  const attack = resolved.system.melee_attacks.stable;
  assert.equal(attack.damage_formula, "2d6");
  assert.deepEqual(attack.ammunition_ids, ["ammo"]);
  assert.equal(attack.onDamageEffects.poison.effectUuid, "Item.poison");
  assert.equal(attack.groups, "lâmina");
  assert.equal(attack.parry_mode, "fixed");
  assert.equal(attack.parry, "12");
  assert.deepEqual(Object.keys(incoming.system.melee_attacks), ["random"]);
  assert.deepEqual(reconcileEquipmentAttackModes(previous, resolved), resolved);
});

test("stable GCS weapon IDs preserve references after renaming", () => {
  const previous = equipment({ stable: { gcs_weapon_id: "gcs-a", mode: "Antigo", skill_name: "DX" } });
  const incoming = equipment({ random: { gcs_weapon_id: "gcs-a", mode: "Novo", skill_name: "HT" } });
  assert.equal(reconcileEquipmentAttackModes(previous, incoming).system.melee_attacks.stable.mode, "Novo");
});

test("reimport preserves legacy tags and both editor defense values without losing new GCS mechanics", () => {
  const oldAttack = {
    gcs_weapon_id: "gcs-sword", mode: "Corte", tags: ["lâmina"], groups: "",
    onDamageEffects: { poison: { uuid: "Item.poison", minInjury: 2, activationChance: 50 } },
    parry_mode: "calculated", parry: "-1", parry_default: true, parry_fixed: "12", parry_adjustment: "-1",
    block_mode: "unavailable", block: "0", block_default: false
  };
  const incomingAttack = { gcs_weapon_id: "gcs-sword", mode: "Golpe", damage_formula: "GdB+3", gcs_calculated_parry: "11" };
  const result = reconcileEquipmentAttackModes(equipment({ stable: oldAttack }), equipment({ random: incomingAttack }));
  const saved = result.system.melee_attacks.stable;
  assert.deepEqual(saved.tags, ["lâmina"]);
  assert.deepEqual(saved.onDamageEffects, oldAttack.onDamageEffects);
  assert.equal(saved.mode, "Golpe");
  assert.equal(saved.damage_formula, "GdB+3");
  assert.equal(saved.gcs_calculated_parry, "11");
  for (const key of ["parry_mode", "parry", "parry_fixed", "parry_adjustment", "block_mode"]) assert.equal(saved[key], oldAttack[key]);
  assert.deepEqual(reconcileEquipmentAttackModes(equipment({ stable: saved }), result), result);
});

test("ambiguous and removed attacks are reported without transferring their links", () => {
  const previous = equipment({ a: { mode: "Corte", onDamageEffects: { a: {} } }, b: { mode: "Corte" }, c: { mode: "Estocada" } });
  const incoming = equipment({ random: { mode: "Corte" } });
  const result = reconcileEquipmentAttackModes(previous, incoming);
  assert.deepEqual(Object.keys(result.system.melee_attacks), ["random"]);
  assert.equal(result.system.melee_attacks.random.onDamageEffects, undefined);
  assert.equal(result.flags.gum.attackReconciliation.removed.length, 3);
  assert.equal(result.flags.gum.attackReconciliation.ambiguous.length, 1);
});

test("base source excludes derived attacks and explicit empty local lists survive", () => {
  const previous = equipment({ stable: { mode: "Corte", ammunition_ids: [] }, eqpmod_generated: { mode: "Bônus" } });
  previous._source = equipment({ stable: { mode: "Corte", ammunition_ids: [] } });
  const result = reconcileEquipmentAttackModes(previous, equipment({ random: { mode: "Corte", ammunition_ids: ["other"] } }));
  assert.deepEqual(result.system.melee_attacks.stable.ammunition_ids, []);
  assert.deepEqual(result.flags.gum.attackReconciliation.removed, []);
});

test("legacy unique modes survive skill changes while duplicate new sources stay ambiguous", () => {
  const previous = equipment({ stable: { mode: "Corte", skill_name: "DX", groups: "lâmina" } });
  const changed = reconcileEquipmentAttackModes(previous, equipment({ random: { mode: "Corte", skill_name: "Espada" } }));
  assert.equal(changed.system.melee_attacks.stable.skill_name, "Espada");
  const duplicateSources = reconcileEquipmentAttackModes(previous, equipment({
    a: { mode: "Corte", skill_name: "DX", gcs_weapon_id: "a" },
    b: { mode: "Corte", skill_name: "DX", gcs_weapon_id: "b" }
  }));
  assert.equal(duplicateSources.system.melee_attacks.stable, undefined);
  assert.equal(duplicateSources.flags.gum.attackReconciliation.ambiguous.length, 2);
});
