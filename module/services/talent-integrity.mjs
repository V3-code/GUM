import { talentBudgetModes, talentBudgetSpent, talentLedgerIssues, talentRewardLevel } from "../utils/talent-tree.mjs";
import { equipmentLocation } from "../utils/equipment-location.mjs";
import { equipmentAbilityOrigin } from "./equipment-ability-service.mjs";
import { chargeRequirement, equipmentUses, talentEnrollments, talentVersionState } from "./talent-tree-service.mjs";
import { savedTalentEffect } from "./talent-effect.mjs";

function activeGrant(subject, entry) {
  if (!entry.ability || equipmentLocation(subject.system) !== "equipped" || subject.parent?.documentName !== "Actor") return;
  return Array.from(subject.parent.items.values()).find(item => {
    const origin = equipmentAbilityOrigin(item);
    return origin?.equipmentId === subject.id && origin.grantId === entry.ability.id;
  });
}

// Compare the installed benefit with its receipt, never with the current price
// in the catalog. Retired equipment ranks no longer have an installed modifier.
export function talentDifferences(subject, record) {
  const retired = new Set(record.acquisitions.map(a => a.replaces).filter(Boolean));
  const results = new Map();
  for (const entry of record.acquisitions) {
    if (retired.has(entry.nodeId)) continue;
    let current, level;
    if (entry.itemId || entry.ability) {
      current = entry.itemId ? subject.items?.get?.(entry.itemId) : activeGrant(subject, entry);
      if (!current) {
        if (entry.itemId || (subject.parent?.documentName === "Actor" && equipmentLocation(subject.system) === "equipped")) {
          results.set(entry.nodeId, { missing: true });
        }
        continue;
      }
      level = talentRewardLevel(current);
    } else if (entry.modifierId) {
      const list = subject.type === "equipment" ? subject.system.eqp_modifiers : subject.system.modifiers;
      current = list?.[entry.modifierId];
      if (!current) {
        results.set(entry.nodeId, { missing: true });
        continue;
      }
      level = current.use_level_from_trait ? null : current.level ?? 1;
    } else continue;
    const baseline = entry.waived || entry.created === false ? entry.linkedName : entry.name;
    const nameChanged = Boolean(baseline && current.name && baseline !== current.name);
    const levelChanged = entry.level != null && String(level ?? "") !== String(entry.level);
    if (nameChanged || levelChanged) results.set(entry.nodeId, {
      nameChanged, levelChanged, acquiredName: baseline, currentName: current.name,
      acquiredLevel: entry.level, currentLevel: level ?? "—"
    });
  }
  return results;
}

function hasEffectLink(item, entry) {
  const { collection, id } = entry.effectLink;
  const link = collection === "stateEffectGroups" ? item.system.stateEffectGroups?.[id]?.effects?.[id]
    : collection === "onDamageEffects" ? item.system.onDamageEffects?.[id]
    : ["activationEffects.success", "activationEffects.failure"].includes(collection)
      ? item.system.activationEffects?.[collection.split(".")[1]]?.[id] : null;
  return !!link && (link.effectUuid || link.uuid) === entry.effect?.effectUuid;
}

const info = new Set(["ChangedOnSheet", "NewDefinition"]);
const warnings = new Set(["LocalVersion", "NoDefinitionBackup", "VersionNodeConflict", "VersionBudgetConflict", "RecoveredEffect"]);

function checkOrphans(subject, report) {
  const items = subject.documentName === "Actor" ? Array.from(subject.items.values()) : [subject];
  const records = item => item?.getFlag?.("gum", "talentTrees") ?? item?.flags?.gum?.talentTrees ?? [];
  const belongs = (owner, test) => records(owner).some(r => r.acquisitions?.some?.(a => a && test(a, r)));
  for (const item of items) {
    const flag = item.flags?.gum?.talentGrant;
    const grant = equipmentAbilityOrigin(item);
    const orphan = (name, owner = item, tree) => report.findings.push({
      key: "OrphanBenefit", owner: owner.name, tree, talent: name
    });
    if (flag && !belongs(item.parent ?? subject, (a, r) =>
      r.uuid === flag.treeUuid && a.nodeId === flag.nodeId && a.itemId === item.id)) {
      orphan(item.name, item.parent ?? subject, flag.treeUuid);
    }
    if (grant) {
      const equipment = (item.parent ?? subject).items?.get(grant.equipmentId);
      if (!equipment || !belongs(equipment, a => a.ability?.id === grant.grantId)) orphan(item.name, equipment);
    }
    const system = item.system ?? {};
    for (const [id, modifier] of Object.entries(item.type === "equipment" ? system.eqp_modifiers ?? {} : system.modifiers ?? {})) {
      const marker = modifier?.talentGrant;
      if (marker && !belongs(item, (a, r) => a.modifierId === id && a.nodeId === marker.nodeId && r.uuid === marker.treeUuid)) {
        orphan(modifier.name ?? id, item, marker.treeUuid);
      }
    }
    for (const [collection, links] of [
      ["stateEffectGroups", system.stateEffectGroups], ["onDamageEffects", system.onDamageEffects],
      ["activationEffects.success", system.activationEffects?.success], ["activationEffects.failure", system.activationEffects?.failure]
    ]) {
      for (const [id, link] of Object.entries(links ?? {})) {
        if (!link?.equipmentUpgrade && !link?.traitTalent && !link?.upgradeAttack) continue;
        if (!belongs(item, a => a.effectLink?.id === id && a.effectLink.collection === collection)) orphan(link.name ?? id);
      }
    }
  }
}

export async function inspectTalentTrees(subject) {
  if (!game.user.isGM) return null;
  const report = { trees: 0, purchases: 0, findings: [] };
  const owners = [subject];
  if (subject.documentName === "Actor") {
    for (const item of subject.items.values()) {
      if (item.getFlag?.("gum", "talentTrees")?.length) owners.push(item);
    }
  }
  const effects = new Map();
  for (const owner of owners) {
    for (const record of talentEnrollments(owner)) {
      report.trees++;
      const note = (key, entry, difference) => report.findings.push({
        owner: owner.name, tree: record.definition?.name || record.name || record.uuid,
        talent: entry?.name ?? entry?.nodeId, key, difference
      });
      if (!Array.isArray(record.acquisitions) || !record.grants || record.acquisitions.some(a => !a?.nodeId)) {
        note("InvalidLedger");
        continue;
      }
      report.purchases += record.acquisitions.length;
      const { tree, live, changed, problem } = await talentVersionState(owner, record);
      if (!live) note(record.definition ? "LocalVersion" : "TreeUnavailable");
      else if (changed) note(problem || (record.definition ? "NewDefinition" : "NoDefinitionBackup"));
      const nodes = new Map(tree?.system.nodes.map(n => [n.id, n]));
      const purchases = new Map(record.acquisitions.map(a => [a.nodeId, a]));
      for (const issue of talentLedgerIssues(tree?.system, record)) note(issue.key, issue.entry);
      let uses;
      if (purchases.size !== record.acquisitions.length) note("InvalidLedger");
      for (const budget of talentBudgetModes("mixed")) {
        if (talentBudgetSpent(budget, record, tree?.system) > (record.grants[budget] ?? 0)) note("InvalidBalance");
      }
      const differences = talentDifferences(owner, record);
      for (const entry of record.acquisitions) {
        const node = nodes.get(entry.nodeId);
        if (node == null && tree && !tree.recovery) note("MissingNode", entry);
        if (owner.type === "equipment") {
          const energy = entry.ability?.energy;
          if (energy?.source === "charges") {
            uses ??= equipmentUses(owner);
            const problem = chargeRequirement(uses, energy.cost);
            if (problem) note(problem, entry);
          }
          if (entry.replaces) {
            const prior = purchases.get(entry.replaces);
            if (prior?.modifierId && (owner.system.eqp_modifiers?.[prior.modifierId]
              || (node?.reward && (!entry.previousModifier || !entry.modifierId))
              || (entry.previousModifier?.id && prior.modifierId !== entry.previousModifier.id))) {
              note("BrokenReplacement", entry);
            }
          }
        }
        if (node?.reward && !entry.itemId && !entry.modifierId && !entry.ability && !entry.effectLink) note("MissingBenefit", entry);
        const diff = differences.get(entry.nodeId);
        if (diff) note(diff.missing ? "MissingBenefit" : "ChangedOnSheet", entry, diff);
        const item = entry.created && owner.items?.get?.(entry.itemId);
        if (item) {
          const origin = item.flags?.gum?.talentGrant;
          if (origin?.treeUuid !== record.uuid || origin.nodeId !== entry.nodeId) note("TalentOriginMismatch", entry);
        }
        if (!entry.effectLink) continue;
        if (!hasEffectLink(owner, entry)) note("BrokenAttachment", entry);
        const uuid = entry.effect?.effectUuid;
        if (uuid && !effects.has(uuid)) effects.set(uuid, await fromUuid(uuid).catch(() => null));
        if (effects.get(uuid)?.type !== "effect") note(savedTalentEffect(record, entry) ? "RecoveredEffect" : "UnavailableEffect", entry);
      }
    }
  }
  checkOrphans(subject, report);
  for (const row of report.findings) row.severity = info.has(row.key) ? "info" : warnings.has(row.key) ? "warning" : "error";
  return report;
}
