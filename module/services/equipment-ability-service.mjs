import { equipmentLocation } from "../utils/equipment-location.mjs";
import { buildEquipmentConsumptionUpdate, resolveEquipment } from "../utils/equipment-resolution.mjs";

export const EQUIPMENT_ABILITY_TYPES = ["spell", "power", "advantage", "disadvantage"];
export const equipmentAbilityOrigin = item => item?.flags?.gum?.equipmentAbility;
const queues = new Map();
const chargeQueues = new Map();

function grants(equipment) {
  if (equipment?.type !== "equipment") return [];
  return (equipment.getFlag("gum", "talentTrees") || []).flatMap(record =>
    record.acquisitions.filter(entry => entry.ability).map(entry => entry.ability));
}

function isEquipped(equipment) {
  const system = equipment?.system;
  return Boolean(system && Number(system.quantity ?? 1) === 1
    && equipmentLocation(system) === "equipped");
}

export function activeEquipmentAbility(item, actor = item?.parent) {
  const origin = equipmentAbilityOrigin(item);
  if (!origin) return null;
  const equipment = actor?.items?.get(origin.equipmentId);
  if (!isEquipped(equipment)) return null;
  const ability = grants(equipment).find(entry => entry.id === origin.grantId && entry.reward.type === item.type);
  return ability ? { equipment, ability } : null;
}

export function hasEquipmentAbility(item) {
  return grants(item).length > 0;
}

function equipmentAbilityChargeUpdate(item, actor) {
  const active = activeEquipmentAbility(item, actor);
  if (active?.ability.energy.source !== "charges") return null;
  const { equipment, ability } = active;
  const resolution = resolveEquipment(equipment._source?.system || equipment.system);
  if (resolution.uses.mode !== "charges") return null;
  const result = buildEquipmentConsumptionUpdate(equipment.system, resolution, ability.energy.cost);
  return result.consumed ? { equipment, updates: result.updates } : null;
}

export async function spendEquipmentAbilityCharge(item, actor) {
  const source = activeEquipmentAbility(item, actor)?.equipment;
  if (!source) return false;
  const previous = chargeQueues.get(source.uuid) || Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const payment = equipmentAbilityChargeUpdate(item, actor);
    if (!payment) return false;
    await payment.equipment.update(payment.updates);
    return true;
  });
  chargeQueues.set(source.uuid, next);
  try { return await next; }
  finally { if (chargeQueues.get(source.uuid) === next) chargeQueues.delete(source.uuid); }
}

async function reconcile(actor) {
  const desired = new Map();
  for (const equipment of actor.items) {
    if (!isEquipped(equipment)) continue;
    for (const grant of grants(equipment)) desired.set(`${equipment.id}:${grant.id}`, { equipment, grant });
  }
  const obsolete = [];
  for (const item of actor.items) {
    const origin = equipmentAbilityOrigin(item);
    if (!origin) continue;
    const key = `${origin.equipmentId}:${origin.grantId}`;
    if (desired.get(key)?.grant.reward.type === item.type) desired.delete(key);
    else obsolete.push(item.id);
  }
  if (obsolete.length) await actor.deleteEmbeddedDocuments("Item", obsolete, { gumEquipmentAbilitySync: true });
  const additions = [...desired.values()].map(({ equipment, grant }) => ({
    ...structuredClone(grant.reward), flags: { gum: { equipmentAbility: { equipmentId: equipment.id, grantId: grant.id } } }
  }));
  if (additions.length) await actor.createEmbeddedDocuments("Item", additions, { gumEquipmentAbilitySync: true });
}

export async function syncEquipmentAbilities(actor) {
  if (!actor?.isOwner) return;
  const previous = queues.get(actor.uuid) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => reconcile(actor));
  queues.set(actor.uuid, next);
  try { await next; }
  finally { if (queues.get(actor.uuid) === next) queues.delete(actor.uuid); }
}
