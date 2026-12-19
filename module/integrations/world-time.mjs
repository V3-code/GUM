import { buildWorldTimeConditionEvent } from "../utils/condition-event-data.mjs";
import { narrativeContext } from "../utils/narrative-time.mjs";
import { matchesWorldOperation, validTime } from "../utils/temporal-clock.mjs";

// The sender of a time update is not necessarily the client responsible for
// applying effects. Use the same live authority for combat and both time paths.
export function primaryGM(users) {
  const active = users?.activeGM;
  if (active?.active && active.isGM) return active;
  return Array.from(users ?? []).filter(user=>user.active && user.isGM)
    .sort((a,b)=>a.id.localeCompare(b.id))[0] ?? null;
}

export function createWorldTimeHandler({authority,service,legacy,time,randomId}) {
  let last;
  return async function onWorldTime(worldTime,delta,options) {
    if (!authority()) { last = null; return; }
    if (!validTime(worldTime) || !validTime(delta) || !validTime(worldTime-delta)) return;
    // Some clock integrations forward the same notification twice. A real
    // rewind changes the pair and must not suppress a subsequent advance.
    if (delta && last?.end === worldTime && last.delta === delta) return;
    last = {end:worldTime,delta};
    const job = service.correction(options?.gumTemporalId) ?? service.unfinished();
    const matches = matchesWorldOperation(job,worldTime,delta,options?.gumTemporalId);
    // An unrelated module option cannot silence processing. Some modules
    // strip custom options; the persisted endpoints still identify our job.
    if (matches && job.kind === "clock") return;
    const clock = time();
    let components = null;
    try {
      components = clock.worldTime === worldTime ? clock.components
        : clock.calendar?.timeToComponents?.(worldTime);
    } catch (error) {
      console.warn("GUM | World clock components unavailable",error);
    }
    const event = buildWorldTimeConditionEvent({eventId:randomId(),worldTime,delta,components});
    event.operationId = matches ? job.id : options?.gumTemporalId;
    event.context = narrativeContext(matches ? job.context : options?.gumNarrative);
    const prior = Promise.resolve().then(()=>authority() && legacy(event))
      .catch(error=>console.warn("GUM | World condition dispatch failed",error));
    await Promise.all([prior,service.advance(event,prior)]);
  };
}
