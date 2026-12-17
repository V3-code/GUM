import { calculateItemTraitCost, parseTraitAdjustment } from "./trait-cost.mjs";
import { STATE_EFFECT_MODES } from "./state-effect-groups.mjs";

export const TRAIT_TALENT_TYPES = ["advantage", "disadvantage"];
export const TRAIT_TALENT_EFFECT_MODES = [STATE_EFFECT_MODES.PRESENT, STATE_EFFECT_MODES.MANUAL];
export const TALENT_ACTIVATION_OUTCOMES = ["success", "failure"];
export const TALENT_ACTIVATION_RECIPIENTS = ["self", "target"];
export const usesTalentActivationEffects = scope => scope === "power" || scope === "spell";
export const usesLinkedTalentEffects = scope => scope === "trait" || usesTalentActivationEffects(scope);

export function buildTraitModifierAttachment(reward, sourceUuid) {
  const { cost, level, affects, use_level_from_trait, cost_ignores_level, disabled, ref, applied_effect, description } = reward.system;
  return { name: reward.name, cost, level, affects, use_level_from_trait, cost_ignores_level, disabled,
    ref, applied_effect, source_id: sourceUuid, description };
}

export function prepareTraitTalent(node, reward, scope) {
  const source = reward.type === "effect" ? { uuid: node.sourceUuid, name: reward.name, img: reward.img } : node.linkedEffect;
  const trigger = node.effect?.trigger ?? STATE_EFFECT_MODES.PRESENT;
  const onActivation = usesTalentActivationEffects(scope) && TALENT_ACTIVATION_OUTCOMES.includes(trigger);
  if ((reward.type === "effect" || source) && (!source?.uuid || (!onActivation && !TRAIT_TALENT_EFFECT_MODES.includes(trigger)))) return null;
  const recipient = node.effect?.recipient ?? "self";
  if (source && onActivation && !TALENT_ACTIVATION_RECIPIENTS.includes(recipient)) return null;
  const effect = source && { ...source, trigger, effectUuid: source.uuid, ...(onActivation ? { recipient } : {}) };
  let modifier;
  if (reward.type === "modifier") {
    if (node.level != null && (!Number.isFinite(node.level) || node.level < 0)) return null;
    if (node.level != null) {
      reward.system.level = node.level;
      reward.system.use_level_from_trait = false;
    }
    reward.system.disabled = false;
    try { parseTraitAdjustment(reward.system.cost); } catch { return null; }
    modifier = buildTraitModifierAttachment(reward, node.sourceUuid);
  }
  const points = modifier ? reward.system.points ?? null : node.points ?? 1;
  return { reward, modifier, effect, points };
}

export function buildTraitTalentEffect(effect, id) {
  const link = { id, name: effect.name, img: effect.img, effectUuid: effect.effectUuid, recipient: effect.recipient ?? "self" };
  if (TALENT_ACTIVATION_OUTCOMES.includes(effect.trigger)) {
    return { collection: `activationEffects.${effect.trigger}`, data: { ...link, traitTalent: true } };
  }
  return { collection: "stateEffectGroups", data: { id, name: effect.name, mode: effect.trigger,
    active: false, traitTalent: true, effects: { [id]: link } } };
}

export function equivalentTraitTalent(system, { modifier, effect }) {
  function containsModifier(modifiers) {
    return Object.values(modifiers ?? {}).some(existing =>
      (modifier.source_id && existing.source_id
        ? modifier.source_id === existing.source_id
        : modifier.name.trim().toLowerCase() === existing.name?.trim().toLowerCase())
      || containsModifier(existing.children));
  }
  if (modifier && containsModifier(system.modifiers)) return true;
  if (!effect) return false;
  const matches = link => (link.effectUuid || link.uuid) === effect.effectUuid;
  if (TALENT_ACTIVATION_OUTCOMES.includes(effect.trigger)) {
    return Object.values(system.activationEffects?.[effect.trigger] ?? {}).some(link => matches(link)
      && (link.recipient === "self" ? "self" : "target") === effect.recipient);
  }
  return (effect.trigger === STATE_EFFECT_MODES.PRESENT && Object.values(system.passiveEffects ?? {}).some(matches))
    || Object.values(system.stateEffectGroups ?? {}).some(group => group.mode === effect.trigger
      && Object.values(group.effects ?? {}).some(matches));
}

export function traitTalentCostPreview({ type, system }, pending) {
  const modifiers = [...Object.values(system.modifiers ?? {}), ...Array.from(pending.values(), entry => entry.modifier).filter(Boolean)];
  const current = calculateItemTraitCost({ type, system });
  const proposed = calculateItemTraitCost({ type, system: { ...system, modifiers } });
  const cost = { before: current.finalPoints, after: proposed.finalPoints };
  if (type !== "power") return cost;
  const skill = Number(system.points_skill);
  const skillPoints = Number.isFinite(skill) ? skill : 0;
  const mode = current.acquisitionMode === "alternative" ? current.alternativeMode : "full";
  return { ...cost, mode, totalBefore: cost.before + skillPoints, totalAfter: cost.after + skillPoints, skillPoints };
}
