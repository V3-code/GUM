import { DURATION_UNITS, calendarDay, advanceClock, AUTO_LIMIT, recoveryChange, clockSeconds, validTime, unseenTime } from "./temporal-clock.mjs";
import { narrativeContext, narrativeRules, matchesNarrative, appendContext, preserveLegacyTimes } from "./narrative-time.mjs";

export function passageSeconds(parts) {
  const values = Object.keys(DURATION_UNITS).map(key => Number(parts[key] ?? 0));
  if (!values.every(n => Number.isSafeInteger(n) && n >= 0)) return 0;
  const total = Object.values(DURATION_UNITS).reduce((sum,unit,i)=>sum+unit*values[i],0);
  return Number.isSafeInteger(total) ? total : 0;
}

// Allocate the unprocessed time of each actor/resource to the fastest eligible
// source first. A limited source releases the tail of its window at exhaustion.
// Times are offsets from the end of the passage, so a previously credited
// horizon can shorten a window without moving the other sources' clocks.
export function chooseRecoveries(entries, context, worldTime, delta, local = false) {
  const groups = new Map();
  const credits = new Map();
  for (const row of entries) {
    const {item,actor,state} = row;
    const {recovery,amount = 1,seconds,rules} = item.flags.gum.periodic;
    if (!recovery || item.equipmentOrigin?.stacking !== "best" || item.flags.gum.manual_override
        || !Number.isSafeInteger(seconds) || seconds < 1 || !Number.isSafeInteger(amount) || amount < 1
        || !matchesNarrative(rules, context)) continue;
    const available = rules?.limit > 0 ? rules.limit - (state?.occurrences ?? 0) : Infinity;
    if (available <= 0) continue;
    const span = local ? clockSeconds(delta) : unseenTime(state, worldTime, delta);
    if (!(span > 0)) continue;
    const key = actor.uuid + ":" + recovery;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ row, span, rate:amount / seconds,
      capacity:Math.min(span, clockSeconds(available * seconds - (state?.remainder ?? 0))) });
  }
  for (const sources of groups.values()) {
    if (sources.length === 1) continue;
    sources.sort((a,b) => b.rate - a.rate || (a.row.item.id === b.row.item.id ? 0 : a.row.item.id < b.row.item.id ? -1 : 1));
    let free = [[-sources.reduce((max,s) => Math.max(max,s.span), 0), 0]];
    for (const {row,span,capacity} of sources) {
      let credit = 0;
      const remaining = [];
      for (const [start,end] of free) {
        const from = Math.max(start, -span);
        if (from >= end || credit >= capacity) {
          remaining.push([start,end]);
          continue;
        }
        if (start < from) remaining.push([start,from]);
        const to = Math.min(end, clockSeconds(from + (capacity - credit)));
        credit = clockSeconds(credit + (to - from));
        if (to < end) remaining.push([to,end]);
      }
      credits.set(row, credit);
      free = remaining;
    }
  }
  return entries.map(row => credits.has(row)
    ? {...row, credit:credits.get(row), suppressed:credits.get(row) === 0} : row);
}

export function projectInterval({ actor, item, state, suppressed, credit }, worldTime, delta, input) {
  const { seconds, revision = "", rules, recovery } = item.flags.gum.periodic;
  const context = narrativeContext(input);
  const disabled = !!item.flags.gum.manual_override || suppressed;
  const matched = matchesNarrative(rules, context);
  const paused = disabled || (!matched && rules?.interruption !== "continue");
  const next = advanceClock(state, { seconds, worldTime, delta, paused, credit });
  if (!next) return null;
  const before = state?.pending ?? 0;
  if (!matched && !disabled) {
    if (rules?.interruption === "reset") next.remainder = 0;
    next.pending = before;
  }
  if (Number.isSafeInteger(rules?.limit) && rules.limit > 0) {
    const used = state?.occurrences ?? 0;
    const available = Math.max(0, rules.limit - used);
    next.pending = before + Math.min(available, next.pending - before);
    next.occurrences = used + (next.pending - before);
    if (next.occurrences >= rules.limit) next.remainder = 0;
  }
  if (!recovery) {
    preserveLegacyTimes(state,next);
    if (next.pending > before) {
      // Compute from the uncovered start: reaching a limit can zero the final
      // remainder even when the last occurrence was far before the end.
      const start = Math.max(clockSeconds(worldTime-delta),state?.through ?? -Infinity);
      const first = clockSeconds(start + (seconds - (state?.remainder ?? 0)));
      next.batches = appendContext(next,before,context,first);
    }
  }
  return { ...next, owner: actor.uuid, revision, interrupted: next.interrupted ?? false };
}

// Target dates are offsets from the world's current day, never the host's timezone.
export function clockParts(now, days = {}) {
  const { hoursPerDay, minutesPerHour, secondsPerMinute } = calendarDay(days);
  const hour = minutesPerHour * secondsPerMinute;
  const day = hoursPerDay * hour;
  const within = clockSeconds(((clockSeconds(now) % day) + day) % day);
  return { day, within, hours: Math.floor(within / hour),
    minutes: Math.floor(within % hour / secondsPerMinute), seconds: clockSeconds(within % secondsPerMinute) };
}

export function targetDelta(now, target, days = {}) {
  const { hoursPerDay, minutesPerHour, secondsPerMinute } = calendarDay(days);
  const { offset, hours, minutes, seconds } = target;
  if (!validTime(now) || ![offset,hours,minutes,seconds].every(Number.isSafeInteger)
      || hours < 0 || hours >= hoursPerDay || minutes < 0 || minutes >= minutesPerHour
      || seconds < 0 || seconds >= secondsPerMinute) return null;
  const { day, within } = clockParts(now, days);
  const delta = offset * day + (hours * minutesPerHour + minutes) * secondsPerMinute + seconds - within;
  return validTime(delta) && validTime(now + delta) ? clockSeconds(delta) : null;
}

// Clock corrections skip processing while retaining partial intervals, pending batches
// and any later horizon already reached by individual advances.
function planCorrection(entries, now, delta) {
  const through = clockSeconds(Math.max(now, now + delta));
  const rows = [];
  const signature = ["clock", now, delta];
  let pendingConditions = 0;
  for (const entry of entries) {
    const {actor, item, state} = entry;
    const {seconds, revision = ""} = item.flags.gum.periodic;
    if (state?.pending) pendingConditions++;
    signature.push([actor.uuid, item.id, seconds, revision, state]);
    if (state && state.through >= through) continue;
    const next = { owner:actor.uuid, seconds, revision, remainder:0, pending:0,
      interrupted:false, ...state, through };
    if (!item.flags.gum.periodic.recovery) preserveLegacyTimes(state,next);
    rows.push({ ...entry, next });
  }
  return { rows, groups:[], pendingConditions, total:0, large:true, clockOnly:true,
    signature:JSON.stringify(signature) };
}

// Project only declarative data. Never evaluate when, roll dice or run linked effects in a preview.
export function planPassage(entries, now, { delta, selected = null, context: input, clockOnly = false }, actors = []) {
  if (!validTime(now) || !validTime(delta) || !clockSeconds(delta) ||
      (delta < 0 && !clockOnly) || (clockOnly && selected !== null) ||
      !validTime(now + delta)) throw new RangeError("Invalid time passage");
  if (clockOnly) return planCorrection(entries, now, delta);
  const rows = [], groups = new Map();
  let total = 0, automatic = 0, pending = 0;
  const selection = selected === null ? null : new Set(selected);
  const context = narrativeContext(input);
  const circumstances = new Set();
  let pendingConditions = 0;
  const signature = [now, delta, selected, context];
  for (const entry of chooseRecoveries(entries,context,now + delta,delta,!!selection)) {
    const { actor, item, state } = entry;
    if (state?.pending) pendingConditions++;
    if (selection && !selection.has(actor.uuid)) continue;
    const end = (selection ? Math.max(now, state?.through ?? now) : now) + delta;
    if (!validTime(end)) throw new RangeError("Invalid time horizon");
    const next = projectInterval(entry, end, delta, context);
    const { recovery, amount = 1, seconds, rules } = item.flags.gum.periodic;
    const before = state?.pending ?? 0;
    const count = next ? next.pending - before : 0;
    const paused = !!item.flags.gum.manual_override || !!entry.suppressed;
    total += count;
    pending += before;
    if (!before) automatic += count;
    if (!Number.isSafeInteger(total)) throw new RangeError("Invalid interval count");
    const group = groups.get(actor.uuid) ?? { uuid: actor.uuid, name: actor.name, img: actor.img, lines: [], pools: {} };
    groups.set(actor.uuid, group);
    const line = { name: item.equipmentOrigin ? item.name + " · " + item.equipmentOrigin.gearName : item.name, count, before, paused, covered: !next, seconds,
      remainder: next?.remainder ?? state?.remainder ?? 0, recovery, end };
    const normalized = narrativeRules(rules);
    for (const tag of [...normalized.required, ...normalized.excluded]) circumstances.add(tag);
    if (!matchesNarrative(rules,context)) {
      line.unmet = normalized.interruption;
      line.activities = normalized.activities.includes(context.activity) ? [] : normalized.activities;
      line.missing = normalized.required.filter(tag=>!context.tags.includes(tag));
      line.blocked = normalized.excluded.filter(tag=>context.tags.includes(tag));
    }
    if (rules?.limit) line.remaining = Math.max(0,rules.limit - (next?.occurrences ?? state?.occurrences ?? 0));
    if (count && recovery && !before) {
      if (!["hp","fp"].includes(recovery)) throw new Error("Invalid periodic recovery");
      const pool = actor.system.attributes[recovery];
      const current = group.pools[recovery] ??= { value: pool.value, final: pool.final };
      line.from = current.value;
      line.gain = recoveryChange(current, count, amount);
      current.value += line.gain;
      line.to = current.value;
    }
    group.lines.push(line);
    signature.push([actor.uuid, item.id, item.flags.gum.periodic, item.system.when, item.system.effects,
      state, line, group.name]);
    if (next) rows.push({ ...entry, next });
  }
  // Duration boundaries are informative: expiration is managed by Foundry, modules
  // and the combat lifecycle. Never delete an ActiveEffect from a preview.
  if (!selection) for (const actor of actors) {
    for (const effect of actor.effects ?? []) {
      const { seconds, startTime } = effect.duration ?? {};
      if (effect.disabled || effect.isSuppressed || !Number.isFinite(startTime)
          || !Number.isFinite(seconds) || seconds <= 0) continue;
      const end = startTime + seconds;
      if (end <= now || end > now + delta) continue;
      const group = groups.get(actor.uuid) ?? { uuid: actor.uuid, name: actor.name, lines: [], pools: {} };
      groups.set(actor.uuid, group);
      group.lines.push({ name: effect.name, expires: true });
      signature.push([actor.uuid, effect.id, effect.name, end]);
    }
  }
  return { rows, pendingConditions, circumstances:[...circumstances].sort(), groups: [...groups.values()], total, pending, review: automatic > AUTO_LIMIT,
    large: total > AUTO_LIMIT || delta >= DURATION_UNITS.days, signature: JSON.stringify(signature) };
}
