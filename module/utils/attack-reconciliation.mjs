const normalize = value => String(value ?? "").trim().toLocaleLowerCase();
const localFields = ["ammunition_ids", "ammunition_loadout", "onDamageEffects", "generalConditions", "groups", "tags"];

/** Keep references only when an imported attack can be matched unambiguously. */
export function reconcileEquipmentAttackModes(existing, incoming) {
  if (existing?.type !== "equipment" || incoming?.type !== "equipment") return incoming;
  const result = structuredClone(incoming.toObject ? incoming.toObject() : incoming);
  const previousSystem = existing._source?.system || existing.system || {};
  const removed = [];
  const ambiguous = [];
  for (const field of ["melee_attacks", "ranged_attacks"]) {
    if (!Object.hasOwn(result.system || {}, field)) continue;
    const previous = Object.entries(previousSystem[field] || {});
    const imported = Object.entries(result.system[field] || {});
    const used = new Set();
    const reconciled = {};
    for (const [id, attack] of imported) {
      const sameSource = value => attack.gcs_weapon_id && value.gcs_weapon_id === attack.gcs_weapon_id;
      const sameDescription = value => normalize(value.mode) === normalize(attack.mode)
        && normalize(value.skill_name) === normalize(attack.skill_name);
      let candidates = previous.filter(([oldId, value]) => !used.has(oldId) && sameSource(value));
      let peers = imported.filter(([, value]) => sameSource(value));
      if (!candidates.length) {
        candidates = previous.filter(([oldId, value]) => !used.has(oldId)
          && (!attack.gcs_weapon_id || !value.gcs_weapon_id) && sameDescription(value));
        peers = imported.filter(([, value]) => sameDescription(value));
      }
      if (!candidates.length) {
        candidates = previous.filter(([oldId, value]) => !used.has(oldId)
          && (!attack.gcs_weapon_id || !value.gcs_weapon_id) && normalize(value.mode) === normalize(attack.mode));
        peers = imported.filter(([, value]) => normalize(value.mode) === normalize(attack.mode));
      }
      const match = candidates.length === 1 && peers.length === 1 ? candidates[0] : null;
      if (!match) {
        if (candidates.length) ambiguous.push({ id, mode: attack.mode });
        reconciled[id] = attack;
        continue;
      }
      const [oldId, oldAttack] = match;
      used.add(oldId);
      const preserved = {};
      for (const key of localFields) {
        if (Object.hasOwn(oldAttack, key)) preserved[key] = structuredClone(oldAttack[key]);
      }
      for (const type of ["parry", "block"]) {
        if (!oldAttack[`${type}_mode`]) continue;
        for (const key of [`${type}_mode`, type, `${type}_default`, `${type}_fixed`, `${type}_adjustment`]) {
          if (Object.hasOwn(oldAttack, key)) preserved[key] = oldAttack[key];
        }
      }
      reconciled[oldId] = { ...attack, ...preserved };
      if (Object.hasOwn(attack, "id")) reconciled[oldId].id = oldId;
    }
    for (const [id, attack] of previous) {
      if (!used.has(id)) removed.push({ id, mode: attack.mode, type: field });
    }
    result.system[field] = reconciled;
  }
  result.flags ||= {};
  result.flags.gum ||= {};
  result.flags.gum.attackReconciliation = { removed, ambiguous };
  return result;
}
