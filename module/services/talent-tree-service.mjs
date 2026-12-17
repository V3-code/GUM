import { canRevokeTalent, itemTalentAcquisitionPayment, evaluateTalentDraft, hasNegativeTalentCost, prepareTalentReward, TALENT_REWARD_TYPES, talentBudgetModes, talentBudgetSpent, talentPrerequisiteIds, talentRewardLevel } from "../utils/talent-tree.mjs";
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

export async function getEnrolledTalentTree(document, record) {
  const tree = await getTalentTree(record.uuid);
  if (tree && treeScope(tree) === talentScope(document)) return tree;
  return talentScope(document) !== "actor" ? record.definition ?? null : null;
}

export async function listTalentTrees(scope = "actor") {
  const worldTrees = game.items.filter(item => item.type === treeType && item.testUserPermission(game.user, "OBSERVER"));
  const packs = game.packs.filter(pack => pack.documentName === "Item" && pack.visible);
  const packTrees = await Promise.all(packs.map(async pack => {
    const index = await pack.getIndex({ fields: ["type", "system.selfEnroll", "system.scope"] }).catch(() => null);
    return (index?.filter(entry => entry.type === treeType) ?? []).map(entry => ({
      uuid: entry.uuid || `Compendium.${pack.collection}.Item.${entry._id}`,
      name: entry.name, img: entry.img, origin: pack.title, public: entry.system?.selfEnroll === true, scope: treeScope(entry)
    }));
  }));
  return worldTrees.map(item => ({ uuid: item.uuid, name: item.name, img: item.img, origin: item.folder?.name,
    public: item.system.selfEnroll, scope: treeScope(item) })).concat(packTrees.flat())
    .filter(item => item.scope === scope && (game.user.isGM || item.public))
    .sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));
}

function mutate(actor, operation) {
  const previous = mutations.get(actor.uuid) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    if (!actor.isOwner) return "NoPermission";
    return operation(talentEnrollments(actor));
  });
  mutations.set(actor.uuid, next);
  return next.finally(() => { if (mutations.get(actor.uuid) === next) mutations.delete(actor.uuid); });
}

export function enrollInTalentTree(actor, uuid) {
  return mutate(actor, async records => {
    const tree = await getTalentTree(uuid);
    const scope = talentScope(actor);
    if (!tree || treeScope(tree) !== scope || (!game.user.isGM && !tree.system.selfEnroll)) return "TreeUnavailable";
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
      if (Object.keys(ownership).length) await tree.update(ownership);
    }
    const record = { uuid, name: tree.name, grants: { points: 0, quantity: 0 }, acquisitions: [] };
    if (scope !== "actor") saveItemDefinition(record, tree);
    records.push(record);
    await actor.setFlag("gum", "talentTrees", records);
  });
}

export function detachLibraryItemTree(item, uuid) {
  return mutate(item, async records => {
    if (talentScope(item) === "actor" || !canConfigureTalentEquipment(item)) return "NoPermission";
    const record = records.find(entry => entry.uuid === uuid);
    if (!record) return "TreeUnavailable";
    if (record.acquisitions.length || Object.values(record.grants).some(Boolean)) return "UpgradeTreeHasProgress";
    await item.setFlag("gum", "talentTrees", records.filter(entry => entry.uuid !== uuid));
  });
}

export const detachLibraryEquipmentTree = detachLibraryItemTree;

export function adjustTalentBudget(actor, uuid, amount, budget) {
  return mutate(actor, async records => {
    if (!game.user.isGM) return "NoPermission";
    if (usesLinkedTalentEffects(talentScope(actor)) && !canBuyItemTalents(actor)) return "LibraryTraitTree";
    if (talentScope(actor) === "equipment" && actor.parent?.documentName !== "Actor") return "LibraryUpgradeTree";
    if (!Number.isSafeInteger(amount) || amount === 0) return "InvalidGrant";
    const record = records.find(entry => entry.uuid === uuid);
    const tree = record && await getEnrolledTalentTree(actor, record);
    if (!tree) return "TreeUnavailable";
    const mode = budget ?? tree.system.mode;
    if (!talentBudgetModes(tree.system.mode).includes(mode)) return "InvalidGrant";
    const total = (record.grants[mode] || 0) + amount;
    if (!Number.isSafeInteger(total)) return "InvalidGrant";
    if (amount < 0 && total < talentBudgetSpent(mode, record, tree.system)) return "InsufficientBudgetToRemove";
    record.grants[mode] = total;
    if (talentScope(actor) !== "actor") saveItemDefinition(record, tree);
    await actor.setFlag("gum", "talentTrees", records);
  });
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

function saveItemDefinition(record, tree) {
  // Freeze the currency of older purchases before replacing the stored definition.
  for (const entry of record.acquisitions) entry.payment ??= itemTalentAcquisitionPayment(entry, record, tree.system.mode);
  const source = tree.toObject?.() ?? tree;
  record.definition = foundry.utils.deepClone({ uuid: tree.uuid, name: source.name, img: source.img, system: source.system });
}

async function purchaseEquipmentUpgrades(item, tree, records, record, pending, nodes) {
  if (!isSingleTalentEquipment(item)) return item.parent ? "SingleEquipment" : "LibraryUpgradeTree";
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
    } else {
      if (replaces) {
        const priorId = acquisitions.get(replaces)?.modifierId;
        const previousModifier = modifiers.get(priorId);
        if (!previousModifier) return "MissingTalentReplacement";
        modifiers.delete(priorId);
        Object.assign(acquisition, { replaces, previousModifier: foundry.utils.deepClone(previousModifier) });
      }
      if ([...modifiers.values()].some(modifier => equivalentEquipmentModifier(modifier, node))) return "EquivalentEquipmentModifier";
      const modifier = buildEquipmentModifierAttachment(reward, id, node.sourceUuid);
      modifiers.set(id, modifier);
      Object.assign(acquisition, { modifierId: id, level: reward.system.level });
    }
    record.acquisitions.push(acquisition);
    acquisitions.set(nodeId, acquisition);
  }
  for (const id of Object.keys(originalModifiers)) {
    if (!modifiers.has(id)) changes[`system.eqp_modifiers.-=${id}`] = null;
  }
  for (const [id, modifier] of modifiers) {
    if (!Object.hasOwn(originalModifiers, id)) changes[`system.eqp_modifiers.${id}`] = modifier;
  }
  saveItemDefinition(record, tree);
  await item.update({ ...changes, "flags.gum.talentTrees": records });
}

export function talentPurchaseSignature(mode, pending, traitCost) {
  const signature = [mode, Array.from(pending)];
  if (traitCost) signature.push(traitCost);
  return JSON.stringify(signature);
}

async function purchaseLinkedTalents(item, tree, records, record, pending, nodes, signature) {
  if (!canBuyItemTalents(item)) return "LibraryTraitTree";
  for (const { effect } of pending.values()) {
    if (!effect) continue;
    const source = await fromUuid(effect.effectUuid).catch(() => null);
    if (source?.type !== "effect") return "MissingUpgradeEffect";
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
      modifiers[id] = modifier;
      changes[`system.modifiers.${id}`] = modifier;
      Object.assign(acquisition, { modifierId: id, level: talentRewardLevel(reward) });
    }
    if (effect) {
      const { collection, data } = buildTraitTalentEffect(effect, id);
      const links = activationEffects[effect.trigger] ?? stateEffectGroups;
      links[id] = data;
      changes[`system.${collection}.${id}`] = data;
      Object.assign(acquisition, { effect, effectLink: { collection, id } });
    }
    record.acquisitions.push(acquisition);
  }
  saveItemDefinition(record, tree);
  await item.update({ ...changes, "flags.gum.talentTrees": records });
}

export function purchaseTalents(actor, uuid, ids, signature) {
  return mutate(actor, async records => {
    const record = records.find(entry => entry.uuid === uuid);
    const tree = record && await getEnrolledTalentTree(actor, record);
    if (!tree) return "TreeUnavailable";
    const { valid, pending } = evaluateTalentDraft(tree.system, record, ids);
    if (!valid || !pending.size) return "DraftChanged";
    const nodes = new Map(tree.system.nodes.map(node => [node.id, node]));
    if (usesLinkedTalentEffects(talentScope(actor))) return purchaseLinkedTalents(actor, tree, records, record, pending, nodes, signature);
    if (talentPurchaseSignature(tree.system.mode, pending) !== signature) return "DraftChanged";
    if (talentScope(actor) === "equipment") return purchaseEquipmentUpgrades(actor, tree, records, record, pending, nodes);
    const names = new Set();
    const documents = [];
    for (const [nodeId, { reward, points, exclusiveGroup }] of pending) {
      const node = nodes.get(nodeId);
      const nameKey = `${reward.type}:${reward.name.trim().toLocaleLowerCase()}`;
      if (names.has(nameKey) || findEquivalentTalentItem(actor, node)) return "EquivalentItem";
      names.add(nameKey);
      const _id = foundry.utils.randomID();
      const flags = { gum: { talentGrant: { treeUuid: uuid, nodeId } } };
      documents.push({ ...reward, _id, flags });
      record.acquisitions.push({ nodeId, itemId: _id, name: reward.name, points, level: talentRewardLevel(reward) ?? null,
        requires: talentPrerequisiteIds(node), created: true, ...(exclusiveGroup ? { exclusiveGroup } : {}) });
    }
    try {
      const created = await actor.createEmbeddedDocuments("Item", documents, { keepId: true });
      if (created.length !== documents.length || documents.some(document => !actor.items.has(document._id))) {
        throw new Error("Incomplete talent reward creation");
      }
      await actor.setFlag("gum", "talentTrees", records);
    } catch (error) {
      const createdIds = documents.map(document => document._id).filter(id => actor.items.has(id));
      if (createdIds.length) await actor.deleteEmbeddedDocuments("Item", createdIds);
      throw error;
    }
  });
}

export function linkTalentItem(actor, uuid, nodeId, itemId) {
  return mutate(actor, async records => {
    if (!game.user.isGM || talentScope(actor) !== "actor") return "NoPermission";
    const record = records.find(entry => entry.uuid === uuid);
    const tree = record && await getEnrolledTalentTree(actor, record);
    const node = tree?.system.nodes.find(entry => entry.id === nodeId);
    const item = actor.items.get(itemId);
    if (!record || !node || equipmentAbilityOrigin(item) || !TALENT_REWARD_TYPES.includes(node.reward?.type) || item?.type !== node.reward.type) return "InvalidTalent";
    if (record.acquisitions.some(entry => entry.nodeId === nodeId)
      || records.some(entry => entry.acquisitions.some(acquisition => acquisition.itemId === itemId))) return "AlreadyLinked";
    const status = evaluateTalentDraft(tree.system, record, []).status.get(nodeId);
    if (status.reason === "ExclusiveTalent") return "ExclusiveTalentLink";
    if (status.reason === "NegativeCost" || hasNegativeTalentCost({ reward: item.toObject() })) return "NegativeCost";
    if (status.reason === "NeedsTalent" || status.reason === "NeedsInvestment") return status.reason === "NeedsTalent" ? "InvalidPrerequisite" : "InvalidThreshold";
    record.acquisitions.push({ nodeId, itemId, name: node.reward.name, points: 0, level: talentRewardLevel(item) ?? null,
      requires: talentPrerequisiteIds(node), waived: true, created: false,
      ...(status.exclusiveGroup ? { exclusiveGroup: status.exclusiveGroup } : {}) });
    await actor.setFlag("gum", "talentTrees", records);
  });
}

export function revokeTalent(actor, uuid, nodeId) {
  return mutate(actor, async records => {
    if (!game.user.isGM) return "NoPermission";
    const record = records.find(entry => entry.uuid === uuid);
    const tree = record && await getEnrolledTalentTree(actor, record);
    const acquisition = record?.acquisitions.find(entry => entry.nodeId === nodeId);
    if (!tree || !acquisition) return "TreeUnavailable";
    if (!canRevokeTalent(tree.system, record, nodeId)) return "DependentTalent";
    const scope = talentScope(actor);
    if (scope !== "actor") {
      if (actor.parent?.documentName !== "Actor") return "LibraryUpgradeTree";
      if (usesLinkedTalentEffects(scope) && !canBuyItemTalents(actor)) return "LibraryTraitTree";
      const changes = {};
      const modifiers = scope === "equipment" ? "eqp_modifiers" : "modifiers";
      if (actor.system[modifiers]?.[acquisition.modifierId]) changes[`system.${modifiers}.-=${acquisition.modifierId}`] = null;
      if (scope === "equipment" && acquisition.replaces) {
        const priorId = record.acquisitions.find(entry => entry.nodeId === acquisition.replaces)?.modifierId;
        const previous = acquisition.previousModifier;
        if (!priorId || !previous) return "MissingTalentReplacement";
        const duplicate = Object.entries(actor.system.eqp_modifiers || {}).some(([id, modifier]) => id !== acquisition.modifierId
          && (id === priorId || equivalentEquipmentModifier(modifier, { sourceUuid: previous.source_uuid, reward: { name: previous.name } })));
        if (duplicate) return "EquivalentEquipmentModifier";
        changes[`system.eqp_modifiers.${priorId}`] = previous;
      }
      const effect = acquisition.effectLink;
      const collections = usesTalentActivationEffects(scope)
        ? ["stateEffectGroups", ...TALENT_ACTIVATION_OUTCOMES.map(outcome => `activationEffects.${outcome}`)]
        : scope === "equipment" ? ["stateEffectGroups", "onDamageEffects"] : ["stateEffectGroups"];
      if (effect && collections.includes(effect.collection)) {
        const links = effect.collection.split(".").reduce((data, key) => data?.[key], actor.system);
        if (links?.[effect.id]) changes[`system.${effect.collection}.-=${effect.id}`] = null;
      }
      record.acquisitions = record.acquisitions.filter(entry => entry.nodeId !== nodeId);
      saveItemDefinition(record, tree);
      await actor.update({ ...changes, "flags.gum.talentTrees": records });
      return;
    }
    const item = actor.items.get(acquisition.itemId);
    const origin = item?.flags?.gum?.talentGrant;
    const removeItem = acquisition.created && origin?.nodeId === nodeId && origin.treeUuid === uuid;
    const itemData = removeItem ? item.toObject() : null;
    if (itemData) await actor.deleteEmbeddedDocuments("Item", [item.id]);
    record.acquisitions = record.acquisitions.filter(entry => entry.nodeId !== nodeId);
    try {
      await actor.setFlag("gum", "talentTrees", records);
    } catch (error) {
      if (itemData && !actor.items.has(itemData._id)) await actor.createEmbeddedDocuments("Item", [itemData], { keepId: true });
      throw error;
    }
  });
}
