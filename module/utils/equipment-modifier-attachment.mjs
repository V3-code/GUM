export function buildEquipmentModifierAttachment(modifier, id, sourceUuid = modifier.uuid) {
  const { name, system } = modifier;
  const clone = (value, fallback = {}) => structuredClone(value ?? fallback);
  return {
    id, name, cost_adjustment: system.cost_adjustment,
    cost_factor: system.cost_factor, weight_mod: system.weight_mod,
    enabled: system.enabled !== false, level: system.level ?? 1,
    adjustment_schema: system.adjustment_schema ?? 0,
    cost_adjustment_data: clone(system.cost_adjustment_data),
    weight_adjustment_data: clone(system.weight_adjustment_data),
    features_data: clone(system.features_data, []),
    gcs_features_unmapped: clone(system.gcs_features_unmapped, []),
    tech_level: system.tech_level, group: system.group, ref: system.ref, source_uuid: sourceUuid
  };
}
