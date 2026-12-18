// Keep effect links live. Only recover from the owning item's acquisition ledger,
// never from serialized chat data or another item's acquired effect.
export function snapshotTalentEffect(source, uuid) {
  const { name, img, system } = source.toObject?.() ?? source;
  return foundry.utils.deepClone({ type: "effect", uuid, name, img, system });
}

export function savedTalentEffect(record, entry) {
  const uuid = entry.effect?.effectUuid;
  if (!uuid) return null;
  if (entry.effectBackup?.uuid === uuid && entry.effectBackup.system) return entry.effectBackup;
  const node = record.definition?.system?.nodes?.find(n => n.id === entry.nodeId);
  if (node?.sourceUuid === uuid && node.reward?.type === "effect" && node.reward.system?.actions) {
    return { ...node.reward, uuid };
  }
  return null;
}

export async function resolveTalentEffect(item, uuid, collection, linkId) {
  const live = await fromUuid(uuid).catch(() => null);
  if (live) return live;
  for (const record of item?.getFlag?.("gum", "talentTrees") ?? []) {
    const entry = record.acquisitions.find(a => a.effectLink?.collection === collection
      && a.effectLink.id === linkId && a.effect?.effectUuid === uuid);
    if (!entry) continue;
    const backup = savedTalentEffect(record, entry);
    if (!backup) return null;
    const data = foundry.utils.deepClone(backup);
    return { ...data, id: uuid.split(".").at(-1), toObject: () => foundry.utils.deepClone(data) };
  }
  return null;
}

// Preserve the source when an applied effect outlives its item or crosses actors.
export function talentEffectFlags(item, collection, id, uuid) {
  if (!item || !id) return {};
  const records = item.getFlag?.("gum", "talentTrees") ?? [];
  const record = records.find(r => r.acquisitions?.some(a => collection === "modifiers"
    ? a.modifierId === id
    : a.effectLink?.collection === collection && a.effectLink.id === id && a.effect?.effectUuid === uuid));
  const name = record?.definition?.name || record?.name;
  return name ? { talentSource: { owner: item.name, name } } : {};
}
