import { memoryJournal, clockVersion, operation, identity } from "./temporal-journal.mjs";
import { queueRegionOperation } from "../integrations/region-event-policy.mjs";
import { binding, compatible, pendingRows, pendingSource, reviewKey, sameReview } from "../utils/temporal-pending.mjs";
import { promptTimeReview } from "../apps/time-review-dialog.mjs";
import { pendingReview } from "../utils/time-review.mjs";
import { matchesWorldOperation, sameInstant, recoveryChange, serialQueue, AUTO_LIMIT, BATCH_LIMIT } from "../utils/temporal-clock.mjs";
import { planPassage, projectInterval, chooseRecoveries } from "../utils/time-passage.mjs";
import { consumePending, narrativeContext, periodicEvent, preserveLegacyTimes } from "../utils/narrative-time.mjs";
import { isActorContextAvailable } from "../utils/condition-actor-context.mjs";
import { clockFor as read } from "../utils/periodic-condition.mjs";
import { inheritedConditions, equipmentConditionGrants } from "../utils/equipment-conditions.mjs";

const config = item => item.flags?.gum?.periodic;
const key = item => "flags.gum.temporal." + item.id;
const disabled = item => Boolean(item.flags?.gum?.manual_override);
const eligible = item => item.type === "condition" && config(item) && item.system.bindingMode !== "status-link";
const label = (name, data = {}) => game.i18n.format("GUM.Time." + name, data);
const report = error => {
  console.error("GUM | Temporal", error);
  ui.notifications.error(label("Error"));
};

export function createTemporalService({ authority, actors, candidates = actors, pulse, prompt = promptTimeReview, journal = memoryJournal() }) {
  const enqueue = serialQueue();
  let reviewing = false;
  const worldHooks = new Map();
  // Only the notification has a deadline. Once received, effects and actor
  // updates may take as long as necessary without inviting a second attempt.
  const hookWaitMs = 1500;
  // Calendar callbacks can finish after the clock-only journal entry is gone.
  // Retain only the last few endpoints, never the actors or effects.
  const corrections = new Map();
  const correction = id=>corrections.get(id);
  const unfinished = () => authority() ? journal.read()[0] ?? null : null;

  async function saveJobs(jobs) {
    if (!authority()) throw new Error("Temporal authority lost");
    await journal.write(jobs);
    if (!authority() || (journal.read()[0]?.id ?? null) !== (jobs[0]?.id ?? null))
      throw new Error("Temporal journal changed");
  }

  async function commit(actor,items,updates,touched = null) {
    if (!authority() || !isActorContextAvailable(actor)) throw new Error("Temporal authority lost");
    if (!Array.isArray(items)) items = [items];
    if (!items.length) return;
    const clocks = items.map(({id})=>({id,version:clockVersion(actor.flags?.gum?.temporal?.[id])}));
    const changed = ["hp","fp"].filter(r=>Object.hasOwn(updates,"system.attributes."+r+".value"));
    const pools = (touched ?? changed)
      .map(resource=>{
        const {value,final} = actor.system.attributes[resource];
        return {resource,value,final};
      });
    const result = await actor.update(updates,{gumClockOnly:!changed.length,gumTemporalGuard:{clocks,pools}});
    if (result === false || result === null) throw new Error("Temporal update refused");
    for (const item of items) {
      const actual = actor.flags?.gum?.temporal?.[item.id];
      const expected = updates[key(item)];
      if (expected ? !actual || ["operationId","through","pending","interrupted","remainder"].some(k=>actual[k] !== expected[k])
          : actual != null) throw new Error("Temporal update was not committed");
    }
  }

  function savedState(item,state) {
    return {...state,pendingSource:state.pending ? state.pendingSource ?? pendingSource(item) : null};
  }

  // Coalesce only adjacent, compatible rows. An arbitrary pulse can observe
  // or change the resource pool, equipment and subsequent conditions.
  function* groups(rows,kind) {
    let group;
    for (const row of rows) {
      const mode = kind(row);
      if (!group || !mode || group.actor !== row.actor || group.mode !== mode) {
        if (group) yield group;
        group = {actor:row.actor,mode,rows:[]};
      }
      group.rows.push(row);
    }
    if (group) yield group;
  }

  function activeItems(actor) {
    return [...(actor.items ?? []), ...inheritedConditions(actor, {temporal:true})].filter(eligible);
  }

  function entries(roster = candidates()) {
    const rows = [];
    for (const actor of new Set(roster)) {
      if (!isActorContextAvailable(actor)) continue;
      for (const item of activeItems(actor)) {
        const raw = actor.flags?.gum?.temporal?.[item.id];
        // Never overwrite an unresolved clock with a different definition.
        if (raw?.owner === actor.uuid && raw.pending && !compatible(actor,item,raw)) continue;
        rows.push({ actor, item, state: read(actor, item), signature:binding(item) });
      }
    }
    return rows;
  }

  function currentItem(actor, item, signature) {
    const live = item.equipmentOrigin
      ? inheritedConditions(actor,{temporal:true}).find(i=>i.id === item.id)
      : actor.items.get(item.id);
    return live && eligible(live) && binding(live) === signature ? live : null;
  }

  async function store(actor, item, state, changes = {}, signature = state.pendingSource?.signature ?? binding(item)) {
    if (!authority() || !isActorContextAvailable(actor) || !currentItem(actor,item,signature))
      throw new Error("Temporal context lost");
    const next = savedState(item,state);
    await commit(actor,item,{ [key(item)]: next, ...changes });
    return next;
  }

  function snapshot(row) {
    return {...row,state:{...row.state},key:reviewKey(row),
      reviewRecovery:config(row.item)?.recovery ?? null, reviewPaused:disabled(row.item),
      simple:!!config(row.item)?.recovery,version:clockVersion(row.state)};
  }

  // Read sources once inside the actor queue. Use a running pool for each
  // resource so several grants cannot spend the same remaining capacity.
  async function settleBatch(actor,rows,manual,automatic=false) {
    return queueRegionOperation(actor,async ()=>{
      if (!authority() || !isActorContextAvailable(actor)) throw new Error("Temporal context lost");
      const live = new Map(pendingRows(actor,activeItems(actor)).map(row=>[row.item.id,row]));
      const updates = {}, items = [], pools = new Map();
      for (const row of rows) {
        const current = live.get(row.item.id);
        if (!sameReview(row,current) || current.problem || (automatic && row.version !== clockVersion(current.state))) {
          if (automatic) throw new Error("Recovery changed");
          ui.notifications.warn(label("Stale"));
          continue;
        }
        const {item,state} = current;
        const count = row.state.pending;
        if (!manual) {
          if (disabled(item) || state.interrupted) continue;
          const {recovery,amount=1} = config(item);
          if (!["hp","fp"].includes(recovery) || String(item.system.when ?? "").trim()
              || Object.keys(item.system.effects ?? {}).length) throw new Error("Invalid unconditional recovery");
          const source = actor.system.attributes[recovery];
          const pool = pools.get(recovery) ?? {value:source.value,final:source.final};
          pool.value += recoveryChange(pool,count,amount);
          pools.set(recovery,pool);
          if (pool.value !== source.value) updates["system.attributes."+recovery+".value"] = pool.value;
        }
        updates[key(item)] = savedState(item,consumePending(state,count));
        items.push(item);
      }
      await commit(actor,items,updates,[...pools.keys()]);
    });
  }

  async function runPulse({actor,item,state},count) {
    if (!authority() || disabled(item) || !count) return;
    const {seconds,recovery} = config(item);
    if (recovery || seconds !== state.seconds || state.interrupted || count > state.pending) return;
    // Reserve each non-idempotent pulse before side effects. Never retry an uncertain effect automatically.
    for (let i = 0; i < Math.min(count, BATCH_LIMIT); i++) {
      if (disabled(item) || !authority() || !currentItem(actor,item,state.pendingSource?.signature ?? binding(item))) break;
      // Calendar conversion is read-only. If it fails, no effect was started.
      const event = periodicEvent(state,item,foundry.utils.randomID(),game.time?.calendar);
      const reserved = { ...state, interrupted: true };
      const saved = await store(actor, item, reserved);
      if (!currentItem(actor,item,saved.pendingSource.signature)) throw new Error("Periodic source changed");
      if (!authority() || !await pulse(actor, event)) throw new Error("Periodic pulse interrupted");
      state = consumePending(saved, 1);
      await store(actor, item, state);
    }
  }

  async function settleProtected(row, action) {
    const {actor,item,state,problem} = row;
    if (!authority() || !problem || !["recover","manual","discard"].includes(action)) return;
    const changes = {};
    if (action === "recover") {
      const {recovery,amount} = state.pendingSource ?? {};
      if (state.interrupted || !["hp","fp"].includes(recovery)) return;
      const pool = actor.system.attributes[recovery];
      const gain = recoveryChange(pool,state.pending,amount);
      if (gain) changes["system.attributes." + recovery + ".value"] = pool.value + gain;
    }
    if (problem === "Removed" || problem === "Changed") changes["flags.gum.temporal.-="+item.id] = null;
    else changes[key(item)] = {...consumePending(state,state.pending),pendingSource:null};
    await commit(actor,item,changes);
  }

  async function review() {
    if (reviewing || !authority()) return;
    if (unfinished()) return ui.notifications.warn(label("Incomplete"));
    reviewing = true;
    try {
      const rows = await enqueue(() => pending().map((row,index)=>({...snapshot(row),index})));
      if (!rows.length) return ui.notifications.info(label("Empty"));
      const decision = await prompt(rows);
      if (!decision || !authority()) {
        if (authority()) ui.notifications.warn(label("Remaining"));
        return;
      }
      await enqueue(async () => {
        if (unfinished()) return ui.notifications.warn(label("Incomplete"));
        const {actions} = pendingReview(rows,decision);
        const roster = new Map(Array.from(actors(),actor=>[actor.uuid,actor]));
        const selected = rows.map((row,i)=>({...row,...actions[i]}))
          .filter(row=>row.action !== "keep" && (row.action !== "apply" || row.next));
        const mode = row=>!row.problem && (row.action === "manual" ? "manual" : row.action === "apply" && row.simple && "recover");
        for (const group of groups(selected,mode)) {
          const actor = roster.get(group.actor.uuid);
          if (!actor || !isActorContextAvailable(actor)) {
            ui.notifications.warn(label("Stale"));
            continue;
          }
          if (group.mode) {
            await settleBatch(actor,group.rows,group.mode === "manual");
            continue;
          }
          const row = group.rows[0];
          const current = pendingRows(actor,activeItems(actor)).find(r=>r.item.id === row.item.id);
          if (!sameReview(row,current)) {
            ui.notifications.warn(label("Stale"));
            continue;
          }
          if (current.problem) {
            await queueRegionOperation(actor,async () => {
              const fresh = pendingRows(actor,activeItems(actor)).find(r=>r.item.id === row.item.id);
              if (sameReview(row,fresh) && fresh.state.pending === row.state.pending)
                await settleProtected(fresh,row.action);
              else ui.notifications.warn(label("Stale"));
            });
          } else if (row.action === "ack") {
            await queueRegionOperation(actor,async ()=>{
              const fresh = pendingRows(actor,activeItems(actor)).find(r=>r.item.id === row.item.id);
              if (!sameReview(row,fresh) || !fresh.state.interrupted || row.version !== clockVersion(fresh.state))
                return ui.notifications.warn(label("Stale"));
              await store(actor,fresh.item,consumePending(fresh.state,1));
            });
          } else if (!current.state.interrupted && !disabled(current.item)) {
            await runPulse(current,row.next);
          }
        }
        if (pending().length) ui.notifications.warn(label("Remaining"));
      });
    } catch (error) { report(error); }
    finally { reviewing = false; }
  }

  function projectWorld(rows,event) {
    return chooseRecoveries(rows,event.context,event.worldTime,event.delta)
      .map(row=>({...row,next:projectInterval(row,event.worldTime,event.delta,event.context)}))
      .filter(row=>row.next);
  }

  // Stage all credits before firing any effects. The operation ID and the
  // credit are committed in one Actor update, even on synthetic Actors.
  async function execute(job,rows,automatic) {
    const due = [];
    const versions = new Map(job.records.map(record=>[record.key,record.before]));
    for (const group of groups(rows,()=>"credit")) {
      if (unfinished()?.id !== job.id) throw new Error("Temporal operation changed");
      const {actor} = group;
      const live = new Map(activeItems(actor).map(item=>[item.id,item]));
      const updates = {}, items = [];
      for (const row of group.rows) {
        const item = live.get(row.item.id);
        if (!item || disabled(item) !== row.wasDisabled || binding(item) !== row.signature
            || clockVersion(read(actor,item)) !== versions.get(identity(row)))
          throw new Error("Temporal plan changed");
        const saved = savedState(item,{...row.next,operationId:job.id});
        updates[key(item)] = saved;
        items.push(item);
        if (automatic && job.kind !== "clock" && saved.pending && !row.state?.pending)
          due.push({actor,item,state:saved,problem:null});
      }
      await commit(actor,items,updates);
    }
    const large = due.reduce((sum,row)=>sum+row.state.pending,0) > AUTO_LIMIT;
    if (automatic && !large) for (const group of groups(due.map(snapshot),row=>row.simple && "recover")) {
      if (unfinished()?.id !== job.id) throw new Error("Temporal operation changed");
      if (group.mode) await settleBatch(group.actor,group.rows,false,true);
      else {
        const row = group.rows[0];
        if (row.version !== clockVersion(read(row.actor,row.item))) throw new Error("Pulse changed");
        await runPulse(row,row.state.pending);
      }
    }
    const jobs = journal.read();
    if (jobs[0]?.id !== job.id) throw new Error("Temporal operation changed");
    await saveJobs(jobs.slice(1));
    if (large && automatic) void review();
  }

  function remaining(job,skipMissing,conflicts = []) {
    const live = new Map(entries().map(row=>[identity(row),row]));
    const rows = [];
    for (const record of job.records) {
      const row = live.get(record.key);
      if (!job.queued && row?.state?.operationId === job.id) continue;
      if (!row || row.signature !== record.signature || disabled(row.item) !== record.disabled
          || (!job.queued && record.before !== clockVersion(row.state))) {
        conflicts.push(record.key);
        if (skipMissing) continue;
        return null;
      }
      if (job.queued) { rows.push(row); continue; }
      const {through,credit,suppressed} = record;
      const next = job.kind === "clock"
        ? {owner:row.actor.uuid,seconds:config(row.item).seconds,revision:config(row.item).revision ?? "",
            pending:0,remainder:0,interrupted:false,...row.state,through}
        : projectInterval({...row,credit,suppressed},through,job.delta,job.context);
      if (job.kind === "clock" && !config(row.item).recovery) preserveLegacyTimes(row.state,next);
      if (next) rows.push({...row,next,wasDisabled:record.disabled});
    }
    return rows;
  }

  async function continueJob(job,automatic=false,skipMissing=false) {
    const rows = remaining(job,skipMissing);
    if (!rows) return "Conflict";
    if (job.queued) {
      // Freeze the replay plan before the first write, so another disconnect
      // cannot shift the allocation between competing equipment sources.
      const event = {worldTime:job.end,delta:job.delta,context:job.context};
      const plan = projectWorld(rows,event);
      const frozen = {...operation(plan,event,"external"),id:job.id};
      await saveJobs([frozen,...journal.read().slice(1)]);
      return continueJob(frozen,false);
    }
    await execute(job,rows,automatic);
    return "Applied";
  }

  function recovery() {
    const job = unfinished();
    if (!job) return null;
    const conflicts = [];
    const rows = remaining(job,true,conflicts);
    const roster = conflicts.length ? new Map(Array.from(actors(),actor=>[actor.uuid,actor])) : null;
    const uncertain = ["world","clock"].includes(job.kind) && sameInstant(game.time.worldTime,job.start);
    return {
      recorded:job.records.length-rows.length-conflicts.length, queued:journal.read().length-1,
      id:job.id, count:job.records.length, left:rows.length, conflicts:conflicts.length, uncertain,
      details:conflicts.map(key=>{
        const [uuid,id] = JSON.parse(key);
        const actor = roster.get(uuid);
        const source = actor?.flags?.gum?.temporal?.[id]?.pendingSource;
        return [actor?.name || uuid, source?.gearName, source?.name || actor?.items.get(id)?.name || id]
          .filter(Boolean).join(" · ");
      }),
      check:clockVersion([job.id,uncertain,conflicts,rows.map(identity)])
    };
  }

  function recover(id,action="resume",check=null) {
    return enqueue(async()=>{
      if (!authority() || reviewing) return "Busy";
      const job = unfinished();
      if (!job || job.id !== id) return "Stale";
      const info = recovery();
      if (check && info.check !== check) return "Stale";
      if (action === "cancelClock") {
        if (!["world","clock"].includes(job.kind) || !sameInstant(game.time.worldTime,job.start)) return "Stale";
        await saveJobs(journal.read().slice(1));
      } else {
        if (info.uncertain) return "ClockUncertain";
        if (action === "skipMissing" && !check) return "Conflict";
        const status = await continueJob(job,false,action === "skipMissing");
        if (status !== "Applied") return status;
      }
      return unfinished() ? "Incomplete" : "Recovered";
    });
  }

  function advance(event, prior = Promise.resolve()) {
    if (!authority() || event.phase !== "advance") return Promise.resolve();
    event = {...event,context:narrativeContext(event.context)};
    const task = enqueue(async () => {
      await prior;
      if (!authority()) return;
      const jobs = journal.read();
      const head = jobs[0];
      if (head?.kind === "world" && matchesWorldOperation(head,event.worldTime,event.delta,event.operationId)) {
        if (await continueJob(head,true) !== "Applied") ui.notifications.warn(label("Incomplete"));
        return;
      }
      const rows = entries();
      if (!rows.length) return;
      if (head) {
        if (!jobs.some(job=>sameInstant(job.end,event.worldTime) && job.kind !== "local"))
          await saveJobs([...jobs,operation(rows,event,"external",true)]);
        return;
      }
      const plan = projectWorld(rows,event);
      if (!plan.length) return;
      const job = operation(plan,event,"external");
      await saveJobs([job]);
      await execute(job,plan.map(row=>({...row,wasDisabled:disabled(row.item)})),true);
    }).catch(error=>{
      report(error);
      if (authority() && unfinished()) ui.notifications.warn(label("Incomplete"));
    });
    worldHooks.get(event.operationId)?.(task);
    return task;
  }

  function project(request) {
    const roster = [...new Set(actors())].filter(isActorContextAvailable);
    const selection = request.selected == null ? null : new Set(request.selected);
    const sources = candidates === actors ? roster : candidates();
    const rows = entries(selection ? Array.from(sources).filter(a=>selection.has(a.uuid)) : sources);
    const plan = planPassage(rows, game.time.worldTime, request, roster);
    // Include detached clocks, even when the actor has no remaining sources.
    plan.pendingConditions = roster.reduce((total,actor)=>total +
      Object.values(actor.flags?.gum?.temporal ?? {}).filter(s=>s?.pending && s.owner === actor.uuid).length,0);
    return plan;
  }

  function preview(request) {
    if (!authority()) throw new Error("Primary GM required");
    const { rows, ...summary } = project(request);
    return summary;
  }

  function apply(request, signature, confirmed = false) {
    const input = structuredClone(request);
    let hook, issued;
    const submission = enqueue(async () => {
      if (!authority() || reviewing) return "Busy";
      if (unfinished()) return "Incomplete";
      const plan = project(input);
      if (plan.signature !== signature) return "Stale";
      if (plan.large && !confirmed) return "Confirm";
      const kind = plan.clockOnly ? "clock" : input.selected == null ? "world" : "local";
      if (kind === "local" && !plan.rows.length) return "Select";
      const start = game.time.worldTime;
      const event = {worldTime:start+input.delta,delta:input.delta,context:narrativeContext(input.context)};
      const job = {...operation(plan.rows,event,kind),start};
      try {
        await saveJobs([job]);
        if (project(input).signature !== signature) {
          await saveJobs([]);
          return "Stale";
        }
        if (kind !== "local") {
          // The global hook remains the sole writer for normal world advances.
          if (kind === "world") {
            issued = job.id;
            hook = new Promise(resolve=>worldHooks.set(issued,task=>resolve({task})));
          }
          if (kind === "clock") {
            corrections.set(job.id,{id:job.id,start,end:job.end,kind});
            if (corrections.size > 8) corrections.delete(corrections.keys().next().value);
          }
          await game.time.advance(input.delta,kind === "clock"
            ? {gumClockOnly:true,gumTemporalId:job.id} : {gumNarrative:event.context,gumTemporalId:job.id});
          if (kind === "world") return "Applied";
          if (!sameInstant(game.time.worldTime,job.end)) return "Incomplete";
        }
        return await continueJob(job,true);
      } catch (error) {
        report(error);
        return journal.read().some(entry=>entry.id === job.id) ? "Incomplete" : "Error";
      }
    });
    // Foundry emits the hook during the setting update. Wait outside the
    // writer queue, otherwise the hook and the initiating request deadlock.
    return submission.then(async status=>{
      if (status !== "Applied" || !hook) return status;
      let timeout;
      try {
        const received = await Promise.race([hook,new Promise(resolve=>{
          timeout = setTimeout(()=>resolve(null),hookWaitMs);
        })]);
        if (received) await received.task;
        return journal.read().some(job=>job.id === issued) ? "Incomplete" : status;
      } finally { clearTimeout(timeout); }
    }).finally(()=>worldHooks.delete(issued));
  }

  function pending() {
    if (!authority()) return [];
    // Don't resolve every equipment grant on a dashboard refresh. Only actors
    // with a backlog can contribute, and entries validates ownership/revision.
    const roster = Array.from(actors()).filter(actor =>
      Object.values(actor?.flags?.gum?.temporal ?? {}).some(clock => clock?.pending));
    return [...new Set(roster)].filter(isActorContextAvailable)
      .flatMap(actor=>pendingRows(actor,activeItems(actor)));
  }

  function hasPendingSource(item) {
    if (item.parent?.documentName === "Actor") {
      const state = item.parent.flags?.gum?.temporal?.[item.id];
      return state?.owner === item.parent.uuid && !!state.pending;
    }
    return Array.from(actors()).some(actor => {
      const clocks = actor.flags?.gum?.temporal ?? {};
      const unresolved = Object.entries(clocks).filter(([,s])=>s?.pending && s.owner === actor.uuid);
      if (!unresolved.length) return false;
      return unresolved.some(([,s])=>s.pendingSource?.conditionUuid === item.uuid)
        || equipmentConditionGrants(actor).some(g=>g.uuid === item.uuid && clocks[g.id]?.pending);
    });
  }

  return { advance, review, preview, apply, pending, hasPendingSource, unfinished, correction, recover, recovery };
}
