import { contentSourceService } from "./content-source-service.mjs";
import { snapshotTalentEffect } from "./talent-effect.mjs";
import { coordinateTalents } from "./talent-coordinator.mjs";
import { talentLedgerIssues, canRevokeTalent, talentAcquisitionPayment, evaluateTalentDraft, hasNegativeTalentCost, prepareTalentReward, TALENT_REWARD_TYPES, talentBudgetModes, talentBudgetSpent, talentPrerequisiteIds, talentRewardLevel } from "../utils/talent-tree.mjs";
import { resolveEquipment } from "../utils/equipment-resolution.mjs";
import { buildEquipmentModifierAttachment } from "../utils/equipment-modifier-attachment.mjs";
import { buildEquipmentUpgradeEffectAttachment, EQUIPMENT_UPGRADE_DAMAGE_TRIGGER, findEquipmentUpgradeEffect, prepareEquipmentUpgradeEffect } from "../utils/equipment-upgrade-effect.mjs";
import { isPersistentStateEffectAction } from "../utils/state-effect-groups.mjs";
import { EQUIPMENT_ABILITY_TYPES, equipmentAbilityOrigin } from "./equipment-ability-service.mjs";
import { buildTraitTalentEffect, equivalentTraitTalent, TALENT_ACTIVATION_OUTCOMES, TRAIT_TALENT_TYPES, traitTalentCostPreview,
  usesLinkedTalentEffects, usesTalentActivationEffects } from "../utils/trait-talent.mjs";

const mutations = new Map();
const treeType = "talent_tree";
const treeScope = tree => tree.system?.scope ?? "actor";

export function talentScope(document) {
  if (TRAIT_TALENT_TYPES.includes(document.type)) return "trait";
  return ["equipment", "power", "spell"].includes(document.type) ? document.type : "actor";
}

export function canBuyItemTalents(item) {
  const scope = talentScope(item);
  if (scope === "equipment") return isSingleTalentEquipment(item);
  return usesLinkedTalentEffects(scope) && item.parent?.documentName === "Actor" && !equipmentAbilityOrigin(item);
}

export function talentEnrollments(document) {
  return foundry.utils.deepClone(document.getFlag("gum", "talentTrees") || []);
}

async function storeTalentRecords(subject, records) {
  const expected = canonical(records);
  await subject.setFlag("gum", "talentTrees", records);
  if (canonical(talentEnrollments(subject)) !== expected) return "TalentWriteFailed";
}

export function isManagedTalentItem(item) {
  const actor = item?.parent;
  return Boolean(item?.id && actor?.documentName === "Actor" && actor.getFlag?.("gum", "talentTrees")?.some(record =>
    record.acquisitions?.some(entry => entry.itemId === item.id)));
}

function missingReward(actor, record) {
  if (talentScope(actor) !== "actor") return null;
  return record.acquisitions.find(entry => entry.itemId && !actor.items.has(entry.itemId));
}

export function isSingleTalentEquipment(item) {
  return item.parent?.documentName === "Actor" && Number(item.system?.quantity ?? 1) === 1;
}

export function canConfigureTalentEquipment(item) {
  return game.user.isGM && !item.parent && (!item.pack || !game.packs.get(item.pack)?.locked);
}

export function equipmentTalentOwnsModifier(item, modifierId) {
  return talentEnrollments(item).some(record => record.acquisitions.some(entry => entry.modifierId === modifierId));
}

export function equipmentTalentOwnsEffect(item, collection, id) {
  return talentEnrollments(item).some(record => record.acquisitions.some(entry => entry.effectLink?.collection === collection && entry.effectLink.id === id));
}

export function hasEquipmentTalentUpgrades(item) {
  return talentEnrollments(item).some(record => record.acquisitions.length > 0);
}

export async function getTalentTree(uuid) {
  if (!uuid) return null;
  const item = await fromUuid(uuid).catch(() => null);
  if (item?.type !== treeType) return null;
  const source = item.pack ? game.packs.get(item.pack) : item;
  return game.user.isGM || source?.testUserPermission(game.user, "OBSERVER") ? item : null;
}

function snapshot(tree) {
  const source = tree.toObject?.() ?? tree;
  return foundry.utils.deepClone({ uuid: tree.uuid, name: source.name, img: source.img, system: source.system });
}

// Foundry can reorder object keys on save. Array order (tiers and nodes) is significant.
function canonical(value) {
  return JSON.stringify(value, (_, v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]])) : v);
}

// Only the tree definitions travel with a permanent reward. Never copy a
// character's ledger, revision, ownership, or unrelated module flags.
export function initialTalentTrees(type, records) {
  const scope = talentScope({ type });
  if (!usesLinkedTalentEffects(scope) || !Array.isArray(records)) return [];
  const seen = new Set(), trees = [];
  for (const record of records) {
    if (!record?.uuid || seen.has(record.uuid)) continue;
    const definition = record.definition;
    if (definition && treeScope(definition) !== scope) continue;
    seen.add(record.uuid);
    const initial = { uuid: record.uuid, name: definition?.name || record.name,
      grants: { points: 0, quantity: 0 }, acquisitions: [] };
    if (definition) {
      initial.definition = snapshot({ ...definition, uuid: record.uuid });
      initial.definitionVersion = 1;
    }
    trees.push(initial);
  }
  return trees;
}

export function talentRewardSnapshot(source, scope = "actor") {
  const { name, type, img, system, effects, flags } = source.toObject();
  const reward = { name, type, img, system, effects };
  const records = flags?.gum?.talentTrees;
  if (Array.isArray(records) && usesLinkedTalentEffects(talentScope({ type }))) {
    // Older directory copies may still have installed attachments.
    for (const record of records) {
      for (const entry of record.acquisitions ?? []) {
        if (entry.modifierId) delete system.modifiers?.[entry.modifierId];
        const link = entry.effectLink;
        if (link?.collection === "stateEffectGroups") delete system.stateEffectGroups?.[link.id];
        for (const outcome of TALENT_ACTIVATION_OUTCOMES) {
          if (link?.collection === "activationEffects." + outcome) delete system.activationEffects?.[outcome]?.[link.id];
        }
      }
    }
  }
  const inheritedTrees = scope === "actor" ? initialTalentTrees(type, records) : [];
  return { reward, inheritedTrees };
}

function hasProgress(record) {
  return record.acquisitions?.length > 0 || Object.values(record.grants ?? {}).some(Boolean);
}

// Cosmetic fields and future prices do not change benefits already installed.
// Relationship changes are checked against the complete ledger below.
function installedTerms(node) {
  const copy = foundry.utils.deepClone(node);
  for (const key of ["points", "choices", "budget", "tierId", "requires", "exclusiveGroup"]) delete copy[key];
  for (const data of [copy.reward, copy.linkedEffect]) {
    if (!data) continue;
    delete data.name;
    delete data.img;
  }
  const system = copy.reward?.system;
  if (system) {
    delete system.description;
    if (copy.reward.type !== "effect") {
      for (const key of ["points", "points_per_level", "points_skill"]) delete system[key];
    }
  }
  return canonical(copy);
}

function migrationProblem(record, next) {
  const old = record.definition?.system;
  const currencies = talentBudgetModes(next.mode);
  if (Object.entries(record.grants).some(([key, amount]) => amount && !currencies.includes(key))) return "VersionBudgetConflict";

  for (const entry of record.acquisitions) {
    const payment = talentAcquisitionPayment(entry, record, next.mode);
    if (!entry.waived && payment.amount && !currencies.includes(payment.budget)) return "VersionBudgetConflict";
    const before = old?.nodes.find(n => n.id === entry.nodeId);
    const after = next.nodes.find(n => n.id === entry.nodeId);
    if (!after || (old && !before)) return "VersionNodeConflict";
    if (!before) continue;
    if (installedTerms(before) !== installedTerms(after)) return "VersionNodeConflict";
  }
  return talentLedgerIssues(next, record, { proposed: true }).length ? "VersionNodeConflict" : null;
}

export async function talentVersionState(document, record) {
  const scope = talentScope(document);
  const resolved = await getTalentTree(record.uuid);
  const live = resolved && treeScope(resolved) === scope ? resolved : null;
  const saved = record.definition && treeScope(record.definition) === scope ? record.definition : null;
  const pinned = saved && hasProgress(record);
  const target = live && canonical(snapshot(live));
  const changed = Boolean(live && (!saved || canonical(saved) !== target));
  const needsBackup = Boolean(live && record.acquisitions.some(a => a.effect?.effectUuid && !a.effectBackup));
  const problem = changed ? migrationProblem(record, live.system) : null;
  let tree = pinned || !live ? saved : live;
  // Legacy actors may have only a ledger. Never turn a recovery view into a
  // real definition. The archived list lets a GM undo purchases in dependency order.
  const ambiguous = record.grants.quantity && record.grants.points;
  if (!saved && scope === "actor" && hasProgress(record) && (!live || (problem && !ambiguous))) {
    const mode = record.grants.quantity && !record.grants.points ? "quantity" : "points";
    tree = { uuid: record.uuid, name: record.name, recovery: true, system: { mode, tiers: [], nodes: [] } };
  }
  const version = saved ? record.definitionVersion ?? 1 : 0;
  return { tree, live, changed, needsBackup, problem, target, version: changed && !pinned && saved ? version + 1 : version };
}

export async function getEnrolledTalentTree(document, record) {
  if (record.definition && treeScope(record.definition) === talentScope(document) && hasProgress(record)) return record.definition;
  return (await talentVersionState(document, record)).tree;
}

export function syncTalentDefinition(subject, uuid, expected, target) {
  return mutate(subject, uuid, async (records, verify) => {
    if (!game.user.isGM) return "NoPermission";
    const record = records.find(r => r.uuid === uuid);
    const state = record && await talentVersionState(subject, record);
    if (!state?.live) return "TreeUnavailable";
    if (state.problem) return state.problem;
    if (target !== state.target) return "DraftChanged";
    let backedUp = false;
    for (const entry of record.acquisitions) {
      const id = entry.effect?.effectUuid;
      if (!id || entry.effectBackup) continue;
      const source = await fromUuid(id).catch(() => null);
      if (source?.type === "effect") {
        entry.effectBackup = snapshotTalentEffect(source, id);
        backedUp = true;
      }
    }
    if (!state.changed && !backedUp) return state.needsBackup ? "MissingUpgradeEffect" : "DraftChanged";
    const latest = await getTalentTree(uuid);
    if (!latest || target !== canonical(snapshot(latest))) return "DraftChanged";
    if (state.changed && record.definition) {
      for (const entry of record.acquisitions) {
        const node = state.live.system.nodes.find(n => n.id === entry.nodeId);
        entry.requires = talentPrerequisiteIds(node);
        if (node.exclusiveGroup?.trim()) entry.exclusiveGroup = node.exclusiveGroup.trim();
        else delete entry.exclusiveGroup;
      }
    }
    saveDefinition(record, state.live);
    const error = verify();
    if (error) return error;
    return storeTalentRecords(subject, records);
  }, expected);
}


function catalogPacks() {
  const mode = game.settings.get("gum", "talentTreeCatalogScope");
  if (mode === "world") return [];
  const visible = pack => pack?.documentName === "Item" && pack.visible;
  if (mode === "configured") {
    return contentSourceService.getSourceIds("talentTrees").map(id => game.packs.get(id)).filter(visible);
  }
  return game.packs.filter(visible);
}

// Source settings govern new links only. Existing enrollments keep their original UUID.
function canOfferTree(tree, scope) {
  if (!tree || treeScope(tree) !== scope || (!game.user.isGM && !tree.system.selfEnroll)) return false;
  return !tree.pack || catalogPacks().some(pack => pack.collection === tree.pack);
}

export async function previewCatalogTree(uuid, scope) {
  const tree = await getTalentTree(uuid);
  return canOfferTree(tree, scope) ? tree : null;
}

export async function listTalentTrees(scope = "actor") {
  const worldTrees = game.items.filter(item => item.type === treeType && item.testUserPermission(game.user, "OBSERVER"));
  const packs = catalogPacks();
  const packTrees = await Promise.all(packs.map(async pack => {
    const index = await pack.getIndex({ fields: ["type", "system.selfEnroll", "system.scope"] }).catch(() => null);
    return (index?.filter(entry => entry.type === treeType) ?? []).map(entry => ({
      uuid: entry.uuid || `Compendium.${pack.collection}.Item.${entry._id}`,
      name: entry.name, img: entry.img, origin: pack.title || pack.collection, fromPack: true,
      public: entry.system?.selfEnroll === true, scope: treeScope(entry)
    }));
  }));
  const world = worldTrees.map(item => ({ uuid: item.uuid, name: item.name, img: item.img, origin: item.folder?.name,
    public: item.system.selfEnroll, scope: treeScope(item) }));
  const collator = new Intl.Collator(game.i18n.lang, { numeric: true });
  return [world, ...packTrees].flatMap(rows => rows
    .filter(item => item.scope === scope && (game.user.isGM || item.public))
    .sort((a, b) => collator.compare(a.name, b.name)));
}

function treeLabel(owner, record) {
  const tree = record.definition?.name || record.name;
  return tree && game.i18n.format("GUM.Talents.ItemOrigin", { owner: owner.name, name: tree });
}

// Attachment IDs are local to their collection, even on the same document.
export function talentAttachmentLabels(item) {
  const labels = { modifiers: {}, stateEffectGroups: {}, onDamageEffects: {}, success: {}, failure: {} };
  for (const record of item?.getFlag?.("gum", "talentTrees") ?? []) {
    const label = treeLabel(item, record);
    if (!label) continue;
    for (const entry of record.acquisitions ?? []) {
      if (entry.modifierId) labels.modifiers[entry.modifierId] = label;
      const link = entry.effectLink;
      if (!link?.collection) continue;
      const key = link.collection.replace(/^activationEffects\./, "");
      if (Object.hasOwn(labels, key)) labels[key][link.id] = label;
    }
  }
  return labels;
}

export function activeEffectOriginLabel(origin, flags = {}) {
  if (flags.talentSource?.name) return game.i18n.format("GUM.Talents.ItemOrigin", flags.talentSource);
  if (origin?.documentName !== "Item") return null;
  const modifierId = flags.equipmentGrant?.sourceModifierId;
  if (modifierId) return talentAttachmentLabels(origin).modifiers[modifierId];
  const matches = [];
  for (const record of origin.getFlag?.("gum", "talentTrees") ?? []) {
    for (const entry of record.acquisitions ?? []) {
      const link = entry.effectLink;
      if (!link || entry.effect?.effectUuid !== flags.effectUuid) continue;
      if (flags.stateEffectGroupId ? link.collection !== "stateEffectGroups" || link.id !== flags.stateEffectGroupId
        : !link.collection?.startsWith("activationEffects.")) continue;
      matches.push(treeLabel(origin, record));
    }
  }
  if (matches.length === 1) return matches[0];
  const inherited = talentOriginLabels(origin.parent)[origin.id];
  return inherited ? origin.name + " · " + inherited : null;
}

// Use the actor's ledger so old acquisitions and manually linked items work too.
export function talentOriginLabels(actor) {
  const labels = {};
  if (actor?.documentName !== "Actor") return labels;
  for (const record of actor.getFlag("gum", "talentTrees") ?? []) {
    const live = /^Item\.[^.]+$/.test(record.uuid) && game.items?.get?.(record.uuid.slice(5));
    const name = record.definition?.name || live?.name || record.name;
    if (!name) continue;
    for (const entry of record.acquisitions ?? []) {
      if (!entry.itemId) continue;
      const linked = entry.waived || entry.created === false;
      labels[entry.itemId] = game.i18n.format(linked ? "GUM.Talents.LinkedOrigin" : "GUM.Talents.Origin", { name });
    }
  }
  for (const item of actor.items?.values?.() ?? []) {
    const origin = equipmentAbilityOrigin(item);
    if (!origin) continue;
    const equipment = actor.items.get(origin.equipmentId);
    const records = equipment?.getFlag?.("gum", "talentTrees") ?? [];
    const record = records.find(r => r.acquisitions?.some(a => a.ability?.id === origin.grantId));
    if (record) labels[item.id] = treeLabel(equipment, record);
  }
  return labels;
}

export function talentReview(tree, record) {
  // Keep the confirmation snapshot local. Compendium copies may not have a modified time.
  return JSON.stringify([tree.uuid, tree.name, tree.system, tree.recovery, record.grants, record.acquisitions, record.revision]);
}

function mutate(actor, uuid, operation, expected) {
  const previous = mutations.get(actor.uuid) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    if (!actor.isOwner) return "NoPermission";
    return coordinateTalents(actor, async (check, revision) => {
      if (!actor.isOwner) return "NoPermission";
      const records = talentEnrollments(actor);
      const record = records.find(entry => entry.uuid === uuid);
      let reviewed;
      if (expected != null) {
        reviewed = record && await getEnrolledTalentTree(actor, record);
        if (!reviewed || expected !== talentReview(reviewed, record)) return "DraftChanged";
      }
      const verify = () => {
        const error = check();
        if (error) return error;
        if (!actor.isOwner) return "NoPermission";
        if (reviewed) {
          const stored = talentEnrollments(actor).find(entry => entry.uuid === uuid);
          if (!stored || expected !== talentReview(reviewed, stored)) return "DraftChanged";
        }
        return null;
      };
      if (record && revision) record.revision = revision;
      return operation(records, verify, revision);
    });
  });
  mutations.set(actor.uuid, next);
  return next.finally(() => { if (mutations.get(actor.uuid) === next) mutations.delete(actor.uuid); });
}

export function enrollInTalentTree(actor, uuid) {
  return mutate(actor, uuid, async (records, verify, revision) => {
    const tree = await getTalentTree(uuid);
    const scope = talentScope(actor);
    if (!canOfferTree(tree, scope)) return "TreeUnavailable";
    if (scope !== "actor" && !canBuyItemTalents(actor) && !canConfigureTalentEquipment(actor)) {
      return scope === "equipment" ? "SingleEquipment" : "LibraryTraitTree";
    }
    if (records.some(entry => entry.uuid === uuid)) return;
    if (game.user.isGM && scope === "actor") {
      const observer = CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER;
      const ownership = {};
      const subject = tree.pack ? game.packs.get(tree.pack) : tree;
      for (const user of game.users ?? []) {
        if (user.isGM || !actor.testUserPermission(user, "OWNER") || subject?.testUserPermission(user, "OBSERVER")) continue;
        if (tree.pack) return "PrivatePack";
        ownership[`ownership.${user.id}`] = observer;
      }
      if (Object.keys(ownership).length) {
        await tree.update(ownership);
        if (Object.keys(ownership).some(path => !(tree.ownership?.[path.slice(10)] >= observer))) return "TalentWriteFailed";
      }
    }
    const record = { uuid, name: tree.name, ...(revision ? { revision } : {}), grants: { points: 0, quantity: 0 }, acquisitions: [] };
    saveDefinition(record, tree);
    records.push(record);
    const error = verify();
    if (error) return error;
    return storeTalentRecords(actor, records);
  });
}

export function detachLibraryItemTree(item, uuid) {
  return mutate(item, uuid, async (records, verify) => {
    if (talentScope(item) === "actor" || !canConfigureTalentEquipment(item)) return "NoPermission";
    const record = records.find(entry => entry.uuid === uuid);
    if (!record) return "TreeUnavailable";
    if (record.acquisitions.length || Object.values(record.grants).some(Boolean)) return "UpgradeTreeHasProgress";
    const error = verify();
    if (error) return error;
    return storeTalentRecords(item, records.filter(entry => entry.uuid !== uuid));
  });
}

export const detachLibraryEquipmentTree = detachLibraryItemTree;

export function adjustTalentBudget(actor, uuid, amount, budget, expected) {
  return mutate(actor, uuid, async (records, verify) => {
    if (!game.user.isGM) return "NoPermission";
    if (usesLinkedTalentEffects(talentScope(actor)) && !canBuyItemTalents(actor)) return "LibraryTraitTree";
    if (talentScope(actor) === "equipment" && actor.parent?.documentName !== "Actor") return "LibraryUpgradeTree";
    if (!Number.isSafeInteger(amount) || amount === 0) return "InvalidGrant";
    const record = records.find(entry => entry.uuid === uuid);
    const tree = record && await getEnrolledTalentTree(actor, record);
    if (!tree) return "TreeUnavailable";
    if (tree.recovery && amount > 0) return "TreeUnavailable";
    const mode = budget ?? tree.system.mode;
    if (!talentBudgetModes(tree.system.mode).includes(mode)) return "InvalidGrant";
    freezePayments(record, tree.system.mode);
    const total = (record.grants[mode] || 0) + amount;
    if (!Number.isSafeInteger(total)) return "InvalidGrant";
    if (amount < 0 && total < talentBudgetSpent(mode, record, tree.system)) return "InsufficientBudgetToRemove";
    record.grants[mode] = total;
    saveDefinition(record, tree);
    const error = verify();
    if (error) return error;
    return storeTalentRecords(actor, records);
  }, expected);
}

export function findEquivalentTalentItem(actor, node) {
  const scope = talentScope(actor);
  if (usesLinkedTalentEffects(scope)) {
    const prepared = prepareTalentReward(node, scope);
    return prepared && equivalentTraitTalent(actor.system, prepared);
  }
  if (scope === "equipment") {
    if (node.reward.type === "effect") return findEquipmentUpgradeEffect(actor, prepareEquipmentUpgradeEffect(node));
    if (EQUIPMENT_ABILITY_TYPES.includes(node.reward.type)) return installedEquipmentAbility(talentEnrollments(actor), node);
    return Object.values(actor.system.eqp_modifiers || {}).find(modifier => equivalentEquipmentModifier(modifier, node));
  }
  return actor.items.find(item => !equipmentAbilityOrigin(item) && item.type === node.reward.type && (
    (node.sourceUuid && [item.flags?.gum?.hybridImport?.sourceUuid, item.flags?.core?.sourceId, item._stats?.compendiumSource].includes(node.sourceUuid))
    || item.name.trim().toLocaleLowerCase() === node.reward.name.trim().toLocaleLowerCase()
  ));
}

function installedEquipmentAbility(records, node) {
  return records.some(record => record.acquisitions.some(({ ability }) => ability?.reward.type === node.reward.type
    && (ability.sourceUuid && node.sourceUuid ? ability.sourceUuid === node.sourceUuid : ability.reward.name === node.reward.name)));
}

function equivalentEquipmentModifier(modifier, node) {
  if (modifier.source_uuid && node.sourceUuid) return modifier.source_uuid === node.sourceUuid;
  return modifier.name?.trim().toLocaleLowerCase() === node.reward.name.trim().toLocaleLowerCase();
}

// A stored modifier belongs to its replacement chain until that chain is undone.
// A later rank of that same chain may reuse its source, an unrelated purchase may not.
function modifierReservations(records, record, pending, nodes) {
  const parent = new Map(record.acquisitions.map(entry => [entry.nodeId, entry.replaces]));
  const reserved = [];
  for (const other of records) {
    for (const entry of other.acquisitions) {
      if (entry.previousModifier) reserved.push({
        owner: other.uuid === record.uuid ? entry.nodeId : null, modifier: entry.previousModifier
      });
    }
  }
  for (const [id, change] of pending) {
    if (!change.replaces) continue;
    parent.set(id, change.replaces);
    const prior = nodes.get(change.replaces);
    const priorId = record.acquisitions.find(entry => entry.nodeId === change.replaces)?.modifierId;
    if (prior) reserved.push({ owner: id, priorId, modifier: { source_uuid: prior.sourceUuid, name: prior.reward.name } });
  }
  function descendsFrom(id, ancestor) {
    const seen = new Set();
    while (id && !seen.has(id)) {
      if (id === ancestor) return true;
      seen.add(id);
      id = parent.get(id);
    }
    return false;
  }
  return (node, modifiers) => reserved.some(({ owner, priorId, modifier }) =>
    !(owner && (descendsFrom(owner, node.id) || descendsFrom(node.replaces, owner))) &&
    equivalentEquipmentModifier(modifiers[priorId] ?? modifier, node));
}

export function chargeRequirement(uses, cost) {
  if (uses.mode !== "charges") return "EquipmentNeedsCharges";
  if (uses.max < cost) return "EquipmentChargeCapacity";
}

export function equipmentUses(item, modifiers = item.system.eqp_modifiers ?? {}) {
  return resolveEquipment(item._source?.system ?? item.system, modifiers).uses;
}

export function evaluateSubjectTalents(subject, tree, record, ids) {
  const plan = evaluateTalentDraft(tree, record, ids);
  const missing = missingReward(subject, record);
  if (missing) {
    plan.missingItem = missing.name ?? missing.nodeId;
    for (const status of plan.status.values()) {
      if (status.state === "available") Object.assign(status, { state: "blocked", reason: "MissingTalentItem" });
    }
    plan.valid = false;
    plan.problem = "MissingTalentItem";
    return plan;
  }
  if (tree.scope !== "equipment") return plan;
  const records = talentEnrollments(subject);
  const nodes = new Map(tree.nodes.map(n => [n.id, n]));
  const original = subject.system.eqp_modifiers ?? {};
  const reserved = modifierReservations(records, record, plan.pending, nodes);
  const projected = new Map(Object.entries(original));
  const idsByNode = new Map(record.acquisitions.map(a => [a.nodeId, a.modifierId]));
  for (const [id, change] of plan.pending) {
    if (change.reward.type !== "eqp_modifier") continue;
    if (change.replaces) projected.delete(idsByNode.get(change.replaces));
    const key = "draft-" + id;
    idsByNode.set(id, key);
    projected.set(key, buildEquipmentModifierAttachment(change.reward, key, nodes.get(id).sourceUuid));
  }
  if (plan.pending.size && losesChargeCapacity(subject, records, [...projected.values()])) {
    plan.valid = false;
    plan.problem = "ChargeCapacityInUse";
  }
  let uses;
  for (const node of tree.nodes) {
    const status = plan.status.get(node.id);
    if (!["available", "selected"].includes(status.state)) continue;
    let reason;
    if (node.reward.type === "eqp_modifier" && reserved(node, original)) {
      reason = "ReservedTalentModifier";
    }
    const energy = (plan.pending.get(node.id) ?? status.prepared)?.ability?.energy;
    if (energy?.source === "charges") {
      uses ??= equipmentUses(subject, [...projected.values()]);
      reason = chargeRequirement(uses, energy.cost);
    }
    if (!reason) continue;
    if (plan.pending.has(node.id)) {
      plan.valid = false;
      plan.problem ??= reason;
    }
    Object.assign(status, { state: "blocked", reason });
  }
  return plan;
}

function losesChargeCapacity(item, records, projected) {
  const costs = records.flatMap(record => record.acquisitions)
    .filter(entry => entry.ability?.energy?.source === "charges")
    .map(entry => entry.ability.energy.cost);
  if (!costs.length) return false;
  const before = equipmentUses(item, item.system.eqp_modifiers ?? {});
  const after = equipmentUses(item, projected);
  return costs.some(cost => !chargeRequirement(before, cost) && chargeRequirement(after, cost));
}

function freezePayments(record, mode) {
  for (const entry of record.acquisitions) entry.payment ??= talentAcquisitionPayment(entry, record, mode);
}

function saveDefinition(record, tree) {
  freezePayments(record, tree.system.mode);
  if (tree.recovery) return;
  const next = snapshot(tree);
  const version = record.definitionVersion ?? (record.definition ? 1 : 0);
  const changed = !record.definition || canonical(record.definition) !== canonical(next);
  record.definitionVersion = changed ? version + 1 : version;
  for (const entry of record.acquisitions) entry.definitionVersion ??= version || record.definitionVersion;
  record.definition = next;
  record.name = next.name;
}

const effectCollections = new Set(["onDamageEffects", "stateEffectGroups", ...TALENT_ACTIVATION_OUTCOMES.map(key => "activationEffects." + key)]);
export const linkedTalentEffect = (item, link) => link && effectCollections.has(link.collection)
  && link.collection.split(".").reduce((data, key) => data?.[key], item.system)?.[link.id];

// Shared by administration, individual revocation and equipment rank changes.
// Older modifiers have no grant marker. Prefer their source UUID over the display name.
export function checkTalentAttachment(subject, records, record, entry, modifier, existing) {
  const { collection, id } = modifier ? { id: entry.modifierId } : entry.effectLink;
  if (typeof id !== "string" || !/^[\w-]+$/.test(id) || ["__proto__", "prototype", "constructor"].includes(id)) return "InvalidLedger";
  const scope = talentScope(subject);
  if (!modifier && collection !== "stateEffectGroups"
    && !(scope === "equipment" && collection === "onDamageEffects")
    && !(usesTalentActivationEffects(scope) && TALENT_ACTIVATION_OUTCOMES.some(key => collection === "activationEffects." + key))) return "InvalidLedger";
  if (records.some(r => r.acquisitions.some(a => a !== entry && (modifier ? a.modifierId === id
    : a.effectLink?.collection === collection && a.effectLink.id === id)))) return "InvalidLedger";
  if (!existing) return;
  if (modifier) {
    const origin = existing.talentGrant;
    const source = existing.source_uuid ?? existing.source_id;
    const node = record.definition?.system.nodes.find(n => n.id === entry.nodeId);
    const matches = origin ? origin.treeUuid === record.uuid && origin.nodeId === entry.nodeId
      : source && node?.sourceUuid ? source === node.sourceUuid : entry.name && existing.name === entry.name;
    if (!matches) return "TalentOriginMismatch";
    return;
  }
  const group = collection === "stateEffectGroups";
  const link = group ? existing.effects?.[id] : existing;
  if (!existing.equipmentUpgrade && !existing.traitTalent && !existing.upgradeAttack) return "BrokenAttachment";
  if (!link || !entry.effect?.effectUuid || (link.effectUuid ?? link.uuid) !== entry.effect.effectUuid) return "BrokenAttachment";
  if (group && Object.keys(existing.effects).length !== 1) return "BrokenAttachment";
}

async function purchaseEquipmentUpgrades(item, tree, records, record, pending, nodes, verify) {
  if (!isSingleTalentEquipment(item)) return item.parent ? "SingleEquipment" : "LibraryUpgradeTree";
  saveDefinition(record, tree);
  const originalModifiers = item.system.eqp_modifiers || {};
  const modifiers = new Map(Object.entries(originalModifiers));
  const acquisitions = new Map(record.acquisitions.map(entry => [entry.nodeId, entry]));
  const effectLists = { stateEffectGroups: { ...item.system.stateEffectGroups }, onDamageEffects: { ...item.system.onDamageEffects } };
  const changes = {};
  for (const [nodeId, { reward, points, itemPoints, effect, ability, payment, replaces, exclusiveGroup }] of pending) {
    const node = nodes.get(nodeId);
    const id = foundry.utils.randomID();
    const acquisition = { nodeId, name: reward.name, points, payment, requires: talentPrerequisiteIds(node) };
    if (exclusiveGroup) acquisition.exclusiveGroup = exclusiveGroup;
    if (replaces && reward.type !== "eqp_modifier") return "InvalidTalentReplacement";
    if (ability) {
      if (installedEquipmentAbility(records, node)) return "EquivalentEquipmentAbility";
      acquisition.ability = { ...ability, id, sourceUuid: node.sourceUuid, reward };
      acquisition.level = talentRewardLevel(reward) ?? null;
      acquisition.itemPoints = itemPoints;
    } else if (effect) {
      if (findEquipmentUpgradeEffect({ system: effectLists }, effect)) return "EquivalentEquipmentEffect";
      const source = await fromUuid(effect.effectUuid).catch(() => null);
      if (source?.type !== "effect") return "MissingUpgradeEffect";
      if (effect.trigger !== EQUIPMENT_UPGRADE_DAMAGE_TRIGGER
        && !game.gum.getEffectActions(source.system).some(isPersistentStateEffectAction)) return "UpgradeEffectNeedsPersistentAction";
      const { collection, data } = buildEquipmentUpgradeEffectAttachment(effect, reward, id);
      effectLists[collection][id] = data;
      changes[`system.${collection}.${id}`] = data;
      acquisition.effectLink = { collection, id };
      acquisition.effect = effect;
      acquisition.effectBackup = snapshotTalentEffect(source, effect.effectUuid);
    } else {
      if (replaces) {
        const priorId = acquisitions.get(replaces)?.modifierId;
        const previousModifier = modifiers.get(priorId);
        if (!previousModifier) return "MissingTalentReplacement";
        const issue = checkTalentAttachment(item, records, record, acquisitions.get(replaces), true, previousModifier);
        if (issue) return issue;
        modifiers.delete(priorId);
        Object.assign(acquisition, { replaces, previousModifier: foundry.utils.deepClone(previousModifier) });
      }
      if ([...modifiers.values()].some(modifier => equivalentEquipmentModifier(modifier, node))) return "EquivalentEquipmentModifier";
      const modifier = buildEquipmentModifierAttachment(reward, id, node.sourceUuid);
      modifier.talentGrant = { treeUuid: record.uuid, nodeId };
      modifiers.set(id, modifier);
      Object.assign(acquisition, { modifierId: id, level: reward.system.level });
    }
    record.acquisitions.push(acquisition);
    acquisitions.set(nodeId, acquisition);
  }
  // Recheck the final attachments after any asynchronous effect lookups.
  for (const { ability } of pending.values()) {
    if (ability?.energy.source !== "charges") continue;
    const problem = chargeRequirement(equipmentUses(item, [...modifiers.values()]), ability.energy.cost);
    if (problem) return problem;
  }
  for (const id of Object.keys(originalModifiers)) {
    if (!modifiers.has(id)) changes[`system.eqp_modifiers.-=${id}`] = null;
  }
  for (const [id, modifier] of modifiers) {
    if (!Object.hasOwn(originalModifiers, id)) changes[`system.eqp_modifiers.${id}`] = modifier;
  }
  for (const entry of record.acquisitions) entry.definitionVersion ??= record.definitionVersion;
  return verify() || commitItemTalents(item, records, changes, record.uuid, pending.keys(), true);
}

export function talentPurchaseSignature(mode, pending, traitCost) {
  const signature = [mode, Array.from(pending)];
  if (traitCost) signature.push(traitCost);
  return JSON.stringify(signature);
}

async function purchaseLinkedTalents(item, tree, records, record, pending, nodes, signature, verify) {
  if (!canBuyItemTalents(item)) return "LibraryTraitTree";
  saveDefinition(record, tree);
  const backups = new Map();
  for (const { effect } of pending.values()) {
    if (!effect) continue;
    const source = await fromUuid(effect.effectUuid).catch(() => null);
    if (source?.type !== "effect") return "MissingUpgradeEffect";
    backups.set(effect.effectUuid, snapshotTalentEffect(source, effect.effectUuid));
    if (!TALENT_ACTIVATION_OUTCOMES.includes(effect.trigger)
      && !game.gum.getEffectActions(source.system).some(isPersistentStateEffectAction)) return "UpgradeEffectNeedsPersistentAction";
  }
  let cost;
  if (item.type !== "spell") {
    try { cost = traitTalentCostPreview(item, pending); } catch { return "InvalidTraitTalent"; }
  }
  if (talentPurchaseSignature(tree.system.mode, pending, cost) !== signature) return "DraftChanged";
  const modifiers = { ...item.system.modifiers };
  const stateEffectGroups = { ...item.system.stateEffectGroups };
  const activationEffects = Object.fromEntries(TALENT_ACTIVATION_OUTCOMES.map(outcome => [outcome, { ...item.system.activationEffects?.[outcome] }]));
  const changes = {};
  for (const [nodeId, prepared] of pending) {
    if (equivalentTraitTalent({ modifiers, stateEffectGroups, activationEffects, passiveEffects: item.system.passiveEffects }, prepared)) {
      return "EquivalentTraitTalent";
    }
    const { reward, modifier, effect, payment, exclusiveGroup } = prepared;
    const acquisition = { nodeId, name: reward.name, payment, requires: talentPrerequisiteIds(nodes.get(nodeId)) };
    if (exclusiveGroup) acquisition.exclusiveGroup = exclusiveGroup;
    const id = foundry.utils.randomID();
    if (modifier) {
      modifier.talentGrant = { treeUuid: record.uuid, nodeId };
      modifiers[id] = modifier;
      changes[`system.modifiers.${id}`] = modifier;
      Object.assign(acquisition, { modifierId: id, level: talentRewardLevel(reward) });
    }
    if (effect) {
      const { collection, data } = buildTraitTalentEffect(effect, id);
      const links = activationEffects[effect.trigger] ?? stateEffectGroups;
      links[id] = data;
      changes[`system.${collection}.${id}`] = data;
      Object.assign(acquisition, { effect, effectBackup: backups.get(effect.effectUuid), effectLink: { collection, id } });
    }
    record.acquisitions.push(acquisition);
  }
  for (const entry of record.acquisitions) entry.definitionVersion ??= record.definitionVersion;
  return verify() || commitItemTalents(item, records, changes, record.uuid, pending.keys(), true);
}

export function purchaseTalents(actor, uuid, ids, signature, expected) {
  return mutate(actor, uuid, async (records, verify) => {
    const record = records.find(entry => entry.uuid === uuid);
    const tree = record && await getEnrolledTalentTree(actor, record);
    if (!tree) return "TreeUnavailable";
    freezePayments(record, tree.system.mode);
    const { valid, pending, problem } = evaluateSubjectTalents(actor, tree.system, record, ids);
    if (problem) return problem;
    if (!valid || !pending.size) return "DraftChanged";
    const nodes = new Map(tree.system.nodes.map(node => [node.id, node]));
    if (usesLinkedTalentEffects(talentScope(actor))) return purchaseLinkedTalents(actor, tree, records, record, pending, nodes, signature, verify);
    if (talentPurchaseSignature(tree.system.mode, pending) !== signature) return "DraftChanged";
    if (talentScope(actor) === "equipment") return purchaseEquipmentUpgrades(actor, tree, records, record, pending, nodes, verify);
    saveDefinition(record, tree);
    const names = new Set();
    const documents = [];
    for (const [nodeId, { reward, points, payment, exclusiveGroup }] of pending) {
      const node = nodes.get(nodeId);
      const nameKey = `${reward.type}:${reward.name.trim().toLocaleLowerCase()}`;
      if (names.has(nameKey) || findEquivalentTalentItem(actor, node)) return "EquivalentItem";
      names.add(nameKey);
      const _id = foundry.utils.randomID();
      const flags = { gum: { talentGrant: { treeUuid: uuid, nodeId } } };
      const inherited = node.inheritTrees === false ? [] : initialTalentTrees(reward.type, node.inheritedTrees);
      if (inherited.length) flags.gum.talentTrees = inherited;
      documents.push({ ...reward, _id, flags });
      record.acquisitions.push({ nodeId, definitionVersion: record.definitionVersion, itemId: _id, name: reward.name, points, payment, level: talentRewardLevel(reward) ?? null,
        requires: talentPrerequisiteIds(node), created: true, ...(exclusiveGroup ? { exclusiveGroup } : {}) });
    }
    try {
      const blocked = verify();
      if (blocked) return blocked;
      const created = await actor.createEmbeddedDocuments("Item", documents, { keepId: true });
      if (created.length !== documents.length || documents.some(document => !actor.items.has(document._id))) {
        throw new Error("Incomplete talent reward creation");
      }
      const stale = verify();
      if (stale) {
        await actor.deleteEmbeddedDocuments("Item", documents.map(doc => doc._id));
        return stale;
      }
      await actor.setFlag("gum", "talentTrees", records);
      const stored = talentEnrollments(actor).find(entry => entry.uuid === uuid);
      if (documents.some(doc => !stored?.acquisitions.some(entry => entry.itemId === doc._id))) {
        throw new Error("Talent purchases were not recorded");
      }
    } catch (error) {
      const createdIds = documents.map(document => document._id).filter(id => actor.items.has(id));
      if (createdIds.length) await actor.deleteEmbeddedDocuments("Item", createdIds);
      throw error;
    }
  }, expected);
}

export function linkTalentItem(actor, uuid, nodeId, itemId, expected) {
  return mutate(actor, uuid, async (records, verify) => {
    if (!game.user.isGM || talentScope(actor) !== "actor") return "NoPermission";
    const record = records.find(entry => entry.uuid === uuid);
    const tree = record && await getEnrolledTalentTree(actor, record);
    const node = tree?.system.nodes.find(entry => entry.id === nodeId);
    const item = actor.items.get(itemId);
    if (!record || !node || equipmentAbilityOrigin(item) || !TALENT_REWARD_TYPES.includes(node.reward?.type) || item?.type !== node.reward.type) return "InvalidTalent";
    if (record.acquisitions.some(entry => entry.nodeId === nodeId)
      || records.some(entry => entry.acquisitions.some(acquisition => acquisition.itemId === itemId))) return "AlreadyLinked";
    if (missingReward(actor, record)) return "MissingTalentItem";
    freezePayments(record, tree.system.mode);
    const status = evaluateTalentDraft(tree.system, record, []).status.get(nodeId);
    if (status.reason === "ExclusiveTalent") return "ExclusiveTalentLink";
    if (status.reason === "NegativeCost" || hasNegativeTalentCost({ reward: item.toObject() })) return "NegativeCost";
    if (status.reason === "NeedsTalent" || status.reason === "NeedsInvestment") return status.reason === "NeedsTalent" ? "InvalidPrerequisite" : "InvalidThreshold";
    saveDefinition(record, tree);
    record.acquisitions.push({ nodeId, definitionVersion: record.definitionVersion, itemId, linkedName: item.name, name: node.reward.name, points: 0, payment: { budget: tree.system.mode, amount: 0 }, level: talentRewardLevel(item) ?? null,
      requires: talentPrerequisiteIds(node), waived: true, created: false,
      ...(status.exclusiveGroup ? { exclusiveGroup: status.exclusiveGroup } : {}) });
    const error = verify();
    if (error) return error;
    return storeTalentRecords(actor, records);
  }, expected);
}

// These updates only insert or remove whole attachments. Verify both the
// attachments and the receipt, since Foundry hooks can veto or trim a write.
async function commitItemTalents(item, records, changes, uuid, nodeIds, buying) {
  const ids = [...nodeIds];
  const before = talentEnrollments(item);
  const edits = Object.keys(changes).map(path => {
    const parts = path.split(".");
    const key = parts.pop();
    const remove = key.startsWith("-=");
    const id = remove ? key.slice(2) : key;
    const read = () => parts.reduce((obj, field) => obj?.[field], item)?.[id];
    const original = read();
    const inverse = [...parts, remove ? id : "-=" + id].join(".");
    return { read, remove, inverse, saved: remove ? foundry.utils.deepClone(original) : null };
  });
  await item.update({ ...changes, "flags.gum.talentTrees": records });
  const stored = talentEnrollments(item).find(record => record.uuid === uuid);
  const written = ids.filter(id => stored?.acquisitions.some(a => a.nodeId === id) === buying);
  const applied = edits.filter(edit => (edit.read() == null) === edit.remove);
  if (written.length === ids.length && applied.length === edits.length) return;
  const rollback = Object.fromEntries(applied.map(edit => [edit.inverse, edit.saved]));
  if (written.length) rollback["flags.gum.talentTrees"] = before;
  if (Object.keys(rollback).length) await item.update(rollback);
  return buying ? "TalentPurchaseFailed" : "TalentRemovalFailed";
}

function stillAcquired(subject, uuid, nodeId) {
  return talentEnrollments(subject).some(record => record.uuid === uuid && record.acquisitions.some(entry => entry.nodeId === nodeId));
}

export function revokeTalent(actor, uuid, nodeId, expected) {
  return mutate(actor, uuid, async (records, verify) => {
    if (!game.user.isGM) return "NoPermission";
    const record = records.find(entry => entry.uuid === uuid);
    const tree = record && await getEnrolledTalentTree(actor, record);
    const acquisition = record?.acquisitions.find(entry => entry.nodeId === nodeId);
    if (!tree || !acquisition) return "TreeUnavailable";
    freezePayments(record, tree.system.mode);
    if (!canRevokeTalent(tree.system, record, nodeId)) return "DependentTalent";
    const scope = talentScope(actor);
    if (scope !== "actor") {
      if (actor.parent?.documentName !== "Actor") return "LibraryUpgradeTree";
      if (usesLinkedTalentEffects(scope) && !canBuyItemTalents(actor)) return "LibraryTraitTree";
      const changes = {};
      const modifiers = scope === "equipment" ? "eqp_modifiers" : "modifiers";
      if (acquisition.modifierId) {
        const issue = checkTalentAttachment(actor, records, record, acquisition, true, actor.system[modifiers]?.[acquisition.modifierId]);
        if (issue) return issue;
      }
      if (acquisition.modifierId && actor.system[modifiers]?.[acquisition.modifierId]) changes[`system.${modifiers}.-=${acquisition.modifierId}`] = null;
      if (scope === "equipment" && acquisition.replaces) {
        const prior = record.acquisitions.find(entry => entry.nodeId === acquisition.replaces);
        const priorId = prior?.modifierId;
        const previous = acquisition.previousModifier;
        if (!priorId || !previous) return "MissingTalentReplacement";
        const issue = checkTalentAttachment(actor, records, record, prior, true, previous);
        if (issue) return issue;
        const duplicate = Object.entries(actor.system.eqp_modifiers || {}).some(([id, modifier]) => id !== acquisition.modifierId
          && (id === priorId || equivalentEquipmentModifier(modifier, { sourceUuid: previous.source_uuid, reward: { name: previous.name } })));
        if (duplicate) return "EquivalentEquipmentModifier";
        changes[`system.eqp_modifiers.${priorId}`] = previous;
      }
      if (scope === "equipment" && acquisition.modifierId) {
        const projected = { ...actor.system.eqp_modifiers };
        delete projected[acquisition.modifierId];
        for (const [path, value] of Object.entries(changes)) {
          if (value) projected[path.split(".").at(-1)] = value;
        }
        if (losesChargeCapacity(actor, records, projected)) return "ChargeCapacityInUse";
      }
      const effect = acquisition.effectLink;
      if (effect) {
        const existing = linkedTalentEffect(actor, effect);
        const issue = checkTalentAttachment(actor, records, record, acquisition, false, existing);
        if (issue) return issue;
        if (existing) changes[`system.${effect.collection}.-=${effect.id}`] = null;
      }
      record.acquisitions = record.acquisitions.filter(entry => entry.nodeId !== nodeId);
      saveDefinition(record, tree);
      return verify() || commitItemTalents(actor, records, changes, uuid, [nodeId], false);
    }
    saveDefinition(record, tree);
    const item = actor.items.get(acquisition.itemId);
    const origin = item?.flags?.gum?.talentGrant;
    const removeItem = acquisition.created && origin?.nodeId === nodeId && origin.treeUuid === uuid;
    if (removeItem && records.some(r => r.acquisitions.some(a => a !== acquisition && a.itemId === item.id))) return "TalentOriginMismatch";
    if (removeItem && (item.getFlag?.("gum", "talentTrees") ?? item.flags?.gum?.talentTrees ?? []).some(hasProgress)) return "NestedTreeProgress";
    const itemData = removeItem ? item.toObject() : null;
    if (item && acquisition.created && !removeItem) return "TalentOriginMismatch";
    const blocked = verify();
    if (blocked) return blocked;
    if (itemData) {
      await actor.deleteEmbeddedDocuments("Item", [item.id], { gumTalentRevocation: true });
      if (actor.items.has(item.id)) return "TalentRemovalFailed";
    }
    record.acquisitions = record.acquisitions.filter(entry => entry.nodeId !== nodeId);
    try {
      const stale = verify();
      if (stale) {
        if (itemData) await actor.createEmbeddedDocuments("Item", [itemData], { keepId: true });
        return stale;
      }
      await actor.setFlag("gum", "talentTrees", records);
      if (stillAcquired(actor, uuid, nodeId)) {
        if (itemData) await actor.createEmbeddedDocuments("Item", [itemData], { keepId: true });
        return "TalentRemovalFailed";
      }
    } catch (error) {
      if (itemData && !actor.items.has(itemData._id)) await actor.createEmbeddedDocuments("Item", [itemData], { keepId: true });
      throw error;
    }
  }, expected);
}

export { mutate as mutateTalentRecords, losesChargeCapacity, hasProgress, canonical };
