import { calculateItemTraitCost } from "./trait-cost.mjs";
import { calculateAbilityPoints } from "./relative-skill-points.mjs";
import { prepareEquipmentUpgradeEffect } from "./equipment-upgrade-effect.mjs";
import { EQUIPMENT_ABILITY_TYPES } from "../services/equipment-ability-service.mjs";

export const TALENT_REWARD_TYPES = ["advantage", "skill", "spell", "power"];
const EQUIPMENT_REWARD_TYPES = ["eqp_modifier", "effect", ...EQUIPMENT_ABILITY_TYPES];

export function talentRewardTypes(scope) {
  return scope === "equipment" ? EQUIPMENT_REWARD_TYPES : TALENT_REWARD_TYPES;
}

export function talentRewardLevel(reward) {
  if (reward.type === "effect") return null;
  if (reward.type === "eqp_modifier") return reward.system.level ?? 1;
  return ["advantage", "disadvantage"].includes(reward.type) || reward.system.can_level ? reward.system.level : reward.system.skill_level;
}

function setTalentRewardLevel(reward, level) {
  if (level == null) return;
  const { type, system } = reward;
  if (system.can_level || type === "advantage" || type === "disadvantage") {
    system.level = level;
  } else {
    system.skill_level = level;
    if (system.auto_points !== false) {
      const field = type === "power" ? "points_skill" : "points";
      system[field] = calculateAbilityPoints(system, level);
    }
  }
}

function talentItemPoints(reward) {
  const { type, system } = reward;
  if (type === "power" || type === "advantage" || type === "disadvantage") {
    return calculateItemTraitCost(reward).finalPoints + (type === "power" ? Number(system.points_skill || 0) : 0);
  }
  return Number(system.points);
}

function equipmentAbilityItemPoints(reward) {
  try {
    const points = talentItemPoints(reward);
    return Number.isFinite(points) ? points : null;
  } catch { return null; }
}

function acquiredAbilityItemPoints(entry) {
  if (!entry.ability?.reward) return null;
  if (Object.hasOwn(entry, "itemPoints")) return entry.itemPoints;
  const reward = structuredClone(entry.ability.reward);
  // Recalculate older spell snapshots whose relative level was set without updating their points.
  setTalentRewardLevel(reward, entry.level);
  return equipmentAbilityItemPoints(reward);
}

export function prepareTalentReward(node, scope = "actor") {
  if (!talentRewardTypes(scope).includes(node.reward?.type)) return null;
  const reward = structuredClone(node.reward);
  const system = reward.system;
  if (scope === "equipment") {
    const points = node.points ?? 1;
    if (!Number.isSafeInteger(points) || points < 0) return null;
    if (reward.type === "effect") {
      const effect = prepareEquipmentUpgradeEffect(node);
      return effect ? { reward, points, effect } : null;
    }
    if (EQUIPMENT_ABILITY_TYPES.includes(reward.type)) {
      const trait = ["advantage", "disadvantage"].includes(reward.type) || system.can_level;
      if (node.level != null) {
        if (!Number.isFinite(node.level) || (trait ? node.level < 0 : !Number.isInteger(node.level))) return null;
        setTalentRewardLevel(reward, node.level);
      }
      const energy = ["spell", "power"].includes(reward.type) ? node.energy ?? { source: "native" } : { source: "native" };
      if (!["native", "fp", "charges"].includes(energy.source)) return null;
      if (energy.source !== "native") {
        if (!Number.isSafeInteger(energy.cost) || energy.cost < 1) return null;
        system.consumptionGroups = energy.source === "fp" ? { equipment: {
          id: "equipment", amount: String(energy.cost), trigger: "attempt", confirm: false, sources: { fp: { id: "fp", type: "fp" } }
        } } : {};
        system[reward.type === "spell" ? "mana_cost" : "activation_cost"] = energy.source === "fp" ? `${energy.cost} PF` : String(energy.cost);
      }
      return { reward, points, itemPoints: equipmentAbilityItemPoints(reward), ability: { energy: energy.source === "native" ? { source: "native" } : energy } };
    }
    const level = node.level ?? Number(system.level ?? 1);
    if (!Number.isSafeInteger(level) || level < 0) return null;
    system.level = level;
    system.enabled = true;
    return { reward, points };
  }
  setTalentRewardLevel(reward, node.level);
  const points = talentItemPoints(reward);
  const negativeCost = points < 0;
  return { reward, points: Number.isFinite(points) && !negativeCost ? points : null, negativeCost };
}

export function hasNegativeTalentCost(node) {
  try { return prepareTalentReward(node)?.negativeCost === true; } catch { return false; }
}

export function talentUnits(mode, acquisition) {
  return mode === "quantity" ? 1 : acquisition.points ?? 0;
}

export function talentBudgetSpent(mode, enrollment) {
  return (enrollment.acquisitions || []).reduce((total, entry) => total + (entry.waived ? 0 : talentUnits(mode, entry)), 0);
}

export function talentPrerequisiteIds(entry) {
  if (Array.isArray(entry.requires)) return entry.requires;
  return entry.requires ? [entry.requires] : [];
}

function reachesTalent(startId, targetId, nodesById) {
  const pending = [startId];
  const visited = new Set();
  while (pending.length) {
    const id = pending.pop();
    if (id === targetId) return true;
    const node = nodesById.get(id);
    if (!node || visited.has(id)) continue;
    visited.add(id);
    pending.push(...talentPrerequisiteIds(node));
  }
  return false;
}

export function talentPrerequisiteOptions(node, tiers, nodes) {
  const positions = new Map(tiers.map((tier, index) => [tier.id, index]));
  const nodesById = new Map(nodes.map(candidate => [candidate.id, candidate]));
  const selected = new Set(talentPrerequisiteIds(node));
  return nodes.filter(candidate => positions.get(candidate.tierId) <= positions.get(node.tierId)
    && !selected.has(candidate.id) && !reachesTalent(candidate.id, node.id, nodesById));
}

export function validateTalentDefinition(tiers, nodes, scope = "actor") {
  const positions = new Map(tiers.map((tier, index) => [tier.id, index]));
  const byId = new Map(nodes.map(node => [node.id, node]));
  for (const [index, tier] of tiers.entries()) {
    if (!Number.isSafeInteger(tier.threshold) || tier.threshold < (index ? tiers[index - 1].threshold : 0)) return "InvalidThreshold";
  }
  for (const node of nodes) {
    if (!talentRewardTypes(scope).includes(node.reward?.type)) return scope === "equipment" ? "UnsupportedEquipmentReward" : "UnsupportedReward";
    if (!positions.has(node.tierId) || (node.level != null && !Number.isFinite(node.level))) return "InvalidTalent";
    if (scope === "equipment") {
      if (node.reward.type === "effect" && !prepareEquipmentUpgradeEffect(node)) return "InvalidUpgradeEffect";
      if (!prepareTalentReward(node, scope)) return EQUIPMENT_ABILITY_TYPES.includes(node.reward.type) ? "InvalidUpgradeAbility" : "InvalidUpgradePrice";
    } else if (hasNegativeTalentCost(node)) return "NegativeCost";
    for (const id of talentPrerequisiteIds(node)) {
      const prerequisite = byId.get(id);
      if (!prerequisite || positions.get(prerequisite.tierId) > positions.get(node.tierId) || reachesTalent(id, node.id, byId)) {
        return "InvalidPrerequisite";
      }
    }
  }
  return null;
}

export function evaluateTalentDraft(tree, enrollment, selectedIds) {
  const { mode, tiers, nodes } = tree;
  const tierById = new Map(tiers.map(tier => [tier.id, tier]));
  const acquired = new Map((enrollment.acquisitions || []).map(entry => [entry.nodeId, entry]));
  const spent = talentBudgetSpent(mode, enrollment);
  let balance = (enrollment.grants?.[mode] ?? 0) - spent;
  const priorInvestment = [...acquired.values()].reduce((total, entry) => total + talentUnits(mode, entry), 0);
  let investment = priorInvestment;
  const pending = new Map();
  const status = new Map();

  function getStatus(node) {
    const tier = tierById.get(node.tierId);
    let prepared;
    try { prepared = prepareTalentReward(node, tree.scope); } catch { prepared = null; }
    const cost = prepared && !prepared.negativeCost ? (mode === "quantity" ? 1 : prepared.points) : null;
    if (acquired.has(node.id)) {
      const entry = acquired.get(node.id);
      return { state: "acquired", cost: entry.waived ? 0 : talentUnits(mode, entry), points: entry.waived ? prepared?.points : entry.points,
        level: entry.level, effect: entry.effect, itemPoints: entry.ability ? acquiredAbilityItemPoints(entry) : null };
    }
    const price = { cost, points: prepared?.points, itemPoints: prepared?.itemPoints };
    if (pending.has(node.id)) return { state: "selected", ...price };
    if (prepared?.negativeCost) return { state: "blocked", reason: "NegativeCost", ...price };
    if (!tier) return { state: "blocked", reason: "InvalidCost", ...price };
    const missing = talentPrerequisiteIds(node).filter(id => !acquired.has(id) && !pending.has(id));
    if (missing.length) {
      return { state: "blocked", reason: "NeedsTalent", missing, ...price };
    }
    if (tier.threshold > investment) return { state: "blocked", reason: "NeedsInvestment", amount: tier.threshold - investment, ...price };
    if (cost == null) return { state: "blocked", reason: "InvalidCost", ...price };
    if (cost > balance) return { state: "blocked", reason: "NeedsBalance", amount: cost - balance, ...price };
    return { state: "available", ...price, prepared };
  }

  const requested = [...new Set(selectedIds)].filter(id => !acquired.has(id));
  const byId = new Map(nodes.map(node => [node.id, node]));
  let previousSize;
  do {
    previousSize = pending.size;
    for (const id of requested) {
      const node = byId.get(id);
      if (!node) continue;
      const current = getStatus(node);
      if (current.state !== "available") continue;
      pending.set(id, current.prepared);
      balance -= current.cost;
      investment += current.cost;
    }
  } while (pending.size > previousSize && pending.size < requested.length);
  for (const node of nodes) status.set(node.id, getStatus(node));
  return { pending, status, spent, drafted: investment - priorInvestment, balance, valid: requested.length === pending.size };
}

export function canRevokeTalent(tree, enrollment, nodeId) {
  const acquisitions = enrollment.acquisitions;
  const nodes = new Map(tree.nodes.map(node => [node.id, node]));
  const tiers = new Map(tree.tiers.map(tier => [tier.id, tier.threshold]));
  let invested = 0;
  let investedAfter = 0;
  for (const entry of acquisitions) {
    const cost = talentUnits(tree.mode, entry);
    if (entry.nodeId !== nodeId) {
      const node = nodes.get(entry.nodeId);
      const threshold = tiers.get(node?.tierId) ?? 0;
      if (talentPrerequisiteIds(node ?? entry).includes(nodeId) || (invested >= threshold && investedAfter < threshold)) return false;
      investedAfter += cost;
    }
    invested += cost;
  }
  return true;
}
