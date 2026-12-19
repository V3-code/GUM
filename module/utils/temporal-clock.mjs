// GURPS intervals stay absolute, even when the world's civil day is shorter.
export const DURATION_UNITS = Object.freeze({days:86400,hours:3600,minutes:60,seconds:1});

const standardDay = Object.freeze({hoursPerDay:24,minutesPerHour:60,secondsPerMinute:60});
export function calendarDay(days) {
  const result = {};
  let total = 1;
  for (const key of Object.keys(standardDay)) {
    const value = days?.[key] ?? standardDay[key];
    if (!Number.isSafeInteger(value) || value < 1) return standardDay;
    total *= value;
    if (!Number.isSafeInteger(total)) return standardDay;
    result[key] = value;
  }
  return result;
}

// Configured periods are whole seconds. External clocks can advance fractionally.
// Keep persisted timestamps in seconds, including existing integer counters.
export const validTime = n => Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER;
export const clockSeconds = n => !Number.isFinite(n) || Number.isInteger(n) ? n : Math.trunc(n) + Math.round((n % 1) * 1e6) / 1e6;

// The hook and journal must agree even when an integration rounds the
// world clock or drops the optional operation ID.
export function sameInstant(a,b) {
  return validTime(a) && validTime(b) && clockSeconds(a) === clockSeconds(b);
}

export function matchesWorldOperation(job, end, delta, id) {
  return !!job && (job.kind === "clock" || job.kind === "world")
    && (!id || id === job.id) && sameInstant(job.end,end)
    && validTime(delta) && sameInstant(job.start,end-delta);
}

// Round endpoints, not the individual deltas, so repeated decimal ticks don't drift.
export function unseenTime(state, end, delta) {
  const start = clockSeconds(end - delta);
  return Math.max(0, clockSeconds(clockSeconds(end) - Math.max(start, state?.through ?? start)));
}
export const AUTO_LIMIT = 10;
export const BATCH_LIMIT = 25;

const valid = n => Number.isSafeInteger(n) && n >= 0;

export function advanceClock(previous, { seconds, worldTime, delta, paused = false, credit = Infinity }) {
  if (!Number.isSafeInteger(seconds) || seconds < 1 || !validTime(worldTime)
      || !validTime(delta) || delta <= 0) return null;
  const start = clockSeconds(worldTime - delta);
  if (!validTime(start)) return null;
  const state = previous ?? { through: start, seconds, remainder: 0, pending: 0 };
  if (state.seconds !== seconds || !validTime(state.through)
      || !valid(state.pending) || !validTime(state.remainder) || state.remainder < 0 || state.remainder >= seconds)
    throw new Error("Invalid temporal state or changed interval");
  // A rewind never refunds ticks. Count only the previously unseen part of a jump.
  const through = clockSeconds(worldTime);
  if (through <= state.through) return null;
  const elapsed = paused ? 0 : Math.min(credit, unseenTime(state, worldTime, delta));
  const total = clockSeconds(state.remainder + elapsed);
  const pending = state.pending + Math.floor(total / seconds);
  if (!validTime(total) || total < 0 || !valid(pending)) throw new RangeError("Temporal interval overflow");
  return { ...state, through, remainder: clockSeconds(total % seconds), pending };
}

export function recoveryChange(pool, count, amount) {
  if (!valid(count) || !valid(amount) || !amount || !Number.isSafeInteger(pool?.value)
      || !Number.isSafeInteger(pool?.final)) throw new Error("Invalid recovery");
  return Math.max(0, Math.min(pool.final - pool.value, count * amount));
}

// A single writer per world serializes clock hooks and GM decisions, even after a failed write.
export function serialQueue() {
  let tail = Promise.resolve();
  return task => {
    const result = tail.then(task);
    tail = result.catch(() => {});
    return result;
  };
}
