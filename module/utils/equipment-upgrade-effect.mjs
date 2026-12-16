import { STATE_EFFECT_MODES } from "./state-effect-groups.mjs";

export const EQUIPMENT_UPGRADE_DAMAGE_TRIGGER = "damage";
export const EQUIPMENT_UPGRADE_EFFECT_TRIGGERS = [STATE_EFFECT_MODES.EQUIPPED, STATE_EFFECT_MODES.EQUIPPED_MANUAL, EQUIPMENT_UPGRADE_DAMAGE_TRIGGER];
export const EQUIPMENT_UPGRADE_ATTACK_TYPES = ["all", "melee", "ranged"];

export function prepareEquipmentUpgradeEffect(node) {
  const effectUuid = node.sourceUuid;
  const { trigger = STATE_EFFECT_MODES.EQUIPPED, attackType = "all", attackMode = "", minInjury = 1, chance = 100 } = node.effect ?? {};
  if (!effectUuid || !EQUIPMENT_UPGRADE_EFFECT_TRIGGERS.includes(trigger)) return null;
  if (trigger !== EQUIPMENT_UPGRADE_DAMAGE_TRIGGER) return { effectUuid, trigger };
  if (!EQUIPMENT_UPGRADE_ATTACK_TYPES.includes(attackType) || typeof attackMode !== "string"
    || !Number.isSafeInteger(minInjury) || minInjury < 0 || !Number.isSafeInteger(chance) || chance < 0 || chance > 100) return null;
  return { effectUuid, trigger, attackType, attackMode: attackMode.trim(), minInjury, chance };
}

export function buildEquipmentUpgradeEffectAttachment(effect, reward, id) {
  const link = { id, name: reward.name, img: reward.img, effectUuid: effect.effectUuid };
  if (effect.trigger === EQUIPMENT_UPGRADE_DAMAGE_TRIGGER) {
    return { collection: "onDamageEffects", data: { ...link, recipient: "target", minInjury: effect.minInjury,
      activationChance: effect.chance, upgradeAttack: { type: effect.attackType, mode: effect.attackMode } } };
  }
  return { collection: "stateEffectGroups", data: { id, name: reward.name, mode: effect.trigger, active: false,
    equipmentUpgrade: true, effects: { [id]: { ...link, recipient: "self" } } } };
}

const normalizeMode = value => String(value ?? "").trim().toLocaleLowerCase();

export function findEquipmentUpgradeEffect(item, effect) {
  if (!effect) return false;
  const system = item.system;
  if (effect.trigger !== EQUIPMENT_UPGRADE_DAMAGE_TRIGGER) {
    return Object.values(system.stateEffectGroups || {}).some(group => group.mode === effect.trigger
      && Object.values(group.effects || {}).some(link => (link.effectUuid || link.uuid) === effect.effectUuid));
  }
  return Object.values(system.onDamageEffects || {}).some(link => link.effectUuid === effect.effectUuid
    && (link.upgradeAttack?.type ?? "all") === effect.attackType && normalizeMode(link.upgradeAttack?.mode) === normalizeMode(effect.attackMode));
}

export function equipmentOnDamageEffects(links, attackType, attackMode) {
  if (!links) return links;
  const matches = link => {
    const scope = link?.upgradeAttack;
    return !scope || ((scope.type === "all" || scope.type === attackType)
      && (!scope.mode || normalizeMode(scope.mode) === normalizeMode(attackMode)));
  };
  if (Array.isArray(links)) return links.filter(matches);
  return Object.fromEntries(Object.entries(links).filter(([, link]) => matches(link)));
}
