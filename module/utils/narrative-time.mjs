import { clockSeconds } from "./temporal-clock.mjs";
import { buildWorldTimeConditionEvent } from "./condition-event-data.mjs";

export const ACTIVITIES = ["common", "rest", "sleep", "travel", "strenuous", "custom"];

export function tags(value) {
  const words = Array.isArray(value) ? value : String(value ?? "").split(/[,;\n]/);
  return [...new Set(words.map(word => String(word).normalize("NFC").trim().toLowerCase().replace(/\s+/g," ")).filter(Boolean))].sort();
}

export function narrativeContext(input) {
  return { activity: ACTIVITIES.includes(input?.activity) ? input.activity : "common", tags: tags(input?.tags) };
}

export function narrativeRules(input) {
  return {
    activities: ACTIVITIES.filter(key => input?.activities?.includes(key)),
    required: tags(input?.required), excluded: tags(input?.excluded),
    interruption: ["reset","continue"].includes(input?.interruption) ? input.interruption : "pause",
    limit: Number(input?.limit ?? 0)
  };
}

export function matchesNarrative(rules, context) {
  if (!rules) return true;
  const { activity, tags: present } = narrativeContext(context);
  const { activities, required, excluded } = narrativeRules(rules);
  return (!activities.length || activities.includes(activity))
    && required.every(tag => present.includes(tag)) && !excluded.some(tag => present.includes(tag));
}

// Pre-T4 clocks only have the last processed horizon. Pin that fallback before
// another advancement or clock correction changes it. Never invent a schedule.
export function preserveLegacyTimes(previous, next) {
  if (!previous?.pending) return next;
  const batches = previous.batches?.length ? previous.batches
    : [{count:previous.pending, context:narrativeContext()}];
  if (batches.some(b=>!Number.isFinite(b.first) && !Number.isFinite(b.fallbackTime))) {
    next.batches = batches.map(b=>Number.isFinite(b.first) || Number.isFinite(b.fallbackTime)
      ? b : {...b, fallbackTime:previous.through});
  }
  return next;
}

// Only adjacent ticks with the same narrative can share a range. A pause,
// correction or skipped interval must not be compressed out of the timeline.
export function appendContext(state, previousCount, context, first) {
  const batches = [...(state.batches ?? [])];
  const count = state.pending - previousCount;
  const last = batches.at(-1);
  if (Number.isFinite(last?.first) && clockSeconds(last.first + last.count * state.seconds) === first
      && JSON.stringify(last.context) === JSON.stringify(context)) {
    batches[batches.length-1] = {...last,count:last.count + count};
  } else batches.push({count,context,first});
  return batches;
}

export function periodicEvent(state,item,eventId,calendar) {
  const batch = state.batches?.[0];
  const timeKnown = Number.isFinite(batch?.first);
  const worldTime = timeKnown ? batch.first : batch?.fallbackTime ?? state.through;
  const components = calendar?.timeToComponents?.(worldTime) ?? null;
  return {
    ...buildWorldTimeConditionEvent({eventId,worldTime,delta:state.seconds,components}),
    previousWorldTime:clockSeconds(worldTime-state.seconds),
    reason:"periodicInterval", intervalSeconds:state.seconds, timeKnown,
    context:narrativeContext(batch?.context), periodicItemId:item.id,
    conditionUuid:item.uuid ?? null,
    equipmentOrigin:item.equipmentOrigin ? {...item.equipmentOrigin} : null
  };
}

export function consumePending(state, count) {
  const next = { ...state, pending:state.pending - count, interrupted:false };
  if (state.batches?.length) {
    const batches = [];
    for (const batch of state.batches) {
      const used = Math.min(count, batch.count);
      count -= used;
      if (batch.count > used) {
        const rest = {...batch,count:batch.count-used};
        if (used && Number.isFinite(batch.first)) rest.first = clockSeconds(batch.first + used * state.seconds);
        batches.push(rest);
      }
    }
    next.batches = batches;
  }
  return next;
}
