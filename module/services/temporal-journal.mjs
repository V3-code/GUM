import { stableBundleDocumentId } from "../utils/item-bundle-json.mjs";

export const TEMPORAL_JOURNAL = "temporalOperations";

// The setting contains only unresolved work. Never persist Actor documents,
// expressions or executable effects. Keep operation IDs with the Actor clocks.
export function worldJournal() {
  let source, snapshot;
  return {
    read() {
      // The queue treats jobs as immutable. Reparse only on a new setting value.
      const raw = game.settings.get("gum", TEMPORAL_JOURNAL) || "[]";
      if (source !== raw) {
        snapshot = JSON.parse(raw);
        source = raw;
      }
      return snapshot;
    },
    write: jobs => game.settings.set("gum", TEMPORAL_JOURNAL, JSON.stringify(jobs))
  };
}

export function memoryJournal() {
  let jobs = [];
  return { read:()=>structuredClone(jobs), write:async next=>{ jobs=structuredClone(next); } };
}

export function clockVersion(state) {
  return stableBundleDocumentId("clock",JSON.stringify(state ?? null,(_key,value)=>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a],[b])=>a < b ? -1 : a > b ? 1 : 0))
      : value));
}

export function identity(row) {
  return JSON.stringify([row.actor.uuid,row.item.id]);
}

export function operation(rows, event, kind, queued = false) {
  return {
    id:globalThis.crypto?.randomUUID?.() ?? globalThis.foundry.utils.randomID(32), kind, queued,
    end:event.worldTime, delta:event.delta, context:event.context,
    records:rows.map(row=>({
      key:identity(row), signature:row.signature, disabled:!!row.item.flags.gum.manual_override,
      ...(queued ? {} : {
        before:clockVersion(row.state), through:row.next.through, credit:row.credit,
        suppressed:row.suppressed
      })
    }))
  };
}

// A local pre-update check catches queued changes that arrived after the
// initial calculation. Recheck both progress and any resource being replaced.
export function canCommitTemporalUpdate(actor, expected) {
  if (!expected) return true;
  if (expected.clocks) {
    return expected.clocks.every(({id,version})=>clockVersion(actor.flags?.gum?.temporal?.[id]) === version)
      && expected.pools.every(({resource,value,final})=>{
        const pool = actor.system.attributes[resource];
        return pool?.value === value && pool?.final === final;
      });
  }
  const clock = actor.flags?.gum?.temporal?.[expected.id];
  if (clockVersion(clock) !== expected.version) return false;
  if (!expected.resource) return true;
  const pool = actor.system.attributes[expected.resource];
  return pool.value === expected.value && pool.final === expected.final;
}
