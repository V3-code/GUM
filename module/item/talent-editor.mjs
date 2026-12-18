import { evaluateTalentDraft, talentPrerequisiteIds, talentRewardLevel } from "../utils/talent-tree.mjs";
import { decorateTalentTree, layoutTalentTier } from "../apps/talent-tree-graph.mjs";

const label = (key, args) => args ? game.i18n.format("GUM.Talents." + key, args) : game.i18n.localize("GUM.Talents." + key);

export function editorTypeName(type) {
  return game.i18n.localize((["eqp_modifier", "modifier", "effect"].includes(type) ? "GUM.Talents.Type." : "GUM.Template.ItemType.") + type);
}

export function moveEditorTalent(system, id, tierId, targetId) {
  const { nodes, tiers } = system;
  const node = nodes.find(entry => entry.id === id);
  if (!node || id === targetId || !tiers.some(tier => tier.id === tierId)) return;
  nodes.splice(nodes.indexOf(node), 1);
  const index = nodes.findIndex(other => other.id === targetId && other.tierId === tierId);
  node.tierId = tierId;
  nodes.splice(index < 0 ? nodes.length : index, 0, node);
}

export function editorPrice(status) {
  const amount = status.cost;
  return amount == null ? "—" : status.budget === "quantity"
    ? amount === 1 ? label("OneChoice") : label("ChoiceCost", { amount })
    : label("PointBadge", { points: amount });
}

function blockedReason(status, mode, names) {
  if (!status.reason) return "";
  const key = mode === "mixed" && status.reason === "NeedsInvestment" ? "NeedsUpgrades" : status.reason;
  return label(key, {
    name: status.missing?.map(id => names.get(id) ?? id).join(", ") ?? names.get(status.conflict),
    units: label(status.budget === "quantity" ? "Quantity" : "Points"), amount: status.amount
  });
}

// A preview has no subject, enrollment or purchase callback. Recompute from the
// definition every time so dependent selections fall away with a prerequisite.
export function editorView(system, tiers, editor) {
  const { playing, grants, selected, activeId, folded } = editor;
  const plan = evaluateTalentDraft(system, { grants, acquisitions: [] }, playing ? selected : []);
  const names = new Map(system.nodes.map(n => [n.id, n.reward.name]));
  const map = playing || editor.map;
  const byId = new Map();
  for (const tier of tiers) {
    tier.folded = !map && folded.has(tier.id);
    const { connections } = layoutTalentTier(tier.nodes);
    for (const node of tier.nodes) {
      const status = plan.status.get(node.id);
      const price = editorPrice(status);
      Object.assign(node, {
        price, quantity: status.budget === "quantity", group: node.exclusiveGroup, replacement: node.replaces,
        requirements: talentPrerequisiteIds(node), connections: JSON.stringify(connections.get(node.id)),
        state: playing ? status.state : "editing", reason: blockedReason(status, system.mode, names),
        picked: status.state === "selected", blocked: status.state === "blocked",
        typeName: editorTypeName(node.reward.type),
        actualLevel: node.level ?? talentRewardLevel(node.reward)
      });
      byId.set(node.id, node);
    }
  }
  decorateTalentTree(tiers, byId, plan.pending);
  const active = byId.get(activeId) ?? byId.values().next().value;
  if (active) {
    active.active = true;
    active.unlocks = [...byId.values()].filter(n => n.requirements.includes(active.id))
      .map(n => ({ id: n.id, name: n.reward.name, replacesActive: n.replaces === active.id }));
    active.links = active.requirements.map(id => ({
      id, name: names.get(id) ?? id, replacement: id === active.replaces, met: plan.pending.has(id),
      removable: active.prerequisites.some(p => p.id === id)
    }));
    if (playing) active.stateLabel = label(active.retired ? "TalentReplaced" : "State." + active.state);
  }
  const budgets = Object.entries(plan.budgets).map(([key, value]) => ({
    key, label: label(key === "points" ? "Points" : "Quantity"), ...value
  }));
  return { active, playing, map, budgets, pendingIds: [...plan.pending.keys()],
    groups: [...new Set(system.nodes.map(node => node.exclusiveGroup).filter(Boolean))] };
}
