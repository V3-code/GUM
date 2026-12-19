import { stableBundleDocumentId } from "./item-bundle-json.mjs";

const packUuid = (collection, id) => `Compendium.${collection}.Item.${id}`;
const itemUuid = /^(?:Item\.[\w-]+|Compendium\.[\w.-]+\.Item\.[\w-]+)$/;
const effects = new Set(["effectUuid", "effect_uuid", "applied_effect"]);
const origins = new Set(["sourceUuid", "source_uuid", "source_id"]);

// Visit document links only. Node IDs, prerequisites, descriptions and script
// strings are local data even when their contents look like a document UUID.
function visit(value, field, callback) {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (child && typeof child === "object") {
      visit(child, key, callback);
      continue;
    }
    if (typeof child !== "string" || !itemUuid.test(child)) continue;
    let type;
    if (key === "treeUuid") type = "talent_tree";
    else if (key === "condition_uuid" && value.type === "granted_condition") type = "condition";
    else if (origins.has(key)) type = value.reward?.type;
    else if (effects.has(key)) type = "effect";
    else if (key === "uuid") {
      if (["definition", "tree"].includes(field) || value.acquisitions || value.definition) type = "talent_tree";
      else if (["linkedEffect", "effect", "effectBackup"].includes(field)) type = "effect";
    } else continue;
    callback(value, key, child, type);
  }
}

export function hasTalentData(document) {
  const grants = mod => Object.values(mod?.features_data ?? {}).some(f => f?.type === "granted_condition" && f.condition_uuid);
  return document.type === "talent_tree" || Boolean(document.flags?.gum?.talentTrees?.length)
    || grants(document.system) || Object.values(document.system?.eqp_modifiers ?? {}).some(grants);
}

function visitItem(document, callback) {
  visit(document.system, "system", callback);
  visit(document.flags?.gum?.talentTrees, "talentTrees", callback);
}

export function libraryLinks(documents, sourceCollection, dependencies = []) {
  const local = new Map();
  const external = new Map();
  const byId = new Map(documents.map(doc => [doc._id, doc]));
  if (sourceCollection) {
    for (const doc of documents) local.set(packUuid(sourceCollection, doc._id), doc);
  }
  for (const { uuid, id } of dependencies) {
    if (!itemUuid.test(uuid) || !byId.has(id) || local.has(uuid)) throw new Error("Invalid dependency: " + uuid);
    local.set(uuid, byId.get(id));
  }
  const internal = new Set();
  if (documents.some(hasTalentData)) {
    for (const doc of documents) visitItem(doc, (owner, key, uuid, type) => {
      const target = local.get(uuid);
      if (target) {
        if (type && target.type !== type) throw new Error("Invalid reference: " + uuid);
        internal.add(uuid);
      } else {
        const prior = external.get(uuid);
        if (type && prior?.type && prior.type !== type) throw new Error("Conflicting reference: " + uuid);
        external.set(uuid, { type: type || prior?.type, name: owner.reward?.name || owner.name || prior?.name });
      }
    });
  }
  return { internal, external, local };
}

export function relocateLibrary(documents, links, destination, overrides = new Map()) {
  const copies = structuredClone(documents);
  for (const doc of copies) visitItem(doc, (owner, key, uuid) => {
    const local = links.local.get(uuid);
    if (local) owner[key] = packUuid(destination, local._id);
    else if (overrides.has(uuid)) owner[key] = overrides.get(uuid);
  });
  return copies;
}

// Only export documents reachable from the trees. Each source is resolved
// once, including cycles and effects shared by multiple rewards.
export async function collectTalentDependencies(library, resolve) {
  const { local } = libraryLinks(library.documents, library.sourceCollection);
  const ids = new Set(library.documents.map(doc => doc._id));
  const pending = new Set();
  const collect = (owner, key, uuid) => pending.add(uuid);
  for (const doc of library.documents.filter(hasTalentData)) visitItem(doc, collect);
  const included = [], missing = [];
  for (const uuid of pending) {
    if (local.has(uuid)) {
      visitItem(local.get(uuid), collect);
      continue;
    }
    const source = await resolve(uuid);
    if (source?.documentName !== "Item" || source.isOwner === false) {
      missing.push(uuid);
      continue;
    }
    const data = source.toObject();
    data._id = stableBundleDocumentId("gum-tree-dependency", uuid);
    if (ids.has(data._id)) throw new Error("Duplicate dependency ID: " + data._id);
    ids.add(data._id);
    data.folder = null;
    delete data.ownership;
    delete data._stats;
    included.push({ uuid, data });
    visitItem(data, collect);
  }
  return { included, missing };
}
