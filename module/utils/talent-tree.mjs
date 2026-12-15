import { calculateItemTraitCost } from "./trait-cost.mjs";
import { calculateRelativeSkillPoints } from "./relative-skill-points.mjs";

export const TALENT_REWARD_TYPES = ["advantage", "spell", "power"];

export function prepareTalentReward(node) {
  if (!TALENT_REWARD_TYPES.includes(node.reward?.type)) return null;
  const reward = structuredClone(node.reward);
  const system = reward.system;
  if (node.level !== null && node.level !== undefined) {
    if (system.can_level || reward.type === "advantage") system.level = node.level;
    else {
      system.skill_level = node.level;
      if (system.auto_points !== false) {
        const field = reward.type === "power" ? "points_skill" : "points";
        system[field] = system.cost_mode === "linear" || system.difficulty === "linear" ? Math.max(0, node.level * (Number(system.cost_per_level) || 1))
          : calculateRelativeSkillPoints(system.difficulty, node.level);
      }
    }
  }
  const points = reward.type === "spell" ? Number(system.points)
    : calculateItemTraitCost(reward).finalPoints + (reward.type === "power" ? Number(system.points_skill || 0) : 0);
  return { reward, points: Number.isFinite(points) && points >= 0 ? points : null };
}

export function talentUnits(mode, acquisition) {
  return mode === "quantity" ? 1 : acquisition.points ?? 0;
}

export function validateTalentDefinition(tiers, nodes) {
  const positions = new Map(tiers.map((tier, index) => [tier.id, index]));
  const byId = new Map(nodes.map(node => [node.id, node]));
  for (const [index, tier] of tiers.entries()) {
    if (!Number.isSafeInteger(tier.threshold) || tier.threshold < (index ? tiers[index - 1].threshold : 0)) return "InvalidThreshold";
  }
  for (const node of nodes) {
    if (!positions.has(node.tierId) || (node.level !== null && !Number.isFinite(node.level))) return "InvalidTalent";
    const visited = new Set([node.id]);
    let current = node;
    while (current.requires) {
      const next = byId.get(current.requires);
      if (!next || visited.has(next.id) || positions.get(next.tierId) > positions.get(current.tierId)) return "InvalidPrerequisite";
      visited.add(next.id);
      current = next;
    }
  }
  return null;
}

export function evaluateTalentDraft(tree, enrollment, selectedIds) {
  const { mode, tiers, nodes } = tree;
  const tierById = new Map(tiers.map(tier => [tier.id, tier]));
  const acquired = new Map((enrollment.acquisitions || []).map(entry => [entry.nodeId, entry]));
  const spent = [...acquired.values()].reduce((total, entry) => total + (entry.waived ? 0 : talentUnits(mode, entry)), 0);
  let balance = (enrollment.grants?.[mode] ?? 0) - spent;
  const priorInvestment = [...acquired.values()].reduce((total, entry) => total + talentUnits(mode, entry), 0);
  let investment = priorInvestment;
  const pending = new Map();
  const status = new Map();

  function getStatus(node) {
    const tier = tierById.get(node.tierId);
    let prepared;
    try { prepared = prepareTalentReward(node); } catch { prepared = null; }
    const cost = prepared && (mode === "quantity" ? 1 : prepared.points);
    if (acquired.has(node.id)) {
      const entry = acquired.get(node.id);
      return { state: "acquired", cost: entry.waived ? 0 : talentUnits(mode, entry) };
    }
    if (pending.has(node.id)) return { state: "selected", cost };
    if (!tier) return { state: "blocked", reason: "InvalidCost", cost };
    if (node.requires && !acquired.has(node.requires) && !pending.has(node.requires)) {
      return { state: "blocked", reason: "NeedsTalent", requires: node.requires, cost };
    }
    if (tier.threshold > investment) return { state: "blocked", reason: "NeedsInvestment", amount: tier.threshold - investment, cost };
    if (cost == null) return { state: "blocked", reason: "InvalidCost", cost };
    if (cost > balance) return { state: "blocked", reason: "NeedsBalance", amount: cost - balance, cost };
    return { state: "available", cost, prepared };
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
  const acquiredIds = new Set(acquisitions.map(entry => entry.nodeId));
  let invested = 0;
  let investedAfter = 0;
  for (const entry of acquisitions) {
    const cost = talentUnits(tree.mode, entry);
    if (entry.nodeId !== nodeId) {
      const node = nodes.get(entry.nodeId);
      const threshold = tiers.get(node?.tierId) ?? 0;
      const requires = node?.requires ?? entry.requires;
      if ((requires === nodeId && acquiredIds.has(requires)) || (invested >= threshold && investedAfter < threshold)) return false;
      investedAfter += cost;
    }
    invested += cost;
  }
  return true;
}
