export function calculateRelativeSkillPoints(difficulty, relativeLevel) {
  const level = parseInt(relativeLevel) || 0;
  const normalized = { E: "F", A: "M", H: "D", VH: "MD" }[difficulty] || difficulty;
  if (normalized === "TecM") return Math.max(0, level);
  if (normalized === "TecD") return level > 0 ? level + 1 : 0;

  const minimumLevel = { F: 0, M: -1, D: -2, MD: -3 }[normalized] ?? -1;
  const steps = level - minimumLevel;
  if (steps < 0) return 0;
  return [1, 2, 4][steps] ?? 4 * (steps - 1);
}

export function calculateAbilityPoints({ difficulty, cost_mode, cost_per_level }, relativeLevel) {
  if (difficulty === "linear" || cost_mode === "linear") {
    return Math.max(0, (Number(relativeLevel) || 0) * (Number(cost_per_level ?? 1) || 0));
  }
  return calculateRelativeSkillPoints(difficulty, relativeLevel);
}
