import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { attackDefenseConfiguration, resolveAttackDefense } from "../module/utils/attack-defense.mjs";
import { applyEquipmentDefenseBonus } from "../module/utils/equipment-defense-bonus.mjs";

for (const type of ["parry", "block"]) {
  const attack = (mode, value, extra = {}) => ({ [`${type}_mode`]: mode, [type]: value, ...extra });

  test(`${type} supports unavailable, calculated and fixed defenses without numeric heuristics`, () => {
    assert.equal(resolveAttackDefense(attack("unavailable", "12"), type, { nh: 16, bonus: 3 }), null);
    assert.equal(resolveAttackDefense(attack("calculated", "-2F"), type, { nh: 16, bonus: 1 }), "10F");
    assert.equal(resolveAttackDefense(attack("calculated", "8"), type, { nh: 16 }), "19");
    assert.equal(resolveAttackDefense(attack("fixed", "4"), type, { nh: 16, bonus: 1 }), "5");
    assert.equal(resolveAttackDefense(attack("fixed", "12U"), type, { nh: null, bonus: 2 }), "14U");
    assert.equal(resolveAttackDefense(attack("calculated", "0"), type, { nh: null }), null);
  });

  test(`${type} preserves older default flags, adjustments and fixed values`, () => {
    for (const [value, defaultFlag, expected] of [["12", true, "10"], ["0", false, null], ["No", false, null], ["-1F", false, "9F"], ["5", false, "15"], ["6", false, "6"], ["", false, "10"]]) {
      const legacy = { [type]: value, [`${type}_default`]: defaultFlag };
      assert.equal(resolveAttackDefense(legacy, type, { nh: 14 }), expected);
      const config = attackDefenseConfiguration(legacy, type);
      const explicit = { ...legacy, [`${type}_mode`]: config.mode, [type]: config.value };
      assert.equal(resolveAttackDefense(explicit, type, { nh: 14 }), expected);
      assert.equal(legacy[type], value);
    }
  });

  test(`${type} makes imported defense precedence explicit`, () => {
    const imported = { [type]: "0", [`${type}_default`]: true, [`gcs_calculated_${type}`]: "13F" };
    assert.equal(resolveAttackDefense(imported, type, { nh: 14, bonus: 2 }), "15F");
    assert.equal(resolveAttackDefense(imported, type, { nh: 14, recalculateImported: true }), "10");
    assert.equal(resolveAttackDefense({ ...imported, [`${type}_mode`]: "fixed", [type]: "12" }, type, { nh: 14 }), "12");
    assert.equal(resolveAttackDefense({ ...imported, [`${type}_mode`]: "calculated", [type]: "1" }, type, { nh: 14 }), "11");
    assert.equal(resolveAttackDefense({ ...imported, [`${type}_mode`]: "unavailable" }, type, { nh: 14 }), null);
    assert.equal(resolveAttackDefense({ ...imported, [`${type}_default`]: false, [type]: "12" }, type, { nh: 14, recalculateImported: true }), "12");
  });
}

test("actor preparation applies equipment, owner and effect bonuses once and honors unavailable defenses", () => {
  const main = readFileSync(new URL("../scripts/main.js", import.meta.url), "utf8");
  const start = main.indexOf("const calculateFinalDefense = (defenseType)");
  const end = main.indexOf("// Aparar (Parry)", start);
  const factory = new Function("context", `
    const { i, attack, attackSkillNh, activeEquipmentOwnerModifiers, activeEquipmentDefenseBonus,
      combatModifierEntries, collectNhBonusesForDefense, equipmentAttributeBonus,
      _evaluateCombatAttackValue, resolveAttackDefense, applyEquipmentDefenseBonus } = context;
    ${main.slice(start, end)}
    return calculateFinalDefense;
  `);
  const attack = { parry_mode: "calculated", parry: "-1", parry_bonus: 1, final_nh: 20 };
  const context = {
    i: { id: "weapon", name: "Espada" }, attack, attackSkillNh: 16,
    activeEquipmentOwnerModifiers: [], activeEquipmentDefenseBonus: 5,
    combatModifierEntries: [], collectNhBonusesForDefense: () => ({ passive: 3, temp: 4 }),
    equipmentAttributeBonus: () => 2, _evaluateCombatAttackValue: () => 2,
    resolveAttackDefense, applyEquipmentDefenseBonus
  };
  assert.equal(factory(context)("parry"), "25");
  attack.parry_mode = "fixed";
  attack.parry = "4";
  context.attackSkillNh = null;
  assert.equal(factory(context)("parry"), "19");
  attack.parry_mode = "unavailable";
  assert.equal(factory(context)("parry"), null);
  attack.parry_mode = "calculated";
  attack.parry = "0";
  context.attackSkillNh = 16;
  context.combatModifierEntries = [{ entry: { recalculate_parry: true }, evaluationActor: {} }];
  assert.equal(factory(context)("parry"), "29");
});
