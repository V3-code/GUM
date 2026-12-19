import { equipmentConditionGrants } from "../utils/equipment-conditions.mjs";

// Cache membership only, never an Item, resource value or clock. Both the
// legacy and periodic paths resolve live grants when they actually use them.
export function createTemporalIndex(collect,hooks) {
  let roster, lists;
  let membership = new WeakMap();
  function reset() {
    roster = lists = null;
    membership = new WeakMap();
  }
  function dirty(actor) {
    if (!actor) return;
    if (!actor.isToken) {
      // An unlinked token can inherit an edit on its base Actor.
      for (const other of roster ?? []) if (other.isToken && other.id === actor.id) membership.delete(other);
    }
    membership.delete(actor);
    lists = null;
  }
  function actors() { return roster ??= [...collect()]; }
  function classify(actor) {
    let periodic = false, legacy = false;
    for (const item of actor.items ?? []) {
      if (item.type !== "condition") continue;
      if (item.flags?.gum?.periodic) periodic = true;
      else legacy = true;
      if (periodic && legacy) break;
    }
    // The grant may be inactive, unloaded, or changed in a compendium.
    // Keep its bearer in both lists so source edits need no world rebuild.
    if (!(periodic && legacy) && equipmentConditionGrants(actor).length) legacy = periodic = true;
    return {periodic,legacy};
  }
  function index() {
    if (lists) return lists;
    lists = {periodic:[],legacy:[]};
    for (const actor of actors()) {
      if (!membership.has(actor)) membership.set(actor,classify(actor));
      const flags = membership.get(actor);
      if (flags.periodic) lists.periodic.push(actor);
      if (flags.legacy || Object.keys(actor.flags?.gum?.equipmentConditions ?? {}).length)
        lists.legacy.push(actor);
    }
    return lists;
  }

  for (const event of ["canvasReady","ready","createActor","deleteActor","createToken","deleteToken",
    "createScene","deleteScene","createActorDelta","deleteActorDelta"]) hooks.on(event,reset);
  for (const event of ["createItem","deleteItem","updateItem"]) hooks.on(event,item=>{
    if (item.parent?.documentName === "Actor" && ["condition","equipment"].includes(item.type))
      dirty(item.parent);
  });
  const affectsItems = data=>Object.keys(data ?? {}).some(k=>k==="items" || k.startsWith("items.")
    || k.startsWith("flags.gum.equipmentConditions") || k==="flags.gum.-=equipmentConditions") || !!data?.flags?.gum?.equipmentConditions;
  hooks.on("updateActor",(actor,data)=>{ if (affectsItems(data)) dirty(actor); });
  hooks.on("updateActorDelta",(delta,data)=>{ if (affectsItems(data)) reset(); });
  hooks.on("updateToken",(token,data)=>{
    if ("actorId" in data || "actorLink" in data || ("delta" in data && data.delta === null)) reset();
    else if (affectsItems(data.delta) || Object.keys(data).some(k=>k.startsWith("delta.items"))) reset();
  });
  hooks.on("updateScene",(_scene,data)=>{ if ("tokens" in data) reset(); });
  return { actors, periodic:()=>index().periodic, legacy:()=>index().legacy };
}
