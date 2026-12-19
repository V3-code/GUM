import { periodicSignature, clockFor } from "./periodic-condition.mjs";
import { equipmentConditionGrants } from "./equipment-conditions.mjs";
import { stableBundleDocumentId } from "./item-bundle-json.mjs";

export function binding(item) {
  const origin = item.equipmentOrigin;
  return stableBundleDocumentId("periodic-v1", JSON.stringify([
    periodicSignature(item), origin?.stacking, origin?.lifecycle, origin ? item.uuid : null
  ]));
}

// Store descriptive data and a fixed recovery only. Never execute a cached
// expression or Effect link after its source has changed or disappeared.
export function pendingSource(item) {
  const { recovery, amount = 1 } = item.flags.gum.periodic;
  const simple = ["hp","fp"].includes(recovery) && Number.isSafeInteger(amount) && amount > 0
    && !String(item.system.when ?? "").trim() && !Object.keys(item.system.effects ?? {}).length;
  return {
    signature:binding(item), name:item.name || item.id, gearName:item.equipmentOrigin?.gearName ?? null,
    conditionUuid:item.equipmentOrigin ? item.uuid : null,
    recovery:simple ? recovery : null, amount:simple ? amount : null
  };
}

export function compatible(actor, item, state) {
  return clockFor(actor,item) === state &&
    (!state.pendingSource || state.pendingSource.signature === binding(item));
}

export function pendingRows(actor, active) {
  const rows = [], seen = new Set();
  const clocks = actor.flags?.gum?.temporal ?? {};
  for (const item of active) {
    const state = clocks[item.id];
    if (!state?.pending || state.owner !== actor.uuid) continue;
    seen.add(item.id);
    const problem = compatible(actor,item,state) ? null : "Changed";
    rows.push({actor,item,state,problem});
  }
  // A clock belongs to the original bearer, including after a transfer.
  let grants;
  for (const [id,state] of Object.entries(clocks)) {
    if (!state?.pending || state.owner !== actor.uuid || seen.has(id)) continue;
    const source = state.pendingSource;
    grants ??= new Map(equipmentConditionGrants(actor).map(g=>[g.id,g]));
    const grant = grants.get(id);
    const direct = actor.items?.get?.(id);
    const problem = grant ? (grant.active ? "Unavailable" : "Inactive") : direct ? "Changed" : "Removed";
    const gearName = grant?.gear.name || source?.gearName;
    const item = {id,name:source?.name || direct?.name || grant?.uuid || id,
      equipmentOrigin:gearName ? {gearName} : null,flags:{gum:{periodic:{}}}};
    rows.push({actor,item,state,problem});
  }
  return rows;
}

export function reviewKey({actor,item,state,problem}) {
  return JSON.stringify([actor.uuid,item.id,problem,state.seconds,state.revision,state.interrupted,
    state.pendingSource,problem ? null : binding(item),!!item.flags.gum.manual_override]);
}

// The GM can still approve the displayed prefix after more intervals arrive.
// A different trigger, interrupted pulse, source or replaced batch requires a new review.
export function sameReview(snapshot, current) {
  if (!current || snapshot.key !== reviewKey(current)) return false;
  const before = snapshot.state, now = current.state;
  return now.pending >= before.pending && now.through >= before.through;
}
