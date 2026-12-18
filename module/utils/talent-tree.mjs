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

export function talentAcquisitionPayment(entry, enrollment, mode) {
  if (entry.payment) return entry.payment;
  // Older actor records stored points even when a choice was paid. Prefer
  // the saved mode, then the sole funded currency, then the current mode.
  const funded = talentBudgetModes("mixed").filter(key => enrollment.grants?.[key] > 0);
  const original = enrollment.definition?.system?.mode
    ?? (entry.itemId && funded.length === 1 && !entry.waived ? funded[0] : mode);
  const budget = original === "quantity" ? "quantity" : "points";
  return { budget, amount: entry.waived ? 0 : talentUnits(budget, entry) };
}

export const itemTalentAcquisitionPayment = talentAcquisitionPayment;

export function talentBudgetSpent(budget, enrollment, tree = null) {
  // With a missing source, infer one currency for the whole legacy ledger.
  // Using the queried budget here counted the same purchase twice.
  const mode = tree?.mode ?? (enrollment.grants?.quantity && !enrollment.grants?.points ? "quantity" : "points");
  return (enrollment.acquisitions || []).reduce((total, entry) => {
    if (entry.waived) return total;
    const payment = talentAcquisitionPayment(entry, enrollment, mode);
    return total + (payment.budget === budget ? payment.amount : 0);
  }, 0);
}

function acquisitionInvestment(tree, enrollment, entry) {
  if (entry.waived) return tree.mode === "quantity" ? 1 : 0;
  if (tree.mode === "mixed") return 1;
  const payment = talentAcquisitionPayment(entry, enrollment, tree.mode);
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

// Add everything reachable without spending a finite budget. Investment only
// increases, so a failed pass proves that no purchase order can reach the goal.
function reachableTalents(steps, excluded, goal) {
  const reached = new Set();
  let investment = 0, previous;
  do {
    previous = reached.size;
    for (const step of steps) {
      if (excluded.has(step.id) || reached.has(step.id) || investment < step.threshold) continue;
      if (!step.requires.every(id => reached.has(id))) continue;
      reached.add(step.id);
      investment += step.value;
      if (goal === step.id) return reached;
    }
  } while (previous !== reached.size);
  return reached;
}

function checkTalentPaths(tiers, nodes, scope, mode, report) {
  const thresholds = new Map(tiers.map(tier => [tier.id, tier.threshold]));
  const byId = new Map(nodes.map(node => [node.id, node]));
  const steps = nodes.map(node => {
    const prepared = prepareTalentReward(node, scope);
    const value = mode === "mixed" ? 1 : usesItemTalentBudgets(scope)
      ? itemTalentPayment(mode, node, prepared).amount : mode === "quantity" ? 1 : prepared?.points;
    return { id: node.id, requires: talentPrerequisiteIds(node), threshold: thresholds.get(node.tierId), value };
  });
  if (steps.some(step => !Number.isFinite(step.value))) return "InvalidCost";

  // Successive ranks in one replacement chain can share an exclusive group.
  // Siblings replacing the same rank can never coexist.
  const ancestors = new Map();
  for (const node of nodes) {
    const chain = new Set();
    for (let id = node.replaces; id && !chain.has(id); id = byId.get(id)?.replaces) chain.add(id);
    ancestors.set(node.id, chain);
  }
  function conflict(ids) {
    const groups = new Map(), replacements = new Map();
    for (const id of ids) {
      const node = byId.get(id);
      if (node.replaces) {
        if (replacements.has(node.replaces)) return [id, replacements.get(node.replaces)];
        replacements.set(node.replaces, id);
      }
      const group = talentExclusiveGroup(node);
      if (!group) continue;
      const other = groups.get(group);
      if (other && !ancestors.get(id).has(other) && !ancestors.get(other).has(id)) return [id, other];
      if (!other || ancestors.get(id).has(other)) groups.set(group, id);
    }
  }

  let attempts = 0;
  for (const node of nodes) {
    const required = new Set([node.id]);
    for (const id of required) for (const dep of talentPrerequisiteIds(byId.get(id))) required.add(dep);
    if (conflict(required)) {
      Object.assign(report, { name: node.reward.name, nodeId: node.id });
      return "ConflictingPath";
    }
    if (!thresholds.get(node.tierId)) continue;
    // Branch only when the optimistic path actually contains a conflict.
    // Cap the search so an unusually dense tree cannot lock up the editor.
    const paths = [new Set()];
    while (paths.length) {
      if (++attempts > 1024) {
        report.warning = "UnverifiedPaths";
        break;
      }
      const excluded = paths.pop();
      const reached = reachableTalents(steps, excluded, node.id);
      if (!reached.has(node.id)) {
        if (paths.length) continue;
        Object.assign(report, { name: node.reward.name, nodeId: node.id });
        return "UnreachableTier";
      }
      const pair = conflict(reached);
      if (!pair) break;
      for (const id of pair) if (!required.has(id)) paths.push(new Set([...excluded, id]));
    }
  }
  return null;
}

export function validateTalentDefinition(tiers, nodes, scope = "actor", mode = "points", report = {}) {
  if (!(["points", "quantity"].includes(mode) || (usesItemTalentBudgets(scope) && mode === "mixed"))) return "InvalidUpgradeMode";
  const positions = new Map(tiers.map((tier, index) => [tier.id, index]));
  const byId = new Map(nodes.map(node => [node.id, node]));
  if (positions.size !== tiers.length || byId.size !== nodes.length) return "InvalidTalent";
  if (tiers[0]?.threshold > 0) return "FirstTierLocked";
  for (const [index, tier] of tiers.entries()) {
    if (!Number.isSafeInteger(tier.threshold) || tier.threshold < (index ? tiers[index - 1].threshold : 0)) return "InvalidThreshold";
  }
  for (const node of nodes) {
    report.nodeId = node.id;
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
  delete report.nodeId;
  return checkTalentPaths(tiers, nodes, scope, mode, report);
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
      const paid = talentAcquisitionPayment(entry, enrollment, mode);
      return { state: "acquired", cost: entry.waived ? 0 : paid.amount, budget: paid.budget, points: entry.waived ? prepared?.points : entry.points,
        level: entry.level, effect: entry.effect, itemPoints: entry.ability ? acquiredAbilityItemPoints(entry) : null,
        replacedBy: confirmedReplacements.get(node.id), replaces: equipment ? entry.replaces : undefined,
        exclusiveGroup: entry.exclusiveGroup };
    }
    const group = talentExclusiveGroup(node);
    const exclusiveGroup = group ? node.exclusiveGroup.trim() : undefined;
    const price = { cost, budget, points: prepared?.points, itemPoints: prepared?.itemPoints, exclusiveGroup };
    if (pending.has(node.id)) return { state: "selected", ...price };
    if (prepared?.negativeCost) return { state: "blocked", reason: "NegativeCost", ...price };
    if (equipment && itemTalentBudget(mode, node) === "points" && prepared?.points < 0) return { state: "blocked", reason: "NegativeEquipmentPoints", ...price };
    if (equipment && node.replaces && replacedBy.has(node.replaces)) {
      return { state: "blocked", reason: "TalentAlreadyReplaced", conflict: replacedBy.get(node.replaces), ...price };
    }
    if (group) {
      const ancestors = new Set();
      for (let id = equipment ? node.replaces : null; id && !ancestors.has(id); id = chosen.get(id)?.replaces) ancestors.add(id);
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
      const { exclusiveGroup } = current;
      pending.set(id, { ...current.prepared, payment, ...(replaces ? { replaces } : {}),
        ...(exclusiveGroup ? { exclusiveGroup } : {}) });
      chosen.set(id, { replaces, exclusiveGroup });
      if (replaces) replacedBy.set(replaces, id);
      budgets[current.budget].balance -= current.cost;
      budgets[current.budget].drafted += current.cost;
      investment += mixed ? 1 : current.cost;
    }
  } while (pending.size > previousSize && pending.size < requested.length);
  for (const node of nodes) status.set(node.id, getStatus(node));
  return { pending, status, budgets, ...budgets[mode], valid: requested.length === pending.size };
}

// Replay a ledger using its paid amounts. For a proposed migration use the
// new relationships, but never reinterpret the prices or replacement history.
export function talentLedgerIssues(tree, record, { proposed = false } = {}) {
  const nodes = new Map((tree?.nodes ?? []).map(node => [node.id, node]));
  const tiers = new Map((tree?.tiers ?? []).map(tier => [tier.id, tier.threshold]));
  const entries = new Map(record.acquisitions.map(entry => [entry.nodeId, entry]));
  const issues = [], groups = new Map(), successors = new Map(), steps = [];
  const report = (key, entry) => issues.push({ key, entry });
  const descends = (id, from) => {
    const seen = new Set();
    for (let parent = entries.get(id)?.replaces; parent; parent = entries.get(parent)?.replaces) {
      if (seen.has(parent)) return false;
      if (parent === from) return true;
      seen.add(parent);
    }
    return false;
  };
  for (const [id, entry] of entries) {
    const node = nodes.get(id);
    const requires = new Set(proposed ? [] : talentPrerequisiteIds(entry));
    if (node) for (const dep of talentPrerequisiteIds(node)) requires.add(dep);
    if (entry.replaces) requires.add(entry.replaces);
    if ([...requires].some(dep => !entries.has(dep))) report("BrokenDependency", entry);
    const group = (!proposed && talentExclusiveGroup(entry)) || talentExclusiveGroup(node);
    if (group) {
      const peers = groups.get(group) ?? [];
      if (peers.some(peer => !descends(id, peer) && !descends(peer, id))) report("ExclusiveConflict", entry);
      peers.push(id);
      groups.set(group, peers);
    }
    const prior = entry.replaces;
    if ((node?.reward && (node.replaces || null) !== (prior || null))
      || (prior && (!entries.has(prior) || successors.has(prior) || descends(id, id)))) {
      report("BrokenReplacement", entry);
    }
    if (prior) successors.set(prior, id);
    if (tree) steps.push({ id, requires: [...requires], threshold: tiers.get(node?.tierId) ?? 0,
      value: acquisitionInvestment(tree, record, entry) });
  }
  // Separate unreachable thresholds from missing prerequisites or cycles.
  const possible = reachableTalents(steps.map(step => ({ ...step, threshold: 0 })), new Set());
  const reached = reachableTalents(steps, new Set());
  const byId = new Map(steps.map(step => [step.id, step]));
  for (const step of steps) {
    if (step.threshold > 0 && possible.has(step.id) && !reached.has(step.id)) report("UnfundedTier", entries.get(step.id));
    if (!possible.has(step.id) && step.requires.every(id => entries.has(id))
      && step.requires.some(dep => reachesTalent(dep, step.id, byId))) {
      report("BrokenDependency", entries.get(step.id));
    }
  }
  return issues;
}

export function canRevokeTalent(tree, enrollment, nodeId) {
  const nodes = new Map(tree.nodes.map(node => [node.id, node]));
  const tiers = new Map(tree.tiers.map(tier => [tier.id, tier.threshold]));
  const steps = enrollment.acquisitions.map(entry => {
    const node = nodes.get(entry.nodeId);
    return {
      id: entry.nodeId, value: acquisitionInvestment(tree, enrollment, entry),
      threshold: tiers.get(node?.tierId) ?? 0,
      requires: [...new Set([...talentPrerequisiteIds(entry), ...talentPrerequisiteIds(node ?? entry)])]
    };
  });
  if (steps.some(step => step.id !== nodeId && step.requires.includes(nodeId))) return false;
  const after = reachableTalents(steps, new Set([nodeId]));
  if (after.size === steps.length - 1) return true;
  // Allow repair of legacy ledgers without stranding any previously valid purchase.
  const before = reachableTalents(steps, new Set());
  return steps.every(step => step.id === nodeId || after.has(step.id) || !before.has(step.id));
}
