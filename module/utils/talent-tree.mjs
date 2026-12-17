import { calculateItemTraitCost } from "./trait-cost.mjs";
import { calculateAbilityPoints } from "./relative-skill-points.mjs";
import { prepareEquipmentUpgradeEffect } from "./equipment-upgrade-effect.mjs";
import { EQUIPMENT_ABILITY_TYPES } from "../services/equipment-ability-service.mjs";
import { prepareTraitTalent, usesLinkedTalentEffects } from "./trait-talent.mjs";

export const TALENT_REWARD_TYPES = ["advantage", "skill", "spell", "power"];
const EQUIPMENT_REWARD_TYPES = ["eqp_modifier", "effect", ...EQUIPMENT_ABILITY_TYPES];

export function talentRewardTypes(scope) {
  if (scope === "spell") return ["effect"];
  if (usesLinkedTalentEffects(scope)) return ["modifier", "effect"];
  return scope === "equipment" ? EQUIPMENT_REWARD_TYPES : TALENT_REWARD_TYPES;
}

export function talentRewardLevel(reward) {
  if (reward.type === "effect") return null;
  if (reward.type === "modifier") return reward.system.use_level_from_trait ? null : reward.system.level ?? 1;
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
  return Number(system.points ?? (type === "eqp_modifier" ? 0 : undefined));
}

function nativeEquipmentItemPoints(reward) {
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
  return nativeEquipmentItemPoints(reward);
}

export function prepareTalentReward(node, scope = "actor") {
  if (!talentRewardTypes(scope).includes(node.reward?.type)) return null;
  const reward = structuredClone(node.reward);
  const system = reward.system;
  if (usesLinkedTalentEffects(scope)) return prepareTraitTalent(node, reward, scope);
  if (scope === "equipment") {
    if (reward.type === "effect") {
      const effect = prepareEquipmentUpgradeEffect(node);
      return effect ? { reward, points: node.points ?? 1, effect } : null;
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
      const itemPoints = nativeEquipmentItemPoints(reward);
      return { reward, points: itemPoints, itemPoints, ability: { energy: energy.source === "native" ? { source: "native" } : energy } };
    }
    const level = node.level ?? Number(system.level ?? 1);
    if (!Number.isSafeInteger(level) || level < 0) return null;
    system.level = level;
    system.enabled = true;
    const itemPoints = nativeEquipmentItemPoints(reward);
    return { reward, points: itemPoints, itemPoints };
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

export function talentBudgetModes(mode) {
  return mode === "mixed" ? ["points", "quantity"] : [mode];
}

export function usesItemTalentBudgets(scope) {
  return scope === "equipment" || usesLinkedTalentEffects(scope);
}

export function unsupportedTalentReward(scope) {
  return { spell: "UnsupportedSpellReward", power: "UnsupportedTraitReward", trait: "UnsupportedTraitReward",
    equipment: "UnsupportedEquipmentReward" }[scope] ?? "UnsupportedReward";
}

export function itemTalentBudget(mode, node) {
  if (mode !== "mixed") return mode;
  const unpricedModifier = node.reward.type === "modifier" && node.reward.system.points == null;
  return node.budget ?? (unpricedModifier ? "quantity" : "points");
}

function itemTalentPayment(mode, node, prepared) {
  const budget = itemTalentBudget(mode, node);
  if (budget === "quantity") {
    const amount = node.choices ?? 1;
    return Number.isSafeInteger(amount) && amount > 0 ? { budget, amount } : null;
  }
  const amount = prepared.points;
  const fixedPrice = ["effect", "modifier"].includes(node.reward.type);
  const validAmount = fixedPrice ? Number.isSafeInteger(amount) : Number.isFinite(amount);
  return budget === "points" && validAmount && amount >= 0 ? { budget, amount } : null;
}

export function itemTalentAcquisitionPayment(entry, enrollment, mode) {
  if (entry.payment) return entry.payment;
  const original = enrollment.definition?.system?.mode ?? mode;
  const budget = original === "quantity" ? "quantity" : "points";
  return { budget, amount: talentUnits(budget, entry) };
}

export function talentBudgetSpent(budget, enrollment, tree = null) {
  return (enrollment.acquisitions || []).reduce((total, entry) => {
    if (entry.waived) return total;
    if (!usesItemTalentBudgets(tree?.scope)) return total + talentUnits(budget, entry);
    const payment = itemTalentAcquisitionPayment(entry, enrollment, tree.mode);
    return total + (payment.budget === budget ? payment.amount : 0);
  }, 0);
}

function acquisitionInvestment(tree, enrollment, entry) {
  if (!usesItemTalentBudgets(tree.scope)) return talentUnits(tree.mode, entry);
  if (tree.mode === "mixed") return 1;
  const payment = itemTalentAcquisitionPayment(entry, enrollment, tree.mode);
  return payment.budget === tree.mode ? payment.amount : 0;
}

export function explicitTalentPrerequisiteIds(entry) {
  if (Array.isArray(entry.requires)) return entry.requires;
  return entry.requires ? [entry.requires] : [];
}

export function talentPrerequisiteIds(entry) {
  const ids = explicitTalentPrerequisiteIds(entry);
  return entry.replaces && !ids.includes(entry.replaces) ? [...ids, entry.replaces] : ids;
}

export function talentExclusiveGroup(entry) {
  return typeof entry?.exclusiveGroup === "string" ? entry.exclusiveGroup.trim().toLowerCase() : "";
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

export function equipmentReplacementOptions(node, tiers, nodes) {
  if (node.reward.type !== "eqp_modifier") return [];
  const positions = new Map(tiers.map((tier, index) => [tier.id, index]));
  const byId = new Map(nodes.map(candidate => [candidate.id, candidate]));
  return nodes.filter(candidate => candidate.reward.type === "eqp_modifier"
    && positions.get(candidate.tierId) <= positions.get(node.tierId) && !reachesTalent(candidate.id, node.id, byId));
}

export function validateTalentDefinition(tiers, nodes, scope = "actor", mode = "points") {
  if (!(["points", "quantity"].includes(mode) || (usesItemTalentBudgets(scope) && mode === "mixed"))) return "InvalidUpgradeMode";
  const positions = new Map(tiers.map((tier, index) => [tier.id, index]));
  const byId = new Map(nodes.map(node => [node.id, node]));
  for (const [index, tier] of tiers.entries()) {
    if (!Number.isSafeInteger(tier.threshold) || tier.threshold < (index ? tiers[index - 1].threshold : 0)) return "InvalidThreshold";
  }
  for (const node of nodes) {
    if (!talentRewardTypes(scope).includes(node.reward?.type)) return unsupportedTalentReward(scope);
    if (!positions.has(node.tierId) || (node.level != null && !Number.isFinite(node.level))) return "InvalidTalent";
    if (node.replaces && (scope !== "equipment" || !equipmentReplacementOptions(node, tiers, nodes).some(candidate => candidate.id === node.replaces))) {
      return "InvalidTalentReplacement";
    }
    if (usesItemTalentBudgets(scope)) {
      if (scope === "equipment" && node.reward.type === "effect" && !prepareEquipmentUpgradeEffect(node)) return "InvalidUpgradeEffect";
      const prepared = prepareTalentReward(node, scope);
      if (!prepared) {
        if (scope === "spell") return "InvalidSpellTalent";
        if (usesLinkedTalentEffects(scope)) return "InvalidTraitTalent";
        return EQUIPMENT_ABILITY_TYPES.includes(node.reward.type) ? "InvalidUpgradeAbility" : "InvalidUpgradePrice";
      }
      if (!itemTalentPayment(mode, node, prepared)) {
        const budget = itemTalentBudget(mode, node);
        if (budget === "quantity") return "InvalidChoiceWeight";
        if (budget === "points" && node.reward.type === "modifier") return "InvalidTraitModifierPoints";
        if (budget === "points" && prepared.points < 0 && scope === "equipment") return "NegativeEquipmentPoints";
        return "InvalidUpgradePrice";
      }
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
  const equipment = tree.scope === "equipment";
  const weighted = usesItemTalentBudgets(tree.scope);
  const mixed = weighted && mode === "mixed";
  const tierById = new Map(tiers.map(tier => [tier.id, tier]));
  const acquired = new Map((enrollment.acquisitions || []).map(entry => [entry.nodeId, entry]));
  const byId = new Map(nodes.map(node => [node.id, node]));
  const chosen = new Map(acquired);
  const confirmedReplacements = new Map([...acquired.values()].filter(entry => equipment && entry.replaces).map(entry => [entry.replaces, entry.nodeId]));
  const replacedBy = new Map(confirmedReplacements);
  const budgets = Object.fromEntries(talentBudgetModes(mode).map(budget => {
    const spent = talentBudgetSpent(budget, enrollment, tree);
    const available = (enrollment.grants?.[budget] ?? 0) - spent;
    return [budget, { spent, available, balance: available, drafted: 0 }];
  }));
  const priorInvestment = [...acquired.values()].reduce((total, entry) => total + acquisitionInvestment(tree, enrollment, entry), 0);
  let investment = priorInvestment;
  const pending = new Map();
  const status = new Map();

  function getStatus(node) {
    const tier = tierById.get(node.tierId);
    let prepared;
    try { prepared = prepareTalentReward(node, tree.scope); } catch { prepared = null; }
    const payment = prepared && !prepared.negativeCost ? (weighted ? itemTalentPayment(mode, node, prepared)
      : { budget: mode, amount: mode === "quantity" ? 1 : prepared.points }) : null;
    const cost = payment?.amount;
    const budget = payment?.budget;
    if (acquired.has(node.id)) {
      const entry = acquired.get(node.id);
      const paid = weighted ? itemTalentAcquisitionPayment(entry, enrollment, mode) : { budget: mode, amount: talentUnits(mode, entry) };
      return { state: "acquired", cost: entry.waived ? 0 : paid.amount, budget: paid.budget, points: entry.waived ? prepared?.points : entry.points,
        level: entry.level, effect: entry.effect, itemPoints: entry.ability ? acquiredAbilityItemPoints(entry) : null,
        replacedBy: confirmedReplacements.get(node.id), replaces: equipment ? entry.replaces : undefined,
        exclusiveGroup: equipment ? entry.exclusiveGroup : undefined };
    }
    const price = { cost, budget, points: prepared?.points, itemPoints: prepared?.itemPoints };
    if (pending.has(node.id)) return { state: "selected", ...price };
    if (prepared?.negativeCost) return { state: "blocked", reason: "NegativeCost", ...price };
    if (equipment && itemTalentBudget(mode, node) === "points" && prepared?.points < 0) return { state: "blocked", reason: "NegativeEquipmentPoints", ...price };
    if (equipment && node.replaces && replacedBy.has(node.replaces)) {
      return { state: "blocked", reason: "TalentAlreadyReplaced", conflict: replacedBy.get(node.replaces), ...price };
    }
    const group = equipment ? talentExclusiveGroup(node) : "";
    if (group) {
      const ancestors = new Set();
      for (let id = node.replaces; id && !ancestors.has(id); id = chosen.get(id)?.replaces) ancestors.add(id);
      for (const [id, entry] of chosen) {
        if (!ancestors.has(id) && group === (talentExclusiveGroup(entry) || talentExclusiveGroup(byId.get(id)))) {
          return { state: "blocked", reason: "ExclusiveTalent", conflict: id, ...price };
        }
      }
    }
    if (!tier) return { state: "blocked", reason: "InvalidCost", ...price };
    const missing = talentPrerequisiteIds(node).filter(id => !acquired.has(id) && !pending.has(id));
    if (missing.length) {
      return { state: "blocked", reason: "NeedsTalent", missing, ...price };
    }
    if (tier.threshold > investment) return { state: "blocked", reason: "NeedsInvestment", amount: tier.threshold - investment, ...price };
    if (cost == null || !budgets[budget]) return { state: "blocked", reason: "InvalidCost", ...price };
    const balance = budgets[budget].balance;
    if (cost > balance) return { state: "blocked", reason: "NeedsBalance", amount: cost - balance, ...price };
    return { state: "available", ...price, prepared };
  }

  const requested = [...new Set(selectedIds)].filter(id => !acquired.has(id));
  let previousSize;
  do {
    previousSize = pending.size;
    for (const id of requested) {
      const node = byId.get(id);
      if (!node) continue;
      const current = getStatus(node);
      if (current.state !== "available") continue;
      const payment = { budget: current.budget, amount: current.cost };
      const replaces = equipment ? node.replaces : undefined;
      const exclusiveGroup = equipment && talentExclusiveGroup(node) ? node.exclusiveGroup.trim() : "";
      pending.set(id, weighted ? { ...current.prepared, payment, ...(replaces ? { replaces } : {}), ...(exclusiveGroup ? { exclusiveGroup } : {}) } : current.prepared);
      if (equipment) {
        chosen.set(id, { replaces, exclusiveGroup });
        if (replaces) replacedBy.set(replaces, id);
      }
      budgets[current.budget].balance -= current.cost;
      budgets[current.budget].drafted += current.cost;
      investment += mixed ? 1 : current.cost;
    }
  } while (pending.size > previousSize && pending.size < requested.length);
  for (const node of nodes) status.set(node.id, getStatus(node));
  return { pending, status, budgets, ...budgets[mode], valid: requested.length === pending.size };
}

export function canRevokeTalent(tree, enrollment, nodeId) {
  const acquisitions = enrollment.acquisitions;
  const nodes = new Map(tree.nodes.map(node => [node.id, node]));
  const tiers = new Map(tree.tiers.map(tier => [tier.id, tier.threshold]));
  let invested = 0;
  let investedAfter = 0;
  for (const entry of acquisitions) {
    const cost = acquisitionInvestment(tree, enrollment, entry);
    if (entry.nodeId !== nodeId) {
      const node = nodes.get(entry.nodeId);
      const threshold = tiers.get(node?.tierId) ?? 0;
      if (entry.replaces === nodeId || talentPrerequisiteIds(node ?? entry).includes(nodeId) || (invested >= threshold && investedAfter < threshold)) return false;
      investedAfter += cost;
    }
    invested += cost;
  }
  return true;
}
