import { canRevokeTalent, evaluateTalentDraft, hasNegativeTalentCost, TALENT_REWARD_TYPES, talentBudgetSpent, talentPrerequisiteIds, talentRewardLevel } from "../utils/talent-tree.mjs";

const mutations = new Map();
const treeType = "talent_tree";

export function talentEnrollments(actor) {
  return foundry.utils.deepClone(actor.getFlag("gum", "talentTrees") || []);
}

export async function getTalentTree(uuid) {
  if (!uuid) return null;
  const item = await fromUuid(uuid).catch(() => null);
  if (item?.type !== treeType) return null;
  const source = item.pack ? game.packs.get(item.pack) : item;
  return game.user.isGM || source?.testUserPermission(game.user, "OBSERVER") ? item : null;
}

export async function listTalentTrees() {
  const worldTrees = game.items.filter(item => item.type === treeType && item.testUserPermission(game.user, "OBSERVER"));
  const packs = game.packs.filter(pack => pack.documentName === "Item" && pack.visible);
  const packTrees = await Promise.all(packs.map(async pack => {
    const index = await pack.getIndex({ fields: ["type", "system.selfEnroll"] }).catch(() => null);
    return (index?.filter(entry => entry.type === treeType) ?? []).map(entry => ({
      uuid: entry.uuid || `Compendium.${pack.collection}.Item.${entry._id}`,
      name: entry.name, img: entry.img, origin: pack.title, public: entry.system?.selfEnroll === true
    }));
  }));
  return worldTrees.map(item => ({ uuid: item.uuid, name: item.name, img: item.img, origin: item.folder?.name,
    public: item.system.selfEnroll })).concat(packTrees.flat())
    .filter(item => game.user.isGM || item.public)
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
    if (!tree || (!game.user.isGM && !tree.system.selfEnroll)) return "TreeUnavailable";
    if (records.some(entry => entry.uuid === uuid)) return;
    if (game.user.isGM) {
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
    records.push({ uuid, name: tree.name, grants: { points: 0, quantity: 0 }, acquisitions: [] });
    await actor.setFlag("gum", "talentTrees", records);
  });
}

export function adjustTalentBudget(actor, uuid, amount) {
  return mutate(actor, async records => {
    if (!game.user.isGM) return "NoPermission";
    if (!Number.isSafeInteger(amount) || amount === 0) return "InvalidGrant";
    const tree = await getTalentTree(uuid);
    const record = records.find(entry => entry.uuid === uuid);
    if (!tree || !record) return "TreeUnavailable";
    const mode = tree.system.mode;
    const total = (record.grants[mode] || 0) + amount;
    if (!Number.isSafeInteger(total)) return "InvalidGrant";
    if (amount < 0 && total < talentBudgetSpent(mode, record)) return "InsufficientBudgetToRemove";
    record.grants[mode] = total;
    await actor.setFlag("gum", "talentTrees", records);
  });
}

export function findEquivalentTalentItem(actor, node) {
  return actor.items.find(item => item.type === node.reward.type && (
    (node.sourceUuid && [item.flags?.gum?.hybridImport?.sourceUuid, item.flags?.core?.sourceId, item._stats?.compendiumSource].includes(node.sourceUuid))
    || item.name.trim().toLocaleLowerCase() === node.reward.name.trim().toLocaleLowerCase()
  ));
}

export function talentPurchaseSignature(mode, pending) {
  return JSON.stringify([mode, Array.from(pending)]);
}

export function purchaseTalents(actor, uuid, ids, signature) {
  return mutate(actor, async records => {
    const tree = await getTalentTree(uuid);
    const record = records.find(entry => entry.uuid === uuid);
    if (!tree || !record) return "TreeUnavailable";
    const { valid, pending } = evaluateTalentDraft(tree.system, record, ids);
    if (!valid || !pending.size || talentPurchaseSignature(tree.system.mode, pending) !== signature) return "DraftChanged";
    const nodes = new Map(tree.system.nodes.map(node => [node.id, node]));
    const names = new Set();
    const documents = [];
    for (const [nodeId, { reward, points }] of pending) {
      const node = nodes.get(nodeId);
      const nameKey = `${reward.type}:${reward.name.trim().toLocaleLowerCase()}`;
      if (names.has(nameKey) || findEquivalentTalentItem(actor, node)) return "EquivalentItem";
      names.add(nameKey);
      const _id = foundry.utils.randomID();
      const flags = { gum: { talentGrant: { treeUuid: uuid, nodeId } } };
      documents.push({ ...reward, _id, flags });
      record.acquisitions.push({ nodeId, itemId: _id, name: reward.name, points, level: talentRewardLevel(reward) ?? null,
        requires: talentPrerequisiteIds(node), created: true });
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
    if (!game.user.isGM) return "NoPermission";
    const tree = await getTalentTree(uuid);
    const record = records.find(entry => entry.uuid === uuid);
    const node = tree?.system.nodes.find(entry => entry.id === nodeId);
    const item = actor.items.get(itemId);
    if (!record || !node || !TALENT_REWARD_TYPES.includes(node.reward?.type) || item?.type !== node.reward.type) return "InvalidTalent";
    if (record.acquisitions.some(entry => entry.nodeId === nodeId)
      || records.some(entry => entry.acquisitions.some(acquisition => acquisition.itemId === itemId))) return "AlreadyLinked";
    const status = evaluateTalentDraft(tree.system, record, []).status.get(nodeId);
    if (status.reason === "NegativeCost" || hasNegativeTalentCost({ reward: item.toObject() })) return "NegativeCost";
    if (status.reason === "NeedsTalent" || status.reason === "NeedsInvestment") return status.reason === "NeedsTalent" ? "InvalidPrerequisite" : "InvalidThreshold";
    record.acquisitions.push({ nodeId, itemId, name: node.reward.name, points: 0, level: talentRewardLevel(item) ?? null,
      requires: talentPrerequisiteIds(node), waived: true, created: false });
    await actor.setFlag("gum", "talentTrees", records);
  });
}

export function revokeTalent(actor, uuid, nodeId) {
  return mutate(actor, async records => {
    if (!game.user.isGM) return "NoPermission";
    const tree = await getTalentTree(uuid);
    const record = records.find(entry => entry.uuid === uuid);
    const acquisition = record?.acquisitions.find(entry => entry.nodeId === nodeId);
    if (!tree || !acquisition) return "TreeUnavailable";
    if (!canRevokeTalent(tree.system, record, nodeId)) return "DependentTalent";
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
