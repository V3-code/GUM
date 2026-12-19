import { DURATION_UNITS } from "./temporal-clock.mjs";
import { clockFor, periodicView } from "./periodic-condition.mjs";

export function intervalLabel(seconds, lang = game.i18n.lang) {
  const parts = [];
  for (const [unit, suffix] of [[DURATION_UNITS.days,"d"],[DURATION_UNITS.hours,"h"],[DURATION_UNITS.minutes,"min"],[1,"s"]]) {
    const value = unit === 1 ? seconds : Math.floor(seconds / unit);
    seconds %= unit;
    if (value) parts.push(value.toLocaleString(lang, {maximumFractionDigits:6}) + " " + suffix);
  }
  return parts.join(" ") || "0 s";
}

export function temporalIndicator(item, i18n = game.i18n) {
  if (!item.flags?.gum?.periodic || item.system?.bindingMode === "status-link") return null;
  const period = periodicView(item);
  const state = clockFor(item.parent, item);
  const t = (key, data = {}) => i18n.format("GUM." + key, data);
  const number = n => n.toLocaleString(i18n.lang);
  const time = n => intervalLabel(n, i18n.lang);
  const interval = time(period.seconds);
  const recovery = period.recovery && number(period.amount) + " " + t(period.recovery === "hp" ? "Passage.HP" : "Passage.FP");
  const label = recovery ? "+" + recovery + " / " + interval : interval;
  const details = [
    (recovery || t("Period.Linked")) + " · " + t("Period.Every") + " " + interval,
    t("Period.Progress", {elapsed:time(period.remainder),total:interval})
  ];
  const activities = period.activities.filter(a => a.checked).map(a => i18n.localize(a.label));
  if (activities.length) details.push(t("Narrative.Activity") + " · " + activities.join(", "));
  if (period.required) details.push(t("Narrative.Required") + " · " + period.required);
  if (period.excluded) details.push(t("Narrative.Excluded") + " · " + period.excluded);
  if (activities.length || period.required || period.excluded)
    details.push(t("Narrative.Interrupt") + " · " + t("Narrative." + {pause:"Pause",reset:"Reset",continue:"Continue"}[period.interruption]));
  if (period.occurrenceLimit) details.push(t("Narrative.Used", {
    used:number(period.occurrences), total:number(period.occurrenceLimit)
  }));
  const exhausted = period.occurrenceLimit > 0 && period.occurrences >= period.occurrenceLimit;
  const paused = !!item.flags.gum.manual_override;
  if (exhausted) details.push(t("Passage.Exhausted"));
  if (paused) details.push(t("Passage.Paused"));
  if (period.pending) details.push(t("Period.Due", {count:number(period.pending)}));
  if (state?.interrupted) details.push(t("Time.Interrupted"));
  const status = state?.interrupted ? "interrupted" : period.pending ? "pending"
    : paused ? "paused" : exhausted ? "exhausted" : "active";
  return { label, status, pending:period.pending ? number(period.pending) : "", hint:details.join("\n"),
    icon:{active:"fa-clock",paused:"fa-pause",exhausted:"fa-hourglass-end",
      pending:"fa-clock-rotate-left",interrupted:"fa-triangle-exclamation"}[status] };
}

export function pendingBadge(rows, i18n = game.i18n) {
  if (!rows.length) return null;
  const count = rows.length.toLocaleString(i18n.lang);
  const total = rows.reduce((sum, row) => sum + row.state.pending, 0).toLocaleString(i18n.lang);
  return {
    text:rows.length > 99 ? "99+" : count,
    hint:i18n.format("GUM.Time.PendingBadge", {count, total})
  };
}
