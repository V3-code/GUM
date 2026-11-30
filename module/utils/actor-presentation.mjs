export const ACTOR_PRESENTATIONS = Object.freeze({
  STANDARD: "standard",
  COMPACT: "compact"
});

export const ACTOR_SHEET_CLASSES = Object.freeze({
  [ACTOR_PRESENTATIONS.STANDARD]: "gum.GurpsActorSheet",
  [ACTOR_PRESENTATIONS.COMPACT]: "gum.GurpsCompactActorSheet"
});

export function normalizeActorPresentation(value, fallback = null) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (normalized === ACTOR_PRESENTATIONS.STANDARD || normalized === ACTOR_PRESENTATIONS.COMPACT) {
    return normalized;
  }
  return fallback;
}

export function actorPresentationForSheetClass(sheetClass) {
  if (sheetClass === ACTOR_SHEET_CLASSES[ACTOR_PRESENTATIONS.COMPACT]) return ACTOR_PRESENTATIONS.COMPACT;
  if (sheetClass === ACTOR_SHEET_CLASSES[ACTOR_PRESENTATIONS.STANDARD] || sheetClass === "") {
    return ACTOR_PRESENTATIONS.STANDARD;
  }
  return null;
}

export function resolveActorPresentation(data, fallback = ACTOR_PRESENTATIONS.STANDARD) {
  const semantic = normalizeActorPresentation(data?.flags?.gum?.actorPresentation);
  if (semantic) return semantic;
  return actorPresentationForSheetClass(data?.flags?.core?.sheetClass) ?? fallback;
}

export function applyActorPresentationData(data, presentation) {
  const normalized = normalizeActorPresentation(presentation, ACTOR_PRESENTATIONS.STANDARD);
  data.flags ??= {};
  data.flags.gum ??= {};
  data.flags.core ??= {};
  data.flags.gum.actorPresentation = normalized;
  data.flags.core.sheetClass = ACTOR_SHEET_CLASSES[normalized];
  return data;
}
