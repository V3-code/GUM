export const GUM_COMPENDIUM_LIBRARY_FORMAT = "gum-compendium-library";
export const GUM_COMPENDIUM_LIBRARY_VERSION = 1;

/** Build the portable JSON representation of a compendium, including empty folders. */
export function buildCompendiumLibraryExport(pack, documents) {
  return {
    format: GUM_COMPENDIUM_LIBRARY_FORMAT,
    version: GUM_COMPENDIUM_LIBRARY_VERSION,
    sourceCollection: pack.collection,
    documentType: pack?.metadata?.type || pack?.documentName || "Item",
    folders: Array.from(pack?.folders ?? [], folder => folder.toObject()),
    documents: Array.from(documents ?? [], document => document.toObject())
  };
}

/** Return a normalized portable export, or null when data uses another JSON format. */
export function parseCompendiumLibraryExport(data) {
  if (!data || data.format !== GUM_COMPENDIUM_LIBRARY_FORMAT) return null;
  if (data.version !== GUM_COMPENDIUM_LIBRARY_VERSION) {
    throw new Error(`Unsupported GUM compendium library version: ${data.version}.`);
  }
  if (!Array.isArray(data.documents) || !Array.isArray(data.folders)) {
    throw new Error("Invalid GUM compendium library: folders and documents must be arrays.");
  }
  const invalidDocumentIndex = data.documents.findIndex(document =>
    !document || typeof document !== "object" || Array.isArray(document)
  );
  if (invalidDocumentIndex >= 0) {
    throw new Error(`Invalid GUM compendium library: document at index ${invalidDocumentIndex} must be an object.`);
  }
  return {
    sourceCollection: data.sourceCollection,
    dependencies: data.dependencies ?? [],
    documentType: data.documentType || "Item",
    folders: data.folders,
    documents: data.documents
  };
}

export function getCompendiumFolderParentId(folder) {
  return folder?.folder?.id ?? folder?.folder ?? null;
}

/**
 * Summarize how a portable compendium import will affect an existing pack.
 * Documents are synchronized by Foundry ID; matching names deliberately do not
 * replace one another because compendiums may legitimately contain homonyms.
 */
export function previewCompendiumJsonSynchronization(existingDocuments, incomingDocuments) {
  const existing = Array.from(existingDocuments ?? []);
  const incoming = Array.from(incomingDocuments ?? []);
  const existingIds = new Set(existing.map(document => document?.id ?? document?._id).filter(Boolean));
  const existingNames = new Set(existing
    .map(document => String(document?.name || "").trim().toLocaleLowerCase())
    .filter(Boolean));

  let updates = 0;
  let creates = 0;
  let sameNameDifferentId = 0;

  for (const document of incoming) {
    const id = document?._id ?? document?.id;
    if (id && existingIds.has(id)) {
      updates += 1;
      continue;
    }
    creates += 1;
    const name = String(document?.name || "").trim().toLocaleLowerCase();
    if (name && existingNames.has(name)) sameNameDifferentId += 1;
  }

  return { updates, creates, sameNameDifferentId };
}

/** Sort parents before children, while safely handling malformed cyclic references. */
export function sortCompendiumFoldersParentFirst(folders) {
  const normalizedFolders = folders ?? [];
  const invalidFolderIndex = normalizedFolders.findIndex(folder => !folder?._id);
  if (invalidFolderIndex >= 0) {
    throw new Error(`Invalid GUM compendium library: folder at index ${invalidFolderIndex} is missing "_id".`);
  }

  const seenIds = new Set();
  const duplicateId = normalizedFolders.find(folder => {
    if (seenIds.has(folder._id)) return true;
    seenIds.add(folder._id);
    return false;
  })?._id;
  if (duplicateId) {
    throw new Error(`Invalid GUM compendium library: duplicate folder ID "${duplicateId}".`);
  }

  const pending = new Map(normalizedFolders.map(folder => [folder._id, folder]));
  const sorted = [];
  const completed = new Set();

  while (pending.size) {
    let progressed = false;
    for (const [id, folder] of pending) {
      const parentId = getCompendiumFolderParentId(folder);
      if (parentId && pending.has(parentId) && !completed.has(parentId)) continue;
      sorted.push(folder);
      completed.add(id);
      pending.delete(id);
      progressed = true;
    }
    if (progressed) continue;

    // A valid Foundry tree cannot be cyclic. Keep malformed entries importable at the root.
    for (const folder of pending.values()) sorted.push({ ...folder, folder: null });
    break;
  }

  return sorted;
}
