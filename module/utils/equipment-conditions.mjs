import { isGrantedEffectLifecycleActive } from "./equipment-resolution.mjs";
import { stableBundleDocumentId } from "./item-bundle-json.mjs";

// Only definitions are shared. Activation and clock state belong to the bearer.
const definitions = new Map();
const loading = new Map();
const enabled = value => value && value.enabled !== false && value.disabled !== true;
export const validGrantSource = source => source?.type === "condition" && source.system?.bindingMode !== "status-link";

export function equipmentConditionGrants(actor) {
  const grants = [];
  for (const gear of actor.items ?? []) {
    if (gear.type !== "equipment") continue;
    const system = gear._source?.system ?? gear.system;
    for (const [modKey, mod] of Object.entries(system.eqp_modifiers ?? {})) {
      if (!mod) continue;
      for (const [key, feature] of Object.entries(mod.features_data ?? {})) {
        if (feature?.type !== "granted_condition" || !feature.condition_uuid) continue;
        const uuid = feature.condition_uuid;
        const id = "eqc" + stableBundleDocumentId(gear.id, JSON.stringify([mod.id || modKey, feature.id || key, uuid]));
        const active = enabled(mod) && enabled(feature) && Number(system.quantity ?? 1) > 0
          && isGrantedEffectLifecycleActive(system, feature);
        grants.push({ id, uuid, active, gear, modifier:mod.name, lifecycle:feature.lifecycle, stacking:feature.condition_stacking || "unique" });
      }
    }
  }
  return grants;
}

export function rememberCondition(source, deleted = false) {
  if (!source?.uuid || source.type !== "condition") return;
  if (deleted) definitions.delete(source.uuid);
  else definitions.set(source.uuid, source);
}

function lookup(uuid) {
  if (uuid.startsWith("Item.")) return globalThis.game?.items?.get(uuid.slice(5));
  return definitions.get(uuid);
}

export async function loadEquipmentConditions(actor, resolve = globalThis.fromUuid) {
  const grants = equipmentConditionGrants(actor);
  const missing = new Set(grants.map(g => g.uuid).filter(uuid => !lookup(uuid)));
  await Promise.all([...missing].map(uuid => {
    if (!loading.has(uuid)) {
      loading.set(uuid, Promise.resolve().then(() => resolve(uuid)).then(source => {
        if (source?.type !== "condition") throw new Error("Missing condition " + uuid);
        rememberCondition(source);
      }).catch(error => console.warn("GUM | Equipment condition", error)).finally(() => loading.delete(uuid)));
    }
    return loading.get(uuid);
  }));
  return grants;
}

function virtualCondition(actor, id, source, origin, inactive = false) {
  const active = actor.flags?.gum?.equipmentConditions?.[id];
  const flags = { gum:{ periodic: inactive ? null : source.flags?.gum?.periodic, manual_override:inactive } };
  return {
    id, type:"condition", uuid:source.uuid, name:source.name, img:source.img, flags, parent:actor,
    equipmentOrigin:origin, system:source.system,
    getFlag(scope, key) { return key === "wasActive" ? Boolean(active) : flags[scope]?.[key]; },
    async setFlag(scope, key, value) {
      if (scope !== "gum" || key !== "wasActive") return;
      const record = { uuid:source.uuid, name:source.name, effects:source.system.effects ?? [], origin };
      const field = "flags.gum.equipmentConditions." + (value ? id : "-=" + id);
      await actor.update({[field]:value ? record : null}, {gumClockOnly:true});
    }
  };
}

export function inheritedConditions(actor, { resolve = lookup, exits = false, temporal = false } = {}) {
  const chosen = new Map();
  for (const grant of equipmentConditionGrants(actor)) {
    if (!grant.active) continue;
    const source = resolve(grant.uuid);
    if (!validGrantSource(source)) continue;
    const periodic = source.flags?.gum?.periodic;
    const best = grant.stacking === "best" && periodic?.recovery;
    const key = grant.stacking === "stack" || (temporal && best) ? grant.id : best ? "best:" + periodic.recovery : grant.uuid;
    const rate = best ? (periodic.amount ?? 1) / periodic.seconds : 0;
    const current = chosen.get(key);
    if (current && (current.rate > rate || (current.rate === rate && current.grant.id <= grant.id))) continue;
    chosen.set(key, { grant, source, rate });
  }
  const items = [...chosen.values()].map(({grant,source}) => virtualCondition(actor, grant.id, source,
    { gearId:grant.gear.id, gearName:grant.gear.name, modifier:grant.modifier || "", lifecycle:grant.lifecycle, stacking:grant.stacking }));
  // A continuous condition which lost its source still needs its normal exit pass,
  // including shared effect ownership and explicit exit actions.
  if (exits) for (const [id, old] of Object.entries(actor.flags?.gum?.equipmentConditions ?? {})) {
    if (items.some(item => item.id === id && !item.flags.gum.periodic)) continue;
    items.unshift(virtualCondition(actor,id,{...old,system:{when:"false",effects:old.effects}},old.origin,true));
  }
  return items;
}

export async function cleanupEquipmentClocks(actor) {
  const clocks = Object.entries(actor.flags?.gum?.temporal ?? {}).filter(([id])=>id.startsWith("eqc") && id.length === 19);
  if (!clocks.length) return;
  const keep = new Set(equipmentConditionGrants(actor).map(g=>g.id));
  const changes = {};
  for (const [id] of clocks) if (!keep.has(id) && !actor.flags.gum.temporal[id]?.pending) changes["flags.gum.temporal.-="+id] = null;
  if (Object.keys(changes).length) await actor.update(changes,{gumClockOnly:true});
}
