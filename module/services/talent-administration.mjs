import { talentBudgetSpent, prepareTalentReward, itemTalentBudget } from "../utils/talent-tree.mjs";
import { buildEquipmentModifierAttachment } from "../utils/equipment-modifier-attachment.mjs";
import { buildEquipmentUpgradeEffectAttachment, findEquipmentUpgradeEffect } from "../utils/equipment-upgrade-effect.mjs";
import { buildTraitTalentEffect, equivalentTraitTalent } from "../utils/trait-talent.mjs";
import { equipmentLocation } from "../utils/equipment-location.mjs";
import { equipmentAbilityOrigin } from "./equipment-ability-service.mjs";
import { savedTalentEffect } from "./talent-effect.mjs";
import { checkTalentAttachment, linkedTalentEffect as linked, talentScope, talentEnrollments, findEquivalentTalentItem, initialTalentTrees, canBuyItemTalents,
  canConfigureTalentEquipment, mutateTalentRecords, losesChargeCapacity, hasProgress, canonical } from "./talent-tree-service.mjs";

function price(system, node) {
  const budget = itemTalentBudget(system.mode, node);
  if (budget === "quantity") return { budget, amount: system.scope === "actor" || !system.scope ? 1 : node.choices ?? 1 };
  try { return { budget, amount: prepareTalentReward(node, system.scope)?.points }; }
  catch { return { budget, amount: null }; }
}

export function versionChanges(record, live) {
  const before = record.definition?.system;
  if (!before || !live) return [];
  const next = live.system;
  const rows = [];
  const old = new Map(before.nodes.map(n => [n.id, n]));
  const acquired = new Set(record.acquisitions.map(a => a.nodeId));
  const name = n => n.reward.name;
  for (const node of next.nodes) {
    const prior = old.get(node.id);
    if (!prior) { rows.push({ key: "AddedNode", name: name(node) }); continue; }
    old.delete(node.id);
    const from = price(before, prior), to = price(next, node);
    const installed = acquired.has(node.id);
    if (canonical(from) !== canonical(to)) rows.push({ key: "PriceChange", name: name(node), from, to, installed });
    if (name(prior) !== name(node)) rows.push({ key: "NameChange", installed, name: name(prior) + " → " + name(node) });
    const terms = n => {
      const copy = structuredClone(n);
      for (const key of ["budget", "choices", "points"]) delete copy[key];
      delete copy.reward.name;
      if (copy.reward.type !== "effect" && copy.reward.system) {
        for (const key of ["points", "points_skill", "points_per_level"]) delete copy.reward.system[key];
      }
      return copy;
    };
    if (canonical(terms(prior)) !== canonical(terms(node))) rows.push({ key: "ChangedNode", name: name(node), installed });
  }
  for (const node of old.values()) rows.push({ key: "RemovedNode", name: name(node), installed: acquired.has(node.id) });
  if (canonical(before.tiers) !== canonical(next.tiers)) rows.push({ key: "ChangedTiers" });
  if (record.definition.name !== live.name || record.definition.img !== live.img || before.selfEnroll !== next.selfEnroll) {
    rows.push({ key: "ChangedHeader" });
  }
  return rows;
}

const listName = item => item.type === "equipment" ? "eqp_modifiers" : "modifiers";
const retired = (record, entry) => record.acquisitions.some(a => a.replaces === entry.nodeId);
const granted = (item, entry) => Array.from(item.parent?.items?.values?.() ?? []).find(doc => {
  const origin = equipmentAbilityOrigin(doc);
  return origin?.equipmentId === item.id && origin.grantId === entry.ability.id;
});

export function adminOptions(subject, record) {
  if (!game.user.isGM || !record || !subject.isOwner) return [];
  const actor = talentScope(subject) === "actor";
  if (!actor && !canBuyItemTalents(subject) && !canConfigureTalentEquipment(subject)) return [];
  if (!hasProgress(record)) return [{ action: "detach", key: "AdminDetach" }];
  if (!actor && !canBuyItemTalents(subject)) return [];
  const options = [];
  for (const entry of record.acquisitions) {
    if (retired(record, entry)) continue;
    const missing = actor ? entry.created && !subject.items.has(entry.itemId)
      : (entry.modifierId && !subject.system[listName(subject)]?.[entry.modifierId])
        || (entry.effectLink && !linked(subject, entry.effectLink))
        || (entry.ability && equipmentLocation(subject.system) === "equipped" && !granted(subject, entry));
    if (missing) options.push({ action: "repair", key: "AdminRepair", id: entry.nodeId, name: entry.name });
  }
  if (record.acquisitions.length) options.push({ action: "refund", key: "AdminRefund" });
  options.push({ action: "reset", key: "AdminReset" }, { action: "detach", key: "AdminDetach" });
  return options;
}

export function adminBudgets(record) {
  return ["points", "quantity"].map(budget => ({
    budget, total: record.grants[budget] ?? 0, spent: talentBudgetSpent(budget, record, record.definition?.system)
  })).filter(row => row.total || row.spent);
}

// Build a fresh plan both before confirmation and under the actor-wide lock.
// No client-provided document content is ever accepted for a repair.
export function planTalentAdmin(subject, uuid, action, id) {
  if (!game.user.isGM || !subject.isOwner) return { error: "NoPermission" };
  const records = talentEnrollments(subject);
  const record = records.find(r => r.uuid === uuid);
  const option = adminOptions(subject, record).find(o => o.action === action && o.id === id);
  if (!option) return { error: action === "detach" ? "UpgradeTreeHasProgress" : "DraftChanged" };
  const repair = action === "repair";
  const entries = record.acquisitions.filter(a => !repair || a.nodeId === id);
  const actor = talentScope(subject) === "actor";
  const changes = {}, docs = [], preserved = [], names = [];
  const list = listName(subject);
  const seen = new Set();
  for (const entry of entries) {
    const node = record.definition?.system.nodes.find(n => n.id === entry.nodeId);
    if (actor) {
      if (!entry.created || entry.waived) { preserved.push(entry.name); continue; }
      const item = subject.items.get(entry.itemId);
      if (!entry.itemId || seen.has(entry.itemId) || records.some(r => r.acquisitions.some(a => a !== entry && a.itemId === entry.itemId))) {
        return { error: "TalentOriginMismatch" };
      }
      seen.add(entry.itemId);
      if (repair) {
        if (item || !node) return { error: "RepairUnavailable" };
        const prepared = prepareTalentReward(node);
        if (!prepared) return { error: "RepairUnavailable" };
        if (findEquivalentTalentItem(subject, node)) return { error: "EquivalentItem" };
        const trees = node.inheritTrees === false ? [] : initialTalentTrees(prepared.reward.type, node.inheritedTrees);
        const gum = { talentGrant: { treeUuid: uuid, nodeId: entry.nodeId } };
        if (trees.length) gum.talentTrees = trees;
        docs.push({ ...prepared.reward, _id: entry.itemId, flags: { gum } });
      } else if (item) {
        const grant = item.flags?.gum?.talentGrant;
        if (grant?.treeUuid !== uuid || grant.nodeId !== entry.nodeId) return { error: "TalentOriginMismatch" };
        if ((item.getFlag?.("gum", "talentTrees") ?? item.flags?.gum?.talentTrees ?? []).some(hasProgress)) return { error: "NestedTreeProgress" };
        docs.push({ ...item.toObject(), _id: item.id });
      }
      names.push(item?.name ?? entry.name);
      continue;
    }
    names.push(entry.name);
    const equipment = subject.type === "equipment";
    const marker = { treeUuid: uuid, nodeId: entry.nodeId };
    if (entry.ability && repair) {
      if (!entry.ability.reward) return { error: "RepairUnavailable" };
      docs.push({ ...entry.ability.reward, flags: { gum: { equipmentAbility: { equipmentId: subject.id, grantId: entry.ability.id } } } });
    }
    for (const part of [entry.modifierId && { collection: list, id: entry.modifierId }, entry.effectLink].filter(Boolean)) {
      const { collection, id: key } = part;
      const modifier = part !== entry.effectLink;
      const existing = modifier ? subject.system[list]?.[key] : linked(subject, part);
      const issue = checkTalentAttachment(subject, records, record, entry, modifier, existing);
      if (issue) return { error: issue };
      if (!repair) {
        if (!existing) continue;
        changes["system." + collection + ".-=" + key] = null;
      } else if (!existing) {
        if (!node) return { error: "RepairUnavailable" };
        const prepared = prepareTalentReward(node, talentScope(subject));
        if (!prepared) return { error: "RepairUnavailable" };
        let data;
        if (modifier) {
          const copy = equipment ? buildEquipmentModifierAttachment(prepared.reward, key, node.sourceUuid) : prepared.modifier;
          if (!copy) return { error: "RepairUnavailable" };
          if (equipment ? findEquivalentTalentItem(subject, node) : equivalentTraitTalent(subject.system, { modifier: copy })) return { error: "EquivalentItem" };
          data = { ...copy, talentGrant: marker };
        } else {
          if (!entry.effect) return { error: "RepairUnavailable" };
          if (equipment ? findEquipmentUpgradeEffect(subject, entry.effect) : equivalentTraitTalent(subject.system, { effect: entry.effect })) return { error: "EquivalentItem" };
          const attachment = equipment ? buildEquipmentUpgradeEffectAttachment(entry.effect, prepared.reward, key) : buildTraitTalentEffect(entry.effect, key);
          if (attachment.collection !== collection) return { error: "BrokenAttachment" };
          data = attachment.data;
        }
        changes["system." + collection + "." + key] = data;
      }
    }
  }
  if (subject.type === "equipment") {
    const projected = { ...subject.system.eqp_modifiers };
    for (const [path, value] of Object.entries(changes)) {
      if (!path.startsWith("system.eqp_modifiers.")) continue;
      const key = path.split(".").at(-1);
      if (value) projected[key] = value;
      else delete projected[key.slice(2)];
    }
    if (losesChargeCapacity(subject, repair ? records : records.filter(r => r !== record), Object.values(projected))) return { error: "ChargeCapacityInUse" };
  }
  const token = canonical([uuid, action, id, records, changes, docs, actor ? null : subject.system]);
  return { option, names, preserved, docs, changes, token, budgets: adminBudgets(record), record };
}

function sameRecords(subject, records) {
  return canonical(talentEnrollments(subject)) === canonical(records);
}

async function applyAttachments(subject, records, changes) {
  const before = talentEnrollments(subject);
  const edits = Object.keys(changes).map(path => {
    const parts = path.split(".");
    const key = parts.pop();
    const remove = key.startsWith("-=");
    const id = remove ? key.slice(2) : key;
    const read = () => parts.reduce((data, part) => data?.[part], subject)?.[id];
    const inverse = [...parts, remove ? id : "-=" + id].join(".");
    const saved = remove ? foundry.utils.deepClone(read()) : null;
    return { applied: () => (read() == null) === remove, inverse, saved };
  });
  try {
    await subject.update({ ...changes, "flags.gum.talentTrees": records });
    if (sameRecords(subject, records) && edits.every(edit => edit.applied())) return;
  } finally {
    if (!sameRecords(subject, records) || !edits.every(edit => edit.applied())) {
      const rollback = Object.fromEntries(edits.filter(e => e.applied()).map(e => [e.inverse, e.saved]));
      if (!sameRecords(subject, before)) rollback["flags.gum.talentTrees"] = before;
      if (Object.keys(rollback).length) await subject.update(rollback);
    }
  }
  return "AdminFailed";
}

export function applyTalentAdmin(subject, uuid, action, id, token) {
  if (!game.user.isGM || !subject.isOwner) return Promise.resolve("NoPermission");
  return mutateTalentRecords(subject, uuid, async (records, verify) => {
    const plan = planTalentAdmin(subject, uuid, action, id);
    if (plan.error) return plan.error;
    if (plan.token !== token) return "DraftChanged";
    const record = records.find(r => r.uuid === uuid);
    const repair = action === "repair";
    if (repair) {
      const entry = record.acquisitions.find(a => a.nodeId === id);
      if (entry.effect && !savedTalentEffect(record, entry)) {
        const source = await fromUuid(entry.effect.effectUuid).catch(() => null);
        if (source?.type !== "effect") return "MissingUpgradeEffect";
        if (planTalentAdmin(subject, uuid, action, id).token !== token) return "DraftChanged";
      }
    } else if (action === "detach") records.splice(records.indexOf(record), 1);
    else {
      record.acquisitions = [];
      if (action === "reset") record.grants = { points: 0, quantity: 0 };
    }
    const blocked = verify();
    if (blocked) return blocked;
    if (Object.keys(plan.changes).length) return applyAttachments(subject, records, plan.changes);
    const owner = talentScope(subject) === "actor" ? subject : subject.parent;
    const docs = plan.docs;
    if (docs.length && !owner?.isOwner) return "NoPermission";
    const ids = docs.map(doc => doc._id ??= foundry.utils.randomID());
    if (repair && ids.some(key => owner.items.has(key))) return "DraftChanged";
    const before = talentEnrollments(subject);
    let committed = false;
    try {
      if (docs.length) {
        if (repair) await owner.createEmbeddedDocuments("Item", docs, { keepId: true, gumEquipmentAbilitySync: owner !== subject });
        else await owner.deleteEmbeddedDocuments("Item", ids, { gumTalentRevocation: true });
        if (ids.some(key => owner.items.has(key) !== repair)) return "AdminFailed";
      }
      const stale = verify();
      if (stale) return stale;
      await subject.setFlag("gum", "talentTrees", records);
      committed = sameRecords(subject, records);
      if (!committed) return "AdminFailed";
    } finally {
      if (!committed) {
        if (!sameRecords(subject, before) && !verify()) await subject.setFlag("gum", "talentTrees", before);
        if (repair) {
          const added = ids.filter(key => owner.items.has(key));
          if (added.length) await owner.deleteEmbeddedDocuments("Item", added, { gumTalentRevocation: true, gumEquipmentAbilitySync: true });
        } else {
          const removed = docs.filter(doc => !owner.items.has(doc._id));
          if (removed.length) await owner.createEmbeddedDocuments("Item", removed, { keepId: true });
        }
      }
    }
  });
}
