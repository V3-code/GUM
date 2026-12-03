const MODES = new Set(["unavailable", "calculated", "fixed", "imported"]);

function splitValue(value) {
  const match = String(value ?? "").trim().match(/^([+-]?\d+)(.*)$/);
  return match ? { number: Number(match[1]), suffix: match[2] } : null;
}

/** Interpret older attacks without changing their stored data or defense results. */
export function attackDefenseConfiguration(attack = {}, type = "parry") {
  const raw = String(attack[type] ?? "").trim();
  const parsed = splitValue(raw);
  const imported = String(attack[`gcs_calculated_${type}`] ?? "").trim();
  const explicit = attack[`${type}_mode`];
  if (MODES.has(explicit)) return { mode: explicit, value: raw, imported };
  if (splitValue(imported)) return { mode: "imported", value: raw, imported };
  if (attack[`${type}_default`] === true) return { mode: "calculated", value: "0", imported };
  if (raw === "0" || raw === "No") return { mode: "unavailable", value: raw, imported };
  return { mode: parsed?.number > 5 ? "fixed" : "calculated", value: raw || "0", imported };
}

export function presentAttackDefenses(attack) {
  const display = { ...attack };
  for (const type of ["parry", "block"]) {
    const config = attackDefenseConfiguration(attack, type);
    display[`${type}_default`] = ["calculated", "imported"].includes(config.mode);
    display[`${type}_imported`] = config.mode === "imported";
    display[type] = config.mode === "unavailable" ? "—" : config.value;
  }
  return display;
}

/** Shared by actor preparation and the editor's temporary actor preview. */
export function resolveAttackDefense(attack, type, { nh, bonus = 0, recalculateImported = false } = {}) {
  const config = attackDefenseConfiguration(attack, type);
  if (config.mode === "unavailable") return null;
  const value = splitValue(config.value);
  const imported = splitValue(config.imported);
  if (config.mode === "imported" && imported && !recalculateImported) {
    return `${imported.number + bonus}${imported.suffix}`;
  }
  const hasNh = nh !== null && nh !== undefined && Number.isFinite(Number(nh));
  if (!hasNh && (config.mode === "imported" || !MODES.has(attack[`${type}_mode`]))) return null;
  if (config.mode === "imported" && recalculateImported && attack[`${type}_default`] !== true && value?.number > 5) {
    return `${value.number + bonus}${value.suffix}`;
  }
  if (config.mode === "fixed") return value ? `${value.number + bonus}${value.suffix}` : null;
  if (!hasNh) return null;
  // Legacy imported defenses used the default flags when recalculation was requested.
  const adjustment = config.mode === "imported"
    ? (attack[`${type}_default`] === true ? 0 : value?.number || 0)
    : value?.number || 0;
  const suffix = config.mode === "imported" && attack[`${type}_default`] === true ? "" : value?.suffix || "";
  return `${Math.floor(Number(nh) / 2) + 3 + adjustment + bonus}${suffix}`;
}
