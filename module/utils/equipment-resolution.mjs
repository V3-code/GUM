import { equipmentLocation } from "./equipment-location.mjs";
export const EQUIPMENT_ADJUSTMENT_STAGES = Object.freeze(["original", "base", "final_base", "final"]);

const KG_PER_POUND = 0.45359237;
const number = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const roundForOutput = value => Math.round((value + Number.EPSILON) * 1e10) / 1e10;
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

export const EQUIPMENT_FEATURE_TYPES = Object.freeze(["equipment_property", "equipment_descriptor", "equipment_dr", "attack_property", "attack_damage", "create_attack", "create_ammunition", "ammunition_property", "granted_effect", "granted_condition", "owner_modifier"]);
export const AMMUNITION_PROPERTY_PATHS = Object.freeze([
  "enabled", "attack_modifier", "low_warning",
  ...["main", "follow_up", "fragmentation"].flatMap(part => ["formula", "operation", "type", "nature", "armor_divisor", "divisor_operation"].map(field => `${part}.${field}`))
]);
export const EQUIPMENT_PROPERTY_PATHS = Object.freeze([
  "tech_sm", "item_hp", "item_ht", "item_dr", "holdout", "defense_bonus", "equip_time", "legality_class", "material", "quality", "max_uses"
]);

function propertyValuesEqual(base, final) {
  if (base === final) return true;
  if (base === null || base === undefined || final === null || final === undefined) return false;
  const baseText = String(base).trim();
  const finalText = String(final).trim();
  if (baseText === finalText) return true;
  if (baseText === "" || finalText === "") return false;
  const baseNumber = Number(baseText.replace(",", "."));
  const finalNumber = Number(finalText.replace(",", "."));
  return Number.isFinite(baseNumber) && Number.isFinite(finalNumber) && baseNumber === finalNumber;
}

/** Build a sheet-friendly, non-mutating view of every resolved equipment property. */
export function describeEquipmentPropertyChanges(equipment = {}, resolvedProperties = {}) {
  return Object.fromEntries(EQUIPMENT_PROPERTY_PATHS.map(path => {
    const base = clone(equipment[path]);
    const final = clone(resolvedProperties[path]);
    return [path, { base, final, changed: !propertyValuesEqual(base, final) }];
  }));
}

/** Identify charge settings changed by modifiers without rewriting the editable base fields. */
export function describeEquipmentUseChanges(equipment = {}, resolvedUses = {}) {
  const values = {
    mode: [equipment.uses_mode === "charges" ? "charges" : "quantity", resolvedUses.mode],
    reserveType: [equipment.charge_reserve_type || "", resolvedUses.reserveType],
    reserveName: [String(equipment.charge_reserve_name ?? "").trim(), resolvedUses.reserveName],
    reserveScope: [equipment.charge_reserve_scope || "any", resolvedUses.reserveScope]
  };
  return Object.fromEntries(Object.entries(values).map(([key, [base, final]]) => [key, { base, final, changed: !propertyValuesEqual(base, final) }]));
}

const ATTACK_CHANGE_LABELS = Object.freeze({
  damage_formula: "dano", damage_type: "tipo de dano", damage_nature: "natureza", armor_divisor: "divisor de armadura",
  skill_level_mod: "NH", min_strength: "ST mínima", reach: "alcance", parry: "Aparar", block: "Bloqueio",
  accuracy: "Precisão", range: "distância", rof: "cadência", shots: "tiros", rcl: "recuo", mag: "magnitude",
  follow_up_damage: "dano de acompanhamento", fragmentation_damage: "fragmentação", groups: "grupos"
});

function formatAttackChangeValue(value) {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value !== "object") return String(value);
  if (value.formula) return [value.formula, value.type, value.nature].filter(Boolean).join(" ");
  return Object.values(value).filter(entry => entry !== null && entry !== undefined && entry !== "").join(" ") || "—";
}

/** Summarize resolver steps per attack without replacing editable base attack data. */
export function describeEquipmentAttackChanges(baseAttacks = {}, resolvedAttacks = {}, steps = [], attackType = "melee") {
  return Object.fromEntries(Object.entries(resolvedAttacks || {}).map(([attackId, resolved]) => {
    const base = baseAttacks?.[attackId];
    const matchingSteps = steps.filter(step => step.attackType === attackType && step.attackId === attackId);
    const labels = matchingSteps
      .map(step => step.type === "create_attack" ? "modo criado" : (ATTACK_CHANGE_LABELS[step.path] || step.path || "alteração"));
    const changed = base === undefined || JSON.stringify(base) !== JSON.stringify(resolved);
    if (changed && labels.length === 0) labels.push("alterado por modificador");
    const uniqueLabels = [...new Set(labels)];
    const valueParts = matchingSteps
      .filter(step => step.path)
      .map(step => ({ path: step.path, value: formatAttackChangeValue(step.output) }));
    const valueSummary = valueParts.map(part => `${ATTACK_CHANGE_LABELS[part.path] || part.path}: ${part.value}`);
    const sources = [...new Set(matchingSteps.map(step => step.sourceName).filter(Boolean))];
    const sourcePrefix = sources.length ? `Modificado por ${sources.join(", ")}: ` : "Modificado: ";
    return [attackId, {
      changed,
      created: base === undefined,
      labels: uniqueLabels,
      sources,
      valueParts,
      summary: uniqueLabels.join(", "),
      displaySummary: valueSummary.join(" · ") || uniqueLabels.join(", "),
      title: uniqueLabels.length ? `${sourcePrefix}${uniqueLabels.join(", ")}` : ""
    }];
  }));
}

/** Convert machine-readable resolver warnings into sheet-ready diagnostics. */
export function describeEquipmentResolutionWarnings(warnings = []) {
  return warnings.map((warning, index) => {
    const source = warning.sourceName || warning.sourceId || "Modificador desconhecido";
    const messages = {
      invalid_expression: `Expressão inválida: ${warning.expression || "vazia"}.`,
      unsupported_operation: `A operação “${warning.expression || warning.operation || "?"}” não é aceita nesta etapa.`,
      unsupported_feature_path: `A propriedade “${warning.path || "?"}” não é suportada.`,
      feature_no_match: `Nenhum alvo corresponde ao filtro informado${warning.selectorValue ? ` (“${warning.selectorValue}”)` : ""}.`,
      conflicting_feature_override: `Mais de uma feature define o mesmo valor${warning.path ? ` (${warning.path})` : ""}; prevalece a última na ordem determinística.`,
      missing_effect_uuid: "A feature de efeito não possui um UUID vinculado.",
      missing_descriptor_value: "O descritor está vazio."
    };
    return { ...warning, id: `${warning.type || "warning"}-${index}`, type: warning.type || "warning", source, message: messages[warning.type] || "O ajuste não pôde ser aplicado." };
  });
}
export const ATTACK_PROPERTY_PATHS = Object.freeze([
  "skill_level_mod", "damage_formula", "damage_type", "damage_nature", "armor_divisor", "min_strength",
  "reach", "parry", "block", "parry_bonus", "block_bonus", "effective_st_bonus", "unbalanced", "accuracy", "range", "rof", "shots", "rcl", "mag", "groups"
]);

function parseFraction(value) {
  const source = String(value ?? "").trim().replace(",", ".");
  const match = source.match(/^([+-]?\d+(?:\.\d+)?)(?:\s*\/\s*(\d+(?:\.\d+)?))?$/);
  if (!match) return null;
  const numerator = Number(match[1]);
  const denominator = match[2] ? Number(match[2]) : 1;
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return null;
  return numerator / denominator;
}

function weightToKg(value, unit = "kg") {
  if (unit === "g") return value / 1000;
  if (unit === "lb" || unit === "lbs") return value * KG_PER_POUND;
  if (unit === "oz") return value * KG_PER_POUND / 16;
  return value;
}

/** Parse a user-facing equipment adjustment without evaluating it. */
export function parseEquipmentAdjustment(expression, { target = "cost", stage = "original" } = {}) {
  const source = String(expression ?? "").trim();
  if (!source) return { valid: true, operation: "none", value: 0, expression: "" };
  const normalized = source.replace(/,/g, ".").trim();

  if (target === "cost") {
    const cf = normalized.match(/^([+-]?\d+(?:\.\d+)?)\s*cf$/i);
    if (cf) return { valid: true, operation: "cost_factor", value: Number(cf[1]), expression: source };
  }

  const percentMultiplier = normalized.match(/^[x*]\s*([+-]?\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?)\s*%$/i);
  if (percentMultiplier) {
    const value = parseFraction(percentMultiplier[1]);
    return value === null
      ? { valid: false, operation: "invalid", value: 0, expression: source }
      : { valid: true, operation: "percent_multiplier", value, expression: source };
  }

  const percent = normalized.match(/^([+-]?\d+(?:\.\d+)?)\s*%$/);
  if (percent) return { valid: true, operation: "percent", value: Number(percent[1]), expression: source };

  const multiplier = normalized.match(/^[x*]\s*([+-]?\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?)$/i);
  if (multiplier) {
    const value = parseFraction(multiplier[1]);
    return value === null
      ? { valid: false, operation: "invalid", value: 0, expression: source }
      : { valid: true, operation: "multiply", value, expression: source };
  }

  if (target === "weight") {
    const fixedWeight = normalized.match(/^([+-]?\d+(?:\.\d+)?)\s*(kg|g|lb|lbs|oz)?$/i);
    if (fixedWeight) {
      const unit = (fixedWeight[2] || "kg").toLowerCase();
      return {
        valid: true,
        operation: "add",
        value: weightToKg(Number(fixedWeight[1]), unit),
        unit,
        expression: source
      };
    }
  } else {
    const fixed = normalized.match(/^([+-]?\d+(?:\.\d+)?)$/);
    if (fixed) return { valid: true, operation: "add", value: Number(fixed[1]), expression: source };
  }

  return { valid: false, operation: "invalid", value: 0, expression: source, stage };
}

function legacyCostExpression(modifier) {
  if (String(modifier?.cost_adjustment ?? "").trim()) return String(modifier.cost_adjustment).trim();
  const cf = number(modifier?.cost_factor);
  return `${cf >= 0 ? "+" : ""}${cf} CF`;
}

function inferLegacyStage(expression, target) {
  const parsed = parseEquipmentAdjustment(expression, { target });
  if (!parsed.valid) return "base";
  if (target === "cost") return ["cost_factor", "multiply"].includes(parsed.operation) ? "base" : "original";
  return parsed.operation === "percent" ? "original" : "base";
}

/** Normalize current and legacy modifier records into one calculation contract. */
export function normalizeEquipmentModifier(modifier = {}, index = 0) {
  const costData = modifier.cost_adjustment_data || {};
  const weightData = modifier.weight_adjustment_data || {};
  const legacyCost = legacyCostExpression(modifier);
  const structuredCost = String(costData.expression ?? "").trim();
  const usesStructuredSchema = number(modifier.adjustment_schema) >= 1;
  const costExpression = structuredCost && (usesStructuredSchema || !(structuredCost === "0 CF" && legacyCost !== "0 CF"))
    ? structuredCost
    : legacyCost;
  const legacyWeight = String(modifier.weight_mod ?? "x1").trim();
  const structuredWeight = String(weightData.expression ?? "").trim();
  const weightExpression = structuredWeight && (usesStructuredSchema || !(structuredWeight === "x1" && legacyWeight !== "x1"))
    ? structuredWeight
    : legacyWeight;
  return {
    id: modifier.id || modifier._id || `modifier-${index}`,
    name: modifier.name || `Modificador ${index + 1}`,
    enabled: modifier.enabled !== false && modifier.disabled !== true,
    level: Math.max(0, number(modifier.level, 1)),
    sourceUuid: modifier.source_uuid || modifier.sourceUuid || null,
    cost: {
      expression: costExpression,
      stage: usesStructuredSchema && EQUIPMENT_ADJUSTMENT_STAGES.includes(costData.stage) ? costData.stage : inferLegacyStage(costExpression, "cost"),
      perLevel: costData.per_level === true || costData.perLevel === true,
      perWeight: costData.per_weight === true || costData.perWeight === true,
      perWeightUnit: costData.per_weight_unit || costData.perWeightUnit || "kg"
    },
    weight: {
      expression: weightExpression,
      stage: usesStructuredSchema && EQUIPMENT_ADJUSTMENT_STAGES.includes(weightData.stage) ? weightData.stage : inferLegacyStage(weightExpression, "weight"),
      perLevel: weightData.per_level === true || weightData.perLevel === true
    },
    features: (Array.isArray(modifier.features_data) ? modifier.features_data : Object.values(modifier.features_data || {}))
      .map((feature, featureIndex) => normalizeEquipmentFeature(feature, featureIndex))
  };
}

export function normalizeEquipmentFeature(feature = {}, index = 0) {
  const type = EQUIPMENT_FEATURE_TYPES.includes(feature.type) ? feature.type : "equipment_property";
  const attack = clone(feature.attack || {});
  return {
    ...clone(feature),
    id: feature.id || feature._id || `feature-${index}`,
    label: String(feature.label || "Feature").trim(),
    enabled: feature.enabled !== false,
    type,
    operation: ["add", "multiply", "set"].includes(feature.operation) ? feature.operation : "add",
    value: feature.value ?? 0,
    perLevel: feature.per_level === true || feature.perLevel === true,
    path: String(type === "ammunition_property"
      ? (AMMUNITION_PROPERTY_PATHS.includes(feature.path) ? feature.path : "attack_modifier")
      : (feature.path || (type === "attack_property" ? "damage_formula" : "item_dr"))),
    reserveType: ["none", "combat", "power", "spell"].includes(feature.reserve_type ?? feature.reserveType) ? (feature.reserve_type ?? feature.reserveType) : "",
    reserveName: String(feature.reserve_name ?? feature.reserveName ?? "").trim(),
    reserveScope: ["any", "carried", "equipped", "stored", "active"].includes(feature.reserve_scope ?? feature.reserveScope) ? (feature.reserve_scope ?? feature.reserveScope) : "",
    location: String(feature.location || "all").trim(),
    damageType: String(feature.damage_type ?? feature.damageType ?? "base").trim() || "base",
    damageSlot: ["follow_up_damage", "fragmentation_damage"].includes(feature.damage_slot || feature.damageSlot) ? (feature.damage_slot || feature.damageSlot) : "follow_up_damage",
    descriptorKind: ["appearance", "craftsmanship", "material", "origin", "tag", "note"].includes(feature.descriptor_kind || feature.descriptorKind) ? (feature.descriptor_kind || feature.descriptorKind) : "appearance",
    attackType: ["none", "melee", "ranged"].includes(feature.attack_type || feature.attackType) ? (feature.attack_type || feature.attackType) : "all",
    selectorField: ["all", "mode", "skill_name", "group"].includes(feature.selector_field || feature.selectorField) ? (feature.selector_field || feature.selectorField) : "all",
    selectorValue: String(feature.selector_value ?? feature.selectorValue ?? "").trim(),
    effectUuid: String(feature.effect_uuid ?? feature.effectUuid ?? "").trim(),
    effectDomain: ["wearer", "source_attack", "hit_target"].includes(feature.effect_domain || feature.effectDomain) ? (feature.effect_domain || feature.effectDomain) : "wearer",
    lifecycle: ["while_possessed", "while_carried", "while_equipped", "while_active"].includes(feature.lifecycle) ? feature.lifecycle : "while_equipped",
    minInjury: Math.max(0, number(feature.min_injury ?? feature.minInjury)),
    activationChance: Math.min(100, Math.max(0, number(feature.activation_chance ?? feature.activationChance, 100))),
    requiredDamageType: String(feature.required_damage_type ?? feature.requiredDamageType ?? "").trim(),
    ownerKind: ["skill", "attribute", "conditional", "reaction"].includes(feature.owner_kind ?? feature.ownerKind) ? (feature.owner_kind ?? feature.ownerKind) : "conditional",
    nameCompare: ["is", "contains"].includes(feature.name_compare ?? feature.nameCompare) ? (feature.name_compare ?? feature.nameCompare) : "is",
    nameValue: String(feature.name_value ?? feature.nameValue ?? "").trim(),
    situation: String(feature.situation ?? "").trim(),
    attack: {
      ...attack,
      parry_default: attack.parry_default !== false,
      block_default: attack.block_default !== false
    },
    damage: clone(feature.damage || {}),
    ammunition: clone(feature.ammunition || {})
  };
}

function scaleFor(adjustment, modifier, resolvedWeight) {
  let scale = adjustment.perLevel ? modifier.level : 1;
  if (adjustment.perWeight) {
    const weightUnits = adjustment.perWeightUnit === "lb"
      ? resolvedWeight / KG_PER_POUND
      : resolvedWeight;
    scale *= weightUnits;
  }
  return scale;
}

function allowedOperation(target, stage, operation) {
  if (operation === "none") return true;
  if (target === "cost" && stage === "base") return ["cost_factor", "multiply"].includes(operation);
  if (target === "weight" && stage === "original") return ["add", "percent"].includes(operation);
  if (target === "weight") return ["add", "multiply", "percent_multiplier"].includes(operation);
  return ["add", "multiply", "percent"].includes(operation);
}

function resolveNonBaseStage(input, entries, { target, stage, warnings, steps }) {
  let multiplied = input;
  let additions = 0;
  let percentages = 0;

  for (const entry of entries) {
    const { parsed, scale, modifier } = entry;
    if (!allowedOperation(target, stage, parsed.operation)) {
      warnings.push({ type: "unsupported_operation", target, stage, sourceId: modifier.id, sourceName: modifier.name, expression: parsed.expression });
      continue;
    }
    if (parsed.operation === "multiply") multiplied *= parsed.value * scale;
    else if (parsed.operation === "percent_multiplier") multiplied *= (parsed.value * scale) / 100;
    else if (parsed.operation === "add") additions += parsed.value * scale;
    else if (parsed.operation === "percent") percentages += parsed.value * scale;
  }

  const output = Math.max(0, multiplied + additions + (input * percentages / 100));
  if (entries.length) steps.push({ stage, input: roundForOutput(input), output: roundForOutput(output), entries: entries.map(entry => ({ sourceId: entry.modifier.id, sourceName: entry.modifier.name, expression: entry.parsed.expression, operation: entry.parsed.operation, scale: entry.scale })) });
  return output;
}

function resolveCostBaseStage(input, entries, warnings, steps) {
  let totalFactor = 0;
  const applied = [];
  for (const entry of entries) {
    const { parsed, scale, modifier } = entry;
    if (!allowedOperation("cost", "base", parsed.operation)) {
      warnings.push({ type: "unsupported_operation", target: "cost", stage: "base", sourceId: modifier.id, sourceName: modifier.name, expression: parsed.expression });
      continue;
    }
    if (parsed.operation === "cost_factor") totalFactor += parsed.value * scale;
    if (parsed.operation === "multiply") totalFactor += ((parsed.value - 1) * scale);
    applied.push({ sourceId: modifier.id, sourceName: modifier.name, expression: parsed.expression, operation: parsed.operation, scale });
  }
  const factor = 1 + Math.max(-0.8, totalFactor);
  const output = Math.max(0, input * factor);
  if (entries.length) steps.push({ stage: "base", input: roundForOutput(input), output: roundForOutput(output), factor: roundForOutput(factor), entries: applied });
  return output;
}

function collectEntries(modifiers, target, resolvedWeight, warnings) {
  const byStage = Object.fromEntries(EQUIPMENT_ADJUSTMENT_STAGES.map(stage => [stage, []]));
  for (const modifier of modifiers) {
    if (!modifier.enabled) continue;
    const adjustment = modifier[target];
    const parsed = parseEquipmentAdjustment(adjustment.expression, { target, stage: adjustment.stage });
    if (!parsed.valid) {
      warnings.push({ type: "invalid_expression", target, stage: adjustment.stage, sourceId: modifier.id, sourceName: modifier.name, expression: adjustment.expression });
      continue;
    }
    const scale = scaleFor(adjustment, modifier, resolvedWeight);
    if (scale === 0 || parsed.operation === "none" || (parsed.operation === "multiply" && parsed.value * scale === 1)) continue;
    byStage[adjustment.stage].push({ modifier, parsed, scale });
  }
  return byStage;
}

function resolveWeight(baseWeight, modifiers, warnings) {
  const steps = [];
  const entries = collectEntries(modifiers, "weight", baseWeight, warnings);
  let value = Math.max(0, number(baseWeight));
  for (const stage of EQUIPMENT_ADJUSTMENT_STAGES) {
    value = resolveNonBaseStage(value, entries[stage], { target: "weight", stage, warnings, steps });
  }
  return { base: Math.max(0, number(baseWeight)), unitFinal: roundForOutput(value), steps };
}

function resolveCost(baseCost, resolvedWeight, modifiers, warnings) {
  const steps = [];
  const entries = collectEntries(modifiers, "cost", resolvedWeight, warnings);
  let value = Math.max(0, number(baseCost));
  value = resolveNonBaseStage(value, entries.original, { target: "cost", stage: "original", warnings, steps });
  value = resolveCostBaseStage(value, entries.base, warnings, steps);
  value = resolveNonBaseStage(value, entries.final_base, { target: "cost", stage: "final_base", warnings, steps });
  value = resolveNonBaseStage(value, entries.final, { target: "cost", stage: "final", warnings, steps });
  return { base: Math.max(0, number(baseCost)), unitFinal: roundForOutput(value), steps };
}

function numericValue(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const parsed = Number(String(value ?? "").replace(",", ".").trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function addFormulaModifier(formula, amount) {
  const base = String(formula ?? "").trim();
  if (!base || !Number.isFinite(amount) || amount === 0) return base;
  return `${base}${amount > 0 ? "+" : ""}${amount}`;
}

function applyFeatureValue(current, feature, scale, { formula = false } = {}) {
  if (feature.operation === "set") {
    const setValue = numericValue(feature.value);
    return feature.perLevel && setValue !== null ? setValue * scale : feature.value;
  }
  const amount = numericValue(feature.value);
  if (amount === null) return current;
  const scaled = amount * scale;
  if (formula && feature.operation === "add") return addFormulaModifier(current, scaled);
  const base = numericValue(current) ?? 0;
  if (feature.operation === "multiply") return base * scaled;
  return base + scaled;
}

function appendEquipmentText(current, value) {
  const entries = [current, value]
    .flatMap(entry => String(entry ?? "").split(","))
    .map(entry => entry.trim())
    .filter(Boolean);
  return [...new Set(entries)].join(", ");
}

function attackMatches(attack, feature) {
  if (feature.selectorField === "all") return true;
  const needle = feature.selectorValue.toLocaleLowerCase();
  if (!needle) return true;
  if (feature.selectorField === "group") {
    const groups = Array.isArray(attack.groups)
      ? attack.groups
      : String(attack.groups || attack.tags || "").split(",");
    return groups.some(group => String(group).trim().toLocaleLowerCase() === needle);
  }
  return String(attack[feature.selectorField] ?? "").trim().toLocaleLowerCase() === needle;
}

function featureAttackKey(modifierId, featureId) {
  const safe = value => String(value || "feature").replace(/[^a-zA-Z0-9_-]/g, "_");
  return `eqpmod_${safe(modifierId)}_${safe(featureId)}`;
}

export function createDefaultAttack(type, attack = {}) {
  const common = {
    mode: attack.mode || "Novo modo",
    skill_name: attack.skill_name || "",
    skill_level_mod: number(attack.skill_level_mod),
    damage_formula: attack.damage_formula || (type === "melee" ? "GdB" : "GdP"),
    damage_type: attack.damage_type || (type === "melee" ? "cort" : "perf"),
    damage_nature: attack.damage_nature || "",
    damage_scaling: attack.damage_scaling || "",
    armor_divisor: number(attack.armor_divisor, 1),
    min_strength: attack.min_strength ?? 0,
    groups: attack.groups || "",
    parry_mode: attack.parry_mode || "",
    block_mode: attack.block_mode || "",
    onDamageEffects: {},
    follow_up_damage: { formula: "", type: "", scaling: "", armor_divisor: 1, nature: "" },
    fragmentation_damage: { formula: "", type: "", scaling: "", armor_divisor: 1, nature: "" }
  };
  if (type === "melee") return { ...common, reach: attack.reach || "C", parry: attack.parry || "0", block: attack.block || "0", parry_default: attack.parry_default !== false, block_default: attack.block_default !== false, unbalanced: false, fencing: false };
  return { ...common, accuracy: attack.accuracy || "0", range: attack.range || "100/1500", rof: attack.rof || "1", shots: attack.shots || "1(3i)", rcl: attack.rcl || "1", mag: attack.mag || "1", unbalanced: false, fencing: false };
}

function defaultAmmunition(ammunition = {}) {
  const part = key => ({ formula: "", operation: "replace", type: "", nature: "", armor_divisor: "", divisor_operation: "replace", ...(ammunition[key] || {}) });
  return { enabled: false, attack_modifier: 0, low_warning: 0, ...ammunition,
    main: part("main"), follow_up: part("follow_up"), fragmentation: part("fragmentation") };
}

function resolveFeatures(equipment, modifiers, warnings) {
  const properties = Object.fromEntries(EQUIPMENT_PROPERTY_PATHS.map(path => [path, clone(equipment[path])]));
  const drLocations = clone(equipment.dr_locations || {});
  const meleeAttacks = clone(equipment.melee_attacks || {});
  const rangedAttacks = clone(equipment.ranged_attacks || {});
  let ammunition = defaultAmmunition(equipment.ammunition || {});
  const steps = [];
  const grantedEffects = [];
  const ownerModifiers = [];
  const descriptors = (Array.isArray(equipment.descriptors) ? clone(equipment.descriptors) : [])
    .map((descriptor, index) => typeof descriptor === "string" ? { id: `base-${index}`, kind: "tag", value: descriptor, sourceName: "Equipamento-base" } : descriptor);
  const overrides = new Map();
  let chargeReserveType = ["combat", "power", "spell"].includes(equipment.charge_reserve_type) ? equipment.charge_reserve_type : "";
  let chargeReserveName = String(equipment.charge_reserve_name ?? "").trim();
  let chargeReserveScope = ["any", "carried", "equipped", "stored", "active"].includes(equipment.charge_reserve_scope) ? equipment.charge_reserve_scope : "any";
  let chargeModeFromModifier = false;
  const operationOrder = { set: 1, multiply: 2, add: 3 };
  const featureOrder = feature => ["create_attack", "create_ammunition"].includes(feature.type) ? 0
    : feature.type === "equipment_property" && feature.path === "max_uses" && feature.operation === "set" ? 4
      : (operationOrder[feature.operation] ?? 5);
  const tasks = modifiers
    .filter(modifier => modifier.enabled)
    .flatMap(modifier => modifier.features
      .filter(feature => feature.enabled)
      .map(feature => ({ modifier, feature, scale: feature.perLevel ? modifier.level : 1 })))
    .filter(task => task.scale !== 0)
    .sort((a, b) => {
      const aOrder = featureOrder(a.feature);
      const bOrder = featureOrder(b.feature);
      return aOrder - bOrder
        || String(a.modifier.id).localeCompare(String(b.modifier.id))
        || String(a.feature.id).localeCompare(String(b.feature.id));
    });

  for (const { modifier, feature, scale } of tasks) {
      if (feature.type === "granted_condition") continue; // Resolved in the bearer's condition context.

      if (feature.type === "owner_modifier") {
        const value = number(feature.value) * scale;
        ownerModifiers.push({
          id: `${modifier.id}:${feature.id}`,
          sourceModifierId: modifier.id,
          sourceModifierName: modifier.name,
          featureId: feature.id,
          label: feature.label,
          kind: feature.ownerKind,
          nameCompare: feature.nameCompare,
          nameValue: feature.nameValue,
          situation: feature.situation,
          value
        });
        steps.push({ type: feature.type, sourceId: modifier.id, sourceName: modifier.name, featureId: feature.id, label: feature.label, path: `owner.${feature.ownerKind}`, input: 0, output: value });
        continue;
      }

      if (feature.type === "create_ammunition") {
        if (overrides.has("ammunition:create")) warnings.push({ type: "conflicting_feature_override", domain: "ammunition", path: "ammunition", sources: [overrides.get("ammunition:create"), modifier.id] });
        overrides.set("ammunition:create", modifier.id);
        const input = clone(ammunition);
        ammunition = { ...defaultAmmunition(feature.ammunition), enabled: true };
        steps.push({ type: feature.type, sourceId: modifier.id, sourceName: modifier.name, featureId: feature.id, label: feature.label, path: "ammunition", input, output: clone(ammunition) });
        continue;
      }

      if (feature.type === "ammunition_property") {
        const path = feature.path;
        if (!AMMUNITION_PROPERTY_PATHS.includes(path)) {
          warnings.push({ type: "unsupported_feature_path", domain: "ammunition", sourceId: modifier.id, featureId: feature.id, path });
          continue;
        }
        const [part, field] = path.includes(".") ? path.split(".") : [null, path];
        const target = part ? ammunition[part] : ammunition;
        const input = target[field];
        const numericInput = field === "armor_divisor" && (input === "" || input == null) ? 1 : input;
        const numeric = ["attack_modifier", "low_warning", "armor_divisor"].includes(field);
        const formula = field === "formula";
        if (!numeric && !formula && feature.operation !== "set") {
          warnings.push({ type: "unsupported_operation", domain: "ammunition", sourceId: modifier.id, featureId: feature.id, path, operation: feature.operation });
          continue;
        }
        if (numeric && feature.operation !== "set" && (numericValue(numericInput) === null || numericValue(feature.value) === null)) {
          warnings.push({ type: "unsupported_operation", domain: "ammunition", sourceId: modifier.id, featureId: feature.id, path, operation: feature.operation });
          continue;
        }
        let output;
        if (field === "enabled") output = feature.value === true || String(feature.value) === "true";
        else if (formula && feature.operation !== "set") {
          const base = String(input || "").trim();
          const value = String(feature.value || "").trim();
          output = !base ? value : !value ? base : `(${base})${feature.operation === "multiply" ? "*" : "+"}(${value})`;
        } else output = numeric ? applyFeatureValue(numericInput, feature, scale) : String(feature.value ?? "");
        if (field === "low_warning") output = Math.max(0, Number(output) || 0);
        if (field === "armor_divisor" && output !== "" && !(Number(output) > 0)) {
          warnings.push({ type: "unsupported_operation", domain: "ammunition", sourceId: modifier.id, featureId: feature.id, path, operation: feature.operation });
          continue;
        }
        const overrideKey = `ammunition:${path}`;
        if (feature.operation === "set" && overrides.has(overrideKey)) warnings.push({ type: "conflicting_feature_override", domain: "ammunition", path, sources: [overrides.get(overrideKey), modifier.id] });
        if (feature.operation === "set") overrides.set(overrideKey, modifier.id);
        target[field] = output;
        steps.push({ type: feature.type, sourceId: modifier.id, sourceName: modifier.name, featureId: feature.id, label: feature.label, path: `ammunition.${path}`, input, output });
        continue;
      }

      if (feature.type === "granted_effect") {
        if (!feature.effectUuid) {
          warnings.push({ type: "missing_effect_uuid", domain: feature.effectDomain, sourceId: modifier.id, featureId: feature.id });
          continue;
        }
        const grant = {
          id: `${modifier.id}:${feature.id}`,
          sourceModifierId: modifier.id,
          sourceModifierName: modifier.name,
          featureId: feature.id,
          label: feature.label,
          effectUuid: feature.effectUuid,
          domain: feature.effectDomain,
          lifecycle: feature.lifecycle,
          attackType: feature.attackType,
          selectorField: feature.selectorField,
          selectorValue: feature.selectorValue,
          minInjury: feature.minInjury,
          activationChance: feature.activationChance,
          requiredDamageType: feature.requiredDamageType
        };
        grantedEffects.push(grant);
        if (grant.domain === "hit_target" && grant.attackType !== "none" && isGrantedEffectLifecycleActive(equipment, grant)) {
          const collections = grant.attackType === "melee" ? [meleeAttacks]
            : grant.attackType === "ranged" ? [rangedAttacks]
              : [meleeAttacks, rangedAttacks];
          let matches = 0;
          for (const collection of collections) {
            for (const attack of Object.values(collection)) {
              if (!attackMatches(attack, feature)) continue;
              matches += 1;
              attack.onDamageEffects ||= {};
              const linkId = featureAttackKey(modifier.id, feature.id);
              attack.onDamageEffects[linkId] = {
                id: linkId,
                effectUuid: grant.effectUuid,
                name: grant.label,
                minInjury: grant.minInjury,
                activationChance: grant.activationChance,
                requiredDamageType: grant.requiredDamageType,
                sourceModifierId: modifier.id,
                sourceFeatureId: feature.id
              };
            }
          }
          if (!matches) warnings.push({ type: "feature_no_match", domain: "hit_target", sourceId: modifier.id, featureId: feature.id, selectorField: feature.selectorField, selectorValue: feature.selectorValue });
        }
        steps.push({ type: feature.type, sourceId: modifier.id, sourceName: modifier.name, featureId: feature.id, label: feature.label, effectUuid: feature.effectUuid, domain: feature.effectDomain, lifecycle: feature.lifecycle });
        continue;
      }

      if (feature.type === "equipment_property") {
        if (!EQUIPMENT_PROPERTY_PATHS.includes(feature.path)) {
          warnings.push({ type: "unsupported_feature_path", domain: "equipment", sourceId: modifier.id, featureId: feature.id, path: feature.path });
          continue;
        }
        const input = properties[feature.path];
        const isCumulativeText = ["material", "quality"].includes(feature.path);
        if (isCumulativeText && feature.operation === "multiply") {
          warnings.push({ type: "unsupported_operation", domain: "equipment", sourceId: modifier.id, featureId: feature.id, path: feature.path, operation: feature.operation });
          continue;
        }
        const output = isCumulativeText && feature.operation === "add"
          ? appendEquipmentText(input, feature.value)
          : applyFeatureValue(input, feature, scale);
        const overrideKey = `equipment:${feature.path}`;
        if (feature.operation === "set" && overrides.has(overrideKey)) warnings.push({ type: "conflicting_feature_override", domain: "equipment", path: feature.path, sources: [overrides.get(overrideKey), modifier.id] });
        if (feature.operation === "set") overrides.set(overrideKey, modifier.id);
        properties[feature.path] = output;
        if (feature.path === "max_uses") {
          if (feature.reserveType) {
            chargeReserveType = feature.reserveType === "none" ? "" : feature.reserveType;
            chargeModeFromModifier = feature.reserveType !== "none";
          }
          if (feature.reserveName) chargeReserveName = feature.reserveName;
          if (feature.reserveScope) chargeReserveScope = feature.reserveScope;
        }
        steps.push({ type: feature.type, sourceId: modifier.id, sourceName: modifier.name, featureId: feature.id, label: feature.label, path: feature.path, input, output });
        continue;
      }

      if (feature.type === "equipment_descriptor") {
        const value = String(feature.value ?? "").trim();
        if (!value) {
          warnings.push({ type: "missing_descriptor_value", domain: "equipment", sourceId: modifier.id, featureId: feature.id });
          continue;
        }
        const descriptor = { id: `${modifier.id}:${feature.id}`, kind: feature.descriptorKind, value, sourceId: modifier.id, sourceName: modifier.name, featureId: feature.id };
        descriptors.push(descriptor);
        steps.push({ type: feature.type, sourceId: modifier.id, sourceName: modifier.name, featureId: feature.id, label: feature.label, path: `descriptor.${feature.descriptorKind}`, input: "—", output: value });
        continue;
      }

      if (feature.type === "equipment_dr") {
        const locations = feature.location === "all" ? Object.keys(drLocations) : [feature.location];
        if (!locations.length || locations.some(location => !location)) {
          warnings.push({ type: "feature_no_match", domain: "equipment_dr", sourceId: modifier.id, featureId: feature.id, location: feature.location });
          continue;
        }
        for (const location of locations) {
          drLocations[location] ||= {};
          const input = drLocations[location][feature.damageType] ?? 0;
          const output = applyFeatureValue(input, feature, scale);
          const overrideKey = `equipment_dr:${location}:${feature.damageType}`;
          if (feature.operation === "set" && overrides.has(overrideKey)) warnings.push({ type: "conflicting_feature_override", domain: "equipment_dr", location, damageType: feature.damageType, sources: [overrides.get(overrideKey), modifier.id] });
          if (feature.operation === "set") overrides.set(overrideKey, modifier.id);
          drLocations[location][feature.damageType] = output;
          steps.push({ type: feature.type, sourceId: modifier.id, sourceName: modifier.name, featureId: feature.id, label: feature.label, path: `dr_locations.${location}.${feature.damageType}`, input, output });
        }
        continue;
      }

      if (feature.type === "create_attack") {
        const type = feature.attackType === "ranged" ? "ranged" : "melee";
        const key = featureAttackKey(modifier.id, feature.id);
        const collection = type === "ranged" ? rangedAttacks : meleeAttacks;
        collection[key] = { ...createDefaultAttack(type, feature.attack), id: key, source_modifier_id: modifier.id, source_feature_id: feature.id };
        steps.push({ type: feature.type, sourceId: modifier.id, sourceName: modifier.name, featureId: feature.id, label: feature.label, attackType: type, attackId: key });
        continue;
      }

      if (feature.type === "attack_damage") {
        const collections = feature.attackType === "melee" ? [["melee", meleeAttacks]]
          : feature.attackType === "ranged" ? [["ranged", rangedAttacks]]
            : [["melee", meleeAttacks], ["ranged", rangedAttacks]];
        let matches = 0;
        for (const [attackType, collection] of collections) {
          for (const [attackId, attack] of Object.entries(collection)) {
            if (!attackMatches(attack, feature)) continue;
            matches += 1;
            const input = clone(attack[feature.damageSlot] || {});
            const damage = feature.damage || {};
            const output = {
              formula: String(damage.formula || ""),
              type: String(damage.type || ""),
              nature: String(damage.nature || ""),
              armor_divisor: number(damage.armor_divisor, 1),
              scaling: String(damage.scaling || "")
            };
            const overrideKey = `attack_damage:${attackType}:${attackId}:${feature.damageSlot}`;
            if (overrides.has(overrideKey)) warnings.push({ type: "conflicting_feature_override", domain: "attack_damage", attackType, attackId, damageSlot: feature.damageSlot, sources: [overrides.get(overrideKey), modifier.id] });
            overrides.set(overrideKey, modifier.id);
            attack[feature.damageSlot] = output;
            steps.push({ type: feature.type, sourceId: modifier.id, sourceName: modifier.name, featureId: feature.id, label: feature.label, attackType, attackId, path: feature.damageSlot, input: input.formula || "—", output: output.formula || "—" });
          }
        }
        if (!matches) warnings.push({ type: "feature_no_match", domain: "attack_damage", sourceId: modifier.id, featureId: feature.id, selectorField: feature.selectorField, selectorValue: feature.selectorValue });
        continue;
      }

      if (feature.type === "attack_property") {
        if (!ATTACK_PROPERTY_PATHS.includes(feature.path)) {
          warnings.push({ type: "unsupported_feature_path", domain: "attack", sourceId: modifier.id, featureId: feature.id, path: feature.path });
          continue;
        }
        const collections = feature.attackType === "melee" ? [["melee", meleeAttacks]]
          : feature.attackType === "ranged" ? [["ranged", rangedAttacks]]
            : [["melee", meleeAttacks], ["ranged", rangedAttacks]];
        let matches = 0;
        for (const [attackType, collection] of collections) {
          for (const [attackId, attack] of Object.entries(collection)) {
            if (!attackMatches(attack, feature)) continue;
            matches += 1;
            const input = attack[feature.path];
            const formula = feature.path === "damage_formula";
            if (formula && feature.operation === "multiply") {
              warnings.push({ type: "unsupported_operation", domain: "attack", sourceId: modifier.id, featureId: feature.id, path: feature.path, operation: feature.operation });
              continue;
            }
            if (!formula && feature.operation !== "set" && (numericValue(input) === null || numericValue(feature.value) === null)) {
              warnings.push({ type: "unsupported_operation", domain: "attack", sourceId: modifier.id, featureId: feature.id, path: feature.path, operation: feature.operation });
              continue;
            }
            const output = applyFeatureValue(input, feature, scale, { formula });
            const overrideKey = `attack:${attackType}:${attackId}:${feature.path}`;
            if (feature.operation === "set" && overrides.has(overrideKey)) warnings.push({ type: "conflicting_feature_override", domain: "attack", attackType, attackId, path: feature.path, sources: [overrides.get(overrideKey), modifier.id] });
            if (feature.operation === "set") overrides.set(overrideKey, modifier.id);
            attack[feature.path] = output;
            steps.push({ type: feature.type, sourceId: modifier.id, sourceName: modifier.name, featureId: feature.id, label: feature.label, attackType, attackId, path: feature.path, input, output });
          }
        }
        if (!matches) warnings.push({ type: "feature_no_match", domain: "attack", sourceId: modifier.id, featureId: feature.id, selectorField: feature.selectorField, selectorValue: feature.selectorValue });
      }
  }
  return { properties, descriptors, drLocations, meleeAttacks, rangedAttacks, ammunition, grantedEffects, ownerModifiers, steps, chargeReserveType, chargeReserveName, chargeReserveScope, chargeModeFromModifier };
}

export function resolveEquipmentUses(equipment = {}, resolvedProperties = {}) {
  const mode = equipment.uses_mode === "charges" ? "charges" : "quantity";
  const baseMax = Math.max(0, Math.floor(number(equipment.max_uses)));
  const finalMax = Math.max(0, Math.floor(number(resolvedProperties.max_uses, baseMax)));
  const spent = Math.max(0, Math.floor(number(equipment.current_uses)));
  return {
    mode,
    baseMax,
    max: finalMax,
    spent: Math.min(spent, finalMax),
    remaining: Math.max(0, finalMax - spent),
    consumeQuantityWhenEmpty: equipment.consume_quantity_when_empty === true
  };
}

/** Present an embedded equipment's charges as an actor resource without copying its state. */
export function equipmentLinkedReserve(item, resolution = null) {
  if (!item || item.type !== "equipment") return null;
  const system = item._source?.system || item.system || {};
  const resolved = resolution || resolveEquipment(system);
  const uses = resolved.uses;
  if (uses?.mode !== "charges" || uses.max <= 0 || !["combat", "power", "spell"].includes(uses.reserveType)) return null;
  if (Math.max(0, number(system.quantity, 1)) <= 0) return null;
  const location = equipmentLocation(system);
  const visible = {
    any: true,
    carried: location === "carried" || location === "equipped",
    equipped: location === "equipped",
    stored: location === "stored",
    active: system.active === true || system.switched_on === true
  };
  if (!visible[uses.reserveScope] && uses.reserveScope !== "any") return null;
  return {
    equipmentId: item.id,
    type: uses.reserveType,
    name: uses.reserveName || item.name,
    source: item.name,
    current: uses.remaining,
    max: uses.max,
    value: uses.remaining,
    dr: 0
  };
}

/** Present an equipment item's physical integrity as a linked combat record. */
export function equipmentIntegrityRecord(item, resolution = null) {
  if (!item || item.type !== "equipment") return null;
  const system = item._source?.system || item.system || {};
  if (system.integrity_record_enabled !== true) return null;
  if (Math.max(0, number(system.quantity, 1)) <= 0) return null;
  const resolved = resolution || resolveEquipment(system);
  const max = Math.max(0, Math.floor(number(resolved.properties?.item_hp)));
  if (max <= 0) return null;
  const storedCurrent = system.item_hp_current;
  const current = storedCurrent === null || storedCurrent === undefined || storedCurrent === ""
    ? max
    : Math.max(0, Math.min(max, Math.floor(number(storedCurrent))));
  return {
    equipmentId: item.id,
    recordType: "integrity",
    name: item.name,
    source: item.name,
    current,
    max,
    value: current,
    dr: Math.max(0, number(resolved.properties?.item_dr))
  };
}

/** Persist a linked integrity record without touching any charge-consumption state. */
export function equipmentIntegrityCurrentUpdate(item, current, resolution = null) {
  const record = equipmentIntegrityRecord(item, resolution);
  if (!record) return null;
  const nextCurrent = Math.max(0, Math.min(record.max, Math.floor(number(current))));
  return { "system.item_hp_current": nextCurrent };
}

/** Convert a linked resource's available balance back to the equipment's spent-charge field. */
export function equipmentReserveBalanceUpdate(item, available, resolution = null) {
  const reserve = equipmentLinkedReserve(item, resolution);
  if (!reserve) return null;
  const current = Math.max(0, Math.min(reserve.max, number(available)));
  return { "system.current_uses": reserve.max - current };
}

/** Return how many uses are currently available under the equipment's configured consumption mode. */
export function equipmentAvailableUses(equipment = {}, resolution = null) {
  const quantity = Math.max(0, number(equipment.quantity));
  const uses = resolution?.uses || resolveEquipmentUses(equipment, resolution?.properties || {});
  if (quantity <= 0) return 0;
  if (uses.mode !== "charges") return quantity;
  if (uses.max <= 0) return 0;
  if (!uses.consumeQuantityWhenEmpty) return uses.remaining;
  return uses.remaining + (Math.max(0, quantity - 1) * uses.max);
}

/** Return persistence updates for one or more successful uses without mutating the item. */
export function buildEquipmentConsumptionUpdate(equipment = {}, resolution = null, amount = 1) {
  const quantity = Math.max(0, number(equipment.quantity));
  const uses = resolution?.uses || resolveEquipmentUses(equipment, resolution?.properties || {});
  const requested = Number(amount);
  if (!Number.isSafeInteger(requested) || requested < 1) return { consumed: false, reason: "invalid_amount", updates: {}, uses };
  if (quantity <= 0) return { consumed: false, reason: "empty_quantity", updates: {}, uses };
  const available = equipmentAvailableUses(equipment, { ...resolution, uses });
  if (requested > available) {
    return { consumed: false, reason: uses.mode === "charges" ? "empty_charges" : "empty_quantity", updates: {}, uses, available };
  }
  if (uses.mode !== "charges") {
    return { consumed: true, mode: "quantity", amount: requested, available, remaining: available - requested,
      updates: { "system.quantity": Math.max(0, quantity - requested) }, uses };
  }
  if (uses.max <= 0 || available <= 0) return { consumed: false, reason: "empty_charges", updates: {}, uses, available };

  if (!uses.consumeQuantityWhenEmpty) {
    const nextSpent = Math.min(uses.max, uses.spent + requested);
    return { consumed: true, mode: "charges", amount: requested, available, remaining: available - requested,
      exhausted: nextSpent >= uses.max, updates: { "system.current_uses": nextSpent }, uses };
  }

  if (requested < uses.remaining) {
    return { consumed: true, mode: "charges", amount: requested, available, remaining: available - requested,
      exhausted: false, updates: { "system.current_uses": uses.spent + requested }, uses };
  }

  const afterCurrent = requested - uses.remaining;
  const fullAdditionalUnits = Math.floor(afterCurrent / uses.max);
  const partialSpent = afterCurrent % uses.max;
  const nextQuantity = Math.max(0, quantity - 1 - fullAdditionalUnits);
  const nextSpent = nextQuantity > 0 ? partialSpent : uses.max;
  return { consumed: true, mode: "charges", amount: requested, available, remaining: available - requested,
    exhausted: true, updates: { "system.quantity": nextQuantity, "system.current_uses": nextSpent }, uses };
}

export function isGrantedEffectLifecycleActive(itemSystem = {}, grant = {}) {
  const location = equipmentLocation(itemSystem);
  if (grant.lifecycle === "while_possessed") return true;
  if (grant.lifecycle === "while_carried") return location === "carried" || location === "equipped";
  if (grant.lifecycle === "while_active") return itemSystem.active === true || itemSystem.switched_on === true;
  return location === "equipped";
}

/**
 * Resolve the unit and extended cost/weight for one equipment record.
 * This is pure and never mutates the equipment or its modifiers.
 */
export function resolveEquipment(equipment = {}, rawModifiers = equipment.eqp_modifiers || {}) {
  const modifierValues = Array.isArray(rawModifiers) ? rawModifiers : Object.values(rawModifiers || {});
  const modifiers = modifierValues.map(normalizeEquipmentModifier);
  const warnings = [];
  const quantity = Math.max(0, number(equipment.quantity, 1));
  const weight = resolveWeight(equipment.weight, modifiers, warnings);
  const cost = resolveCost(equipment.cost, weight.unitFinal, modifiers, warnings);
  const featureResolution = resolveFeatures(equipment, modifiers, warnings);
  const uses = resolveEquipmentUses(equipment, featureResolution.properties);
  if (featureResolution.chargeModeFromModifier) uses.mode = "charges";
  uses.reserveType = featureResolution.chargeReserveType;
  uses.reserveName = featureResolution.chargeReserveName;
  uses.reserveScope = featureResolution.chargeReserveScope;
  uses.modeFromModifier = featureResolution.chargeModeFromModifier;

  weight.extendedFinal = roundForOutput(weight.unitFinal * quantity);
  cost.extendedFinal = roundForOutput(cost.unitFinal * quantity);

  return {
    quantity,
    modifiers,
    cost,
    weight,
    uses,
    ...featureResolution,
    features: modifiers.filter(modifier => modifier.enabled).flatMap(modifier => modifier.features.map(feature => ({ ...feature, sourceModifierId: modifier.id, sourceModifierName: modifier.name }))),
    warnings
  };
}
