import { AUTO_LIMIT, DURATION_UNITS } from "./temporal-clock.mjs";
import { normalizeConditionEffectLinks } from "./condition-effect-link.mjs";
import { ACTIVITIES, narrativeRules } from "./narrative-time.mjs";

export function triggerSignature(system = {}) {
  return JSON.stringify([String(system.when ?? "").trim(),
    normalizeConditionEffectLinks(system.effects).map(link =>
      [link.uuid, link.id ?? "", link.phase, link.removeOnConditionEnd])]);
}

export function periodicSignature(item) {
  const period = item.flags?.gum?.periodic;
  if (!period || item.system?.bindingMode === "status-link") return null;
  return JSON.stringify([period.seconds, period.recovery || null, period.amount ?? 1,
    narrativeRules(period.rules), period.revision ?? "", triggerSignature(item.system)]);
}

const units = Object.values(DURATION_UNITS);

export function clockFor(actor, item) {
  const clock = actor?.flags?.gum?.temporal?.[item.id];
  const config = item.flags?.gum?.periodic;
  if (!config || !actor?.uuid || clock?.owner !== actor.uuid || clock.seconds !== config.seconds
      || (clock.revision ?? "") !== (config.revision ?? "")) return null;
  return clock;
}

export function periodicView(item) {
  const config = item.flags?.gum?.periodic;
  const seconds = config?.seconds ?? DURATION_UNITS.hours;
  const unit = units.includes(config?.unit) && seconds % config.unit === 0
    ? config.unit : units.find(n => seconds % n === 0) ?? 1;
  const clock = clockFor(item.parent, item);
  const rules = narrativeRules(config?.rules);
  return {
    activities: ACTIVITIES.map(key => ({ key, label:"GUM.Narrative." + key, checked:rules.activities.includes(key) })),
    required:rules.required.join(", "), excluded:rules.excluded.join(", "), interruption:rules.interruption,
    occurrenceLimit:rules.limit, hasRules:!!config?.rules, occurrences:clock?.occurrences ?? 0,
    enabled: Boolean(config), recovery: config?.recovery || "", amount: config?.amount ?? 1,
    frequency: seconds / unit, unit, seconds, limit: AUTO_LIMIT,
    pending: clock?.pending ?? 0, remainder: clock?.remainder ?? 0
  };
}

// Form-only fields never enter system data. Keep the previous phases and turn setting
// available when the user returns to expression mode.
export function preparePeriodicUpdate(item, data, effects, newRevision) {
  const previous = item.flags?.gum?.periodic;
  const view = periodicView(item);
  const mode = data["system.bindingMode"] ?? (previous ? "periodic" : item.system.bindingMode);
  const frequency = Number(data.periodFrequency ?? view.frequency);
  const unit = Number(data.periodUnit ?? view.unit);
  const recovery = data.periodRecovery ?? view.recovery;
  const amount = Number(data.periodAmount ?? view.amount);
  const rules = narrativeRules(previous?.rules);
  if (Object.hasOwn(data,"periodRules")) {
    rules.activities = ACTIVITIES.filter(key => [true,"true","on","1",1].includes(data["periodActivity_" + key]));
    Object.assign(rules, narrativeRules({activities:rules.activities, required:data.periodRequired,
      excluded:data.periodExcluded, limit:data.periodLimit, interruption:data.periodInterruption}));
  }
  for (const key of ["periodRules","periodRequired","periodExcluded","periodLimit","periodInterruption",
    ...ACTIVITIES.map(k=>"periodActivity_"+k)]) delete data[key];
  for (const key of ["periodFrequency","periodUnit","periodRecovery","periodAmount"]) delete data[key];

  if (mode !== "periodic" && !previous) return {};
  let changed = true;
  if (mode === "periodic") {
    if (rules.required.some(tag=>rules.excluded.includes(tag))) return {error:"Contradiction"};
    if (!Number.isSafeInteger(rules.limit) || rules.limit < 0) return {error:"InvalidLimit"};
    const useRules = rules.activities.length || rules.required.length || rules.excluded.length ||
      rules.limit || rules.interruption !== "pause";
    const seconds = frequency * unit;
    if (!units.includes(unit) || !Number.isSafeInteger(seconds) || seconds <= 0
        || !Number.isSafeInteger(frequency) || !["hp","fp",""].includes(recovery)
        || (recovery && (!Number.isSafeInteger(amount) || amount <= 0))) return { error: "Invalid" };
    if (recovery && (effects.length || String(data["system.when"] ?? item.system.when ?? "").trim()))
      return { error: "Conflict" };
    changed = !previous || seconds !== view.seconds || recovery !== view.recovery
      || JSON.stringify(rules) !== JSON.stringify(narrativeRules(previous?.rules))
      || Boolean(recovery && amount !== view.amount)
      || triggerSignature(item.system) !== triggerSignature({
        when:data["system.when"] ?? item.system.when, effects
      });
    data["system.bindingMode"] = "conditional";
    data["flags.gum.periodic"] = {
      seconds, unit, recovery: recovery || null, amount: recovery ? amount : 1,
      ...(useRules || previous?.rules ? {rules:useRules ? rules : null} : {}),
      revision: changed ? newRevision() : (previous.revision ?? "")
    };
  } else {
    data["flags.gum.-=periodic"] = null;
  }
  if (changed && view.pending) return { error: "Pending" };
  return { reset: changed && (view.remainder > 0 || view.occurrences > 0) };
}
