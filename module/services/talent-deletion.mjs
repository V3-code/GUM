import { confirmProgressDeletion } from "../apps/talent-admin-dialog.js";
import { talentBudgetSpent } from "../utils/talent-tree.mjs";

const installed = Symbol.for("gum.talentDeletionGuard");
const reviews = new Map();
const t = (key, data) => game.i18n.format("GUM.Talents." + key, data);

function recordsOf(item) {
  const records = item.getFlag?.("gum", "talentTrees") ?? item.flags?.gum?.talentTrees;
  return Array.isArray(records) ? records : [];
}

export function deletionProgress(items) {
  const rows = [];
  for (const item of items) {
    const trees = recordsOf(item);
    if (!trees.some(tree => tree.acquisitions?.length || Object.values(tree.grants ?? {}).some(Boolean))) continue;
    const row = { name: item.name, trees: trees.length, count: 0, points: 0, quantity: 0, leftPoints: 0, leftQuantity: 0 };
    for (const tree of trees) {
      row.count += tree.acquisitions?.length ?? 0;
      for (const budget of ["points", "quantity"]) {
        const spent = talentBudgetSpent(budget, tree, tree.definition?.system);
        row[budget] += spent;
        row[budget === "points" ? "leftPoints" : "leftQuantity"] += (tree.grants?.[budget] ?? 0) - spent;
      }
    }
    rows.push(row);
  }
  return rows;
}

const signature = item => JSON.stringify([item.name, recordsOf(item)]);
function unchanged(items, review) {
  return items.every(item => {
    const current = item.parent?.items?.get ? item.parent.items.get(item.id) : item;
    return current && review.get(item.uuid) === signature(current);
  });
}

function stale() {
  ui.notifications.warn(t("DeleteProgressChanged", {}));
  return false;
}

// The sheet combines the usual deletion question and the progress summary.
// A one-use local review avoids a second question in the operation hook.
export async function deleteSheetItems(actor, items, regularConfirmation) {
  const rows = deletionProgress(items);
  const review = new Map(items.map(item => [item.uuid, signature(item)]));
  const accepted = rows.length ? await confirmProgressDeletion(items, rows) : await Dialog.confirm({ ...regularConfirmation, defaultYes: false });
  if (!accepted) return;
  if (!unchanged(items, review)) return stale();
  const token = foundry.utils.randomID();
  reviews.set(token, review);
  try {
    const removed = await actor.deleteEmbeddedDocuments("Item", items.map(item => item.id), { gumTalentReviewId: token });
    if (removed?.length) ui.notifications.info(t("DeletedItems", { count: removed.length }));
  } finally { reviews.delete(token); }
}

// preDeleteItem is synchronous. The awaited batch operation runs after the
// individual Foundry hooks and also covers directory and programmatic deletes.
export function installTalentDeletionGuard(ItemClass = CONFIG.Item.documentClass) {
  if (ItemClass[installed]) return;
  const previous = ItemClass._preDeleteOperation;
  ItemClass._preDeleteOperation = async function(items, operation, user) {
    const allowed = await previous.call(this, items, operation, user);
    if (allowed === false) return false;
    const review = reviews.get(operation.gumTalentReviewId);
    if (review) {
      reviews.delete(operation.gumTalentReviewId);
      if (items.length !== review.size) return false;
      return unchanged(items, review) ? allowed : stale();
    }
    const rows = deletionProgress(items);
    if (!rows.length) return allowed;
    const before = new Map(items.map(item => [item.uuid, signature(item)]));
    if (!await confirmProgressDeletion(items, rows)) return false;
    return unchanged(items, before) ? allowed : stale();
  };
  Object.defineProperty(ItemClass, installed, { value: true });
}
