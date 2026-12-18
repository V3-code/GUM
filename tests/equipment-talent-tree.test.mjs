import { syncTalentDefinition, talentVersionState, talentReview as versionReview } from "../module/services/talent-tree-service.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { collectActiveEquipmentGrantedEffects, hasEquipmentGrantRelevantChange } from "../module/utils/equipment-granted-effects.mjs";
import { resolveEquipment } from "../module/utils/equipment-resolution.mjs";
import { evaluateTalentDraft, validateTalentDefinition } from "../module/utils/talent-tree.mjs";
import { equipmentOnDamageEffects } from "../module/utils/equipment-upgrade-effect.mjs";
import { setStateEffectGroupActive, syncItemStateEffects } from "../module/services/state-effect-service.js";
import { activeEquipmentAbility, equipmentAbilityOrigin, spendEquipmentAbilityCharge, syncEquipmentAbilities } from "../module/services/equipment-ability-service.mjs";
import { normalizeMagicConsumptionGroups } from "../module/utils/magic-consumption.mjs";
import { traitTalentCostPreview } from "../module/utils/trait-talent.mjs";
import { calculateTraitCost } from "../module/utils/trait-cost.mjs";
import {
  evaluateSubjectTalents, adjustTalentBudget, detachLibraryEquipmentTree, enrollInTalentTree, equipmentTalentOwnsEffect, equipmentTalentOwnsModifier, getEnrolledTalentTree, purchaseTalents, revokeTalent,
  talentEnrollments, talentPurchaseSignature
} from "../module/services/talent-tree-service.mjs";

const tiers = [{ id: "base", threshold: 0 }, { id: "second", threshold: 1 }];
const nodes = [
  { id: "reinforcement", tierId: "base", points: 99, level: 2, sourceUuid: "Item.reinforcement", reward: {
    type: "eqp_modifier", name: "Reinforcement", system: { level: 1, points: 1, enabled: false, adjustment_schema: 1,
      cost_adjustment_data: { expression: "+0.5 CF", stage: "base" },
      features_data: { dr: { id: "dr", type: "equipment_dr", location: "all", operation: "add", value: 1, per_level: true } }
    }
  } },
  { id: "lining", tierId: "second", points: 2, level: 1, sourceUuid: "Item.lining", requires: ["reinforcement"], reward: {
    type: "eqp_modifier", name: "Lining", system: { points: 2,
      features_data: { effect: { id: "effect", type: "granted_effect", effect_uuid: "Item.warmth", effect_domain: "wearer", lifecycle: "while_equipped" } }
    }
  } }
];
const tree = { type: "talent_tree", name: "Armor", uuid: "Item.armor-upgrades", system: { scope: "equipment", mode: "points", selfEnroll: true, nodes, tiers } };

function equipment(uuid, stored) {
  const data = stored ?? { records: [], system: { quantity: 1, cost: 100, location: "carried", dr_locations: { torso: { base: 2 } }, eqp_modifiers: {} } };
  return {
    type: "equipment", uuid, isOwner: true, parent: { documentName: "Actor" }, system: data.system,
    getFlag() { return data.records; },
    async setFlag(namespace, key, records) { data.records = structuredClone(records); },
    async update(changes) {
      this.lastUpdate = changes;
      for (const [path, value] of Object.entries(changes)) {
        if (path === "flags.gum.talentTrees") data.records = structuredClone(value);
        else {
          const keys = path.split(".").slice(1);
          const key = keys.pop();
          const parent = keys.reduce((entry, next) => (entry[next] ??= {}), this.system);
          if (key.startsWith("-=")) delete parent[key.slice(2)];
          else parent[key] = structuredClone(value);
        }
      }
    },
    toObject() { return structuredClone(data); }
  };
}

test("equipment trees price native modifiers independently of their cost factor", () => {
  assert.equal(validateTalentDefinition(tiers, nodes), "UnsupportedReward");
  assert.equal(validateTalentDefinition(tiers, nodes, "equipment"), null);
  const negative = { ...nodes[0], reward: { ...nodes[0].reward, system: { points: -1 } } };
  assert.equal(validateTalentDefinition(tiers, [negative], "equipment"), "NegativeEquipmentPoints");
  assert.equal(validateTalentDefinition(tiers, [{ ...nodes[0], choices: 0 }], "equipment", "quantity"), "InvalidChoiceWeight");
  const selected = ["reinforcement", "lining"];
  const enrollment = { grants: { points: 3, quantity: 2 }, acquisitions: [] };
  const points = evaluateTalentDraft(tree.system, enrollment, selected);
  const choices = evaluateTalentDraft({ ...tree.system, mode: "quantity" }, enrollment, selected);
  assert.equal(points.drafted, 3);
  assert.equal(choices.drafted, 2);
  assert.equal(points.pending.get("reinforcement").reward.system.level, 2);
  assert.equal(points.pending.get("reinforcement").reward.system.enabled, true);
  assert.equal(nodes[0].reward.system.level, 1);
});

test("equipment modifier talents replace an installed rank and restore it on revocation", async t => {
  const penetration = { type: "eqp_modifier", name: "Penetration", system: { points: 2, features_data: {
    divisor: { id: "divisor", type: "attack_property", attack_type: "melee", selector_field: "all",
      path: "armor_divisor", operation: "add", value: 1, per_level: true }
  } } };
  const first = { id: "first", tierId: "base", sourceUuid: "Item.penetration", reward: penetration, level: 1, exclusiveGroup: "Blade" };
  const second = { ...first, id: "second", tierId: "second", level: 2, replaces: first.id };
  const third = { ...second, id: "third", level: 3, replaces: second.id };
  const sibling = { ...second, id: "sibling", level: 4 };
  const alternative = { ...first, id: "alternative", sourceUuid: "Item.alternative", exclusiveGroup: " blade " };
  const definition = { ...tree, system: { ...tree.system, nodes: [first, second, third, sibling, alternative], mode: "quantity" } };
  const item = equipment("Actor.a.Item.ranked-equipment");
  item.system.melee_attacks = { strike: { mode: "Strike", armor_divisor: 1 } };
  let nextId = 0;
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => `rank${++nextId}` } };
  globalThis.game = { user: { isGM: true } };
  globalThis.fromUuid = async () => definition;
  t.after(() => { for (const key of ["foundry", "game", "fromUuid"]) delete globalThis[key]; });

  assert.equal(validateTalentDefinition(tiers, definition.system.nodes, "equipment", "quantity"), null);
  assert.equal(validateTalentDefinition(tiers, [{ ...first, replaces: second.id }, second], "equipment", "quantity"), "InvalidTalentReplacement");
  assert.equal(await enrollInTalentTree(item, definition.uuid), undefined);
  assert.equal(await adjustTalentBudget(item, definition.uuid, 6), undefined);
  const record = () => talentEnrollments(item)[0];
  const evaluate = ids => evaluateTalentDraft(definition.system, record(), ids);
  const buy = ids => purchaseTalents(item, definition.uuid, ids, talentPurchaseSignature("quantity", evaluate(ids).pending));
  const divisor = () => resolveEquipment(item.system).meleeAttacks.strike.armor_divisor;
  assert.equal(evaluate([second.id]).status.get(second.id).reason, "NeedsTalent");
  assert.equal(evaluate([first.id, alternative.id]).valid, false);
  assert.equal(await buy([first.id, alternative.id]), "DraftChanged");
  assert.equal(await buy([first.id]), undefined);
  assert.equal(divisor(), 2);
  assert.equal(evaluate([]).status.get(alternative.id).reason, "ExclusiveTalent");
  assert.equal(await buy([second.id]), undefined);
  assert.equal(divisor(), 3);
  assert.deepEqual(Object.values(item.system.eqp_modifiers).map(modifier => modifier.level), [2]);
  assert.equal(evaluate([]).status.get(first.id).replacedBy, second.id);
  assert.equal(evaluate([]).status.get(sibling.id).reason, "TalentAlreadyReplaced");
  assert.equal(evaluate([]).available, 4);
  assert.equal(await revokeTalent(item, definition.uuid, first.id), "DependentTalent");
  assert.equal(await revokeTalent(item, definition.uuid, second.id), undefined);
  assert.equal(divisor(), 2);
  assert.equal(evaluate([]).available, 5);

  assert.equal(await buy([third.id, second.id]), undefined);
  assert.equal(divisor(), 4);
  assert.deepEqual(Object.values(item.system.eqp_modifiers).map(modifier => modifier.level), [3]);
  assert.equal(await revokeTalent(item, definition.uuid, third.id), undefined);
  assert.equal(divisor(), 3);
  assert.equal(await revokeTalent(item, definition.uuid, second.id), undefined);
  assert.equal(await revokeTalent(item, definition.uuid, first.id), undefined);
  assert.equal(divisor(), 1);
  assert.equal(evaluate([]).status.get(alternative.id).state, "available");
});

test("a directory item carries an empty tree to each copy and can detach its own setup", async t => {
  globalThis.foundry = { utils: { deepClone: structuredClone } };
  globalThis.fromUuid = async () => tree;
  globalThis.game = { user: { isGM: true } };
  t.after(() => { for (const key of ["foundry", "fromUuid", "game"]) delete globalThis[key]; });
  const library = equipment("Item.armor");
  library.parent = null;
  assert.equal(await enrollInTalentTree(library, tree.uuid), undefined);
  assert.equal(await adjustTalentBudget(library, tree.uuid, 3), "LibraryUpgradeTree");
  const first = equipment("Actor.a.Item.first-copy", library.toObject());
  const second = equipment("Actor.b.Item.second-copy", library.toObject());
  await adjustTalentBudget(first, tree.uuid, 3);
  assert.equal(talentEnrollments(second)[0].grants.points, 0);
  assert.equal(talentEnrollments(second)[0].acquisitions.length, 0);
  assert.equal(await detachLibraryEquipmentTree(library, tree.uuid), undefined);
  assert.equal(talentEnrollments(library).length, 0);
  assert.equal(talentEnrollments(first).length, 1);
});

test("trait trees preview the combined signed cost and install and revoke only their own attachments", async t => {
  const effect = { type: "effect", name: "Resolve", system: { actions: [{ type: "attribute" }] } };
  const traitNodes = [
    { id: "mitigation", sourceUuid: "Item.mitigation", choices: 2, tierId: "base", level: 1,
      linkedEffect: { uuid: "Item.resolve", name: effect.name }, effect: { trigger: "manual" },
      reward: { type: "modifier", name: "Mitigation", system: { cost: "-50%", use_level_from_trait: true } } },
    { id: "limitation", sourceUuid: "Item.limitation", tierId: "base", requires: ["mitigation"],
      reward: { type: "modifier", name: "Limitation", system: { cost: "-50%" } } },
    { id: "passive", sourceUuid: "Item.passive", tierId: "base", reward: effect }
  ];
  const definition = { ...tree, system: { ...tree.system, scope: "trait", mode: "quantity", nodes: traitNodes } };
  const library = equipment("Item.trait-library");
  library.type = "disadvantage";
  library.parent = null;
  Object.assign(library.system, { points: -20, modifiers: { original: { name: "Original", cost: "0%" } } });
  let nextId = 0;
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => `trait${++nextId}` } };
  globalThis.game = { user: { isGM: true }, gum: { getEffectActions: system => system.actions } };
  globalThis.fromUuid = async uuid => uuid === definition.uuid ? definition : effect;
  t.after(() => { for (const key of ["foundry", "game", "fromUuid"]) delete globalThis[key]; });

  assert.equal(validateTalentDefinition(tiers, traitNodes, "trait", "points"), "InvalidTraitModifierPoints");
  assert.equal(validateTalentDefinition(tiers, traitNodes, "trait", "quantity"), null);
  assert.equal(await enrollInTalentTree(library, definition.uuid), undefined);
  assert.equal(await adjustTalentBudget(library, definition.uuid, 4), "LibraryTraitTree");
  const item = equipment("Actor.a.Item.disadvantage-copy", library.toObject());
  item.type = "disadvantage";
  assert.equal(await adjustTalentBudget(item, definition.uuid, 4), undefined);
  assert.equal(talentEnrollments(library)[0].grants.quantity, 0);

  const ids = ["mitigation", "limitation", "passive"];
  const plan = evaluateTalentDraft(definition.system, talentEnrollments(item)[0], ids);
  assert.equal(plan.drafted, 4);
  assert.deepEqual(traitTalentCostPreview({ type: "advantage", system: { ...item.system, points: 20 } }, plan.pending), { before: 20, after: 4 });
  const preview = traitTalentCostPreview(item, plan.pending);
  assert.deepEqual(preview, { before: -20, after: -4 });
  const signature = talentPurchaseSignature("quantity", plan.pending, preview);
  item.system.points = -30;
  assert.equal(await purchaseTalents(item, definition.uuid, ids, signature), "DraftChanged");
  assert.equal(Object.keys(item.system.modifiers).length, 1);
  item.system.points = -20;
  assert.equal(await purchaseTalents(item, definition.uuid, ids, signature), undefined);
  assert.equal(calculateTraitCost(item.system).finalPoints, -4);
  assert.equal(item.system.modifiers.trait1.use_level_from_trait, false);
  assert.equal(item.system.stateEffectGroups.trait1.mode, "manual");
  assert.equal(item.system.stateEffectGroups.trait3.mode, "present");
  assert.equal(await revokeTalent(item, definition.uuid, "mitigation"), "DependentTalent");
  assert.equal(await revokeTalent(item, definition.uuid, "limitation"), undefined);
  assert.equal(calculateTraitCost(item.system).finalPoints, -10);
  assert.equal(await revokeTalent(item, definition.uuid, "mitigation"), undefined);
  assert.equal(calculateTraitCost(item.system).finalPoints, -20);
  assert.deepEqual(Object.keys(item.system.modifiers), ["original"]);
  assert.deepEqual(Object.keys(item.system.stateEffectGroups), ["trait3"]);
  assert.equal(evaluateTalentDraft(definition.system, talentEnrollments(item)[0], []).available, 3);
});

test("trait trees charge configured points or choices without using the trait's cost adjustment", async t => {
  const effect = { type: "effect", name: "Resolve", system: { actions: [{ type: "attribute" }] } };
  const limitation = { id: "limitation", tierId: "base", sourceUuid: "Item.limitation",
    reward: { type: "modifier", name: "Limitation", system: { cost: "-25%", points: 2 } } };
  const free = { id: "free", tierId: "base", sourceUuid: "Item.free",
    reward: { type: "modifier", name: "Free", system: { cost: "+25%", points: 0 } } };
  const manual = { id: "manual", tierId: "base", sourceUuid: "Item.manual", effect: { trigger: "manual" },
    budget: "quantity", choices: 3, points: 4, reward: effect };
  const traitNodes = [limitation, free, manual];
  const definition = { ...tree, system: { ...tree.system, scope: "trait", mode: "points", nodes: traitNodes } };
  const item = equipment("Actor.a.Item.priced-trait");
  item.type = "advantage";
  item.system.points = 20;
  let nextId = 0;
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => `priced${++nextId}` } };
  globalThis.game = { user: { isGM: true }, gum: { getEffectActions: system => system.actions } };
  globalThis.fromUuid = async uuid => uuid === definition.uuid ? definition : effect;
  t.after(() => { for (const key of ["foundry", "game", "fromUuid"]) delete globalThis[key]; });

  const unpriced = { ...limitation, reward: { ...limitation.reward, system: { cost: "-25%", points: null } } };
  assert.equal(validateTalentDefinition(tiers, [unpriced], "trait", "points"), "InvalidTraitModifierPoints");
  assert.equal(validateTalentDefinition(tiers, [unpriced], "trait", "mixed"), null);
  assert.equal(validateTalentDefinition(tiers, traitNodes, "trait", "points"), null);
  assert.equal(await enrollInTalentTree(item, definition.uuid), undefined);
  assert.equal(await adjustTalentBudget(item, definition.uuid, 6), undefined);
  const enroll = () => talentEnrollments(item)[0];
  const points = evaluateTalentDraft(definition.system, enroll(), ["limitation", "free", "manual"]);
  assert.equal(points.drafted, 6);
  assert.equal(points.pending.get("free").payment.amount, 0);
  assert.equal(points.pending.get("manual").payment.amount, 4);
  const draft = evaluateTalentDraft(definition.system, enroll(), ["limitation"]);
  const preview = traitTalentCostPreview(item, draft.pending);
  assert.deepEqual(preview, { before: 20, after: 15 });
  assert.equal(await purchaseTalents(item, definition.uuid, ["limitation"], talentPurchaseSignature("points", draft.pending, preview)), undefined);
  assert.equal(calculateTraitCost(item.system).finalPoints, 15);
  assert.equal(item.system.modifiers.priced1.points, undefined);
  assert.equal(enroll().acquisitions[0].payment.amount, 2);

  definition.system.mode = "mixed";
  limitation.reward.system.points = 9;
  assert.equal(await adjustTalentBudget(item, definition.uuid, 3, "quantity"), "InvalidGrant");
  const state = await talentVersionState(item, enroll());
  assert.equal(state.tree.system.mode, "points");
  assert.equal(await syncTalentDefinition(item, definition.uuid, versionReview(state.tree, enroll()), state.target), undefined);
  assert.equal(enroll().definitionVersion, 2);
  assert.equal(enroll().acquisitions[0].definitionVersion, 1);
  assert.equal(await adjustTalentBudget(item, definition.uuid, 3, "quantity"), undefined);
  const mixed = evaluateTalentDraft(definition.system, enroll(), ["manual"]);
  assert.equal(mixed.budgets.points.spent, 2);
  assert.equal(mixed.budgets.points.drafted, 0);
  assert.equal(mixed.budgets.quantity.drafted, 3);
  const mixedPreview = traitTalentCostPreview(item, mixed.pending);
  assert.deepEqual(mixedPreview, { before: 15, after: 15 });
  assert.equal(await purchaseTalents(item, definition.uuid, ["manual"], talentPurchaseSignature("mixed", mixed.pending, mixedPreview)), undefined);
  const prices = evaluateTalentDraft(definition.system, enroll(), []);
  assert.equal(prices.budgets.points.balance, 4);
  assert.equal(prices.budgets.quantity.balance, 0);
  assert.equal(await revokeTalent(item, definition.uuid, "limitation"), undefined);
  assert.equal(evaluateTalentDraft(definition.system, enroll(), []).budgets.points.balance, 6);
  assert.equal(calculateTraitCost(item.system).finalPoints, 20);
});

test("power trees use the native acquisition mode and install and revoke activation links", async t => {
  const source = { type: "effect", name: "Spark", system: { actions: [{ type: "resource_change" }] } };
  const nodes = [
    { id: "surge", tierId: "base", sourceUuid: "Item.surge", budget: "points",
      reward: { type: "modifier", name: "Surge", system: { cost: "+50%", points: 2 } },
      linkedEffect: { uuid: "Item.spark", name: "Spark" }, effect: { trigger: "success", recipient: "target" } },
    { id: "backlash", tierId: "base", sourceUuid: "Item.spark", budget: "quantity",
      reward: source, effect: { trigger: "failure", recipient: "self" } }
  ];
  const definition = { ...tree, uuid: "Item.power-tree", system: { ...tree.system, scope: "power", mode: "mixed", nodes } };
  const library = equipment("Item.power-source");
  library.type = "power";
  library.parent = null;
  Object.assign(library.system, { points: 20, points_skill: 2, cost_paid: "alternative",
    alternative_cost_mode: "automatic", alternative_points: 7,
    activationEffects: { success: { manual: { effectUuid: "Item.spark", recipient: "self" } } } });
  let nextId = 0;
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => `power${++nextId}` } };
  globalThis.game = { user: { isGM: true }, gum: { getEffectActions: system => system.actions } };
  globalThis.fromUuid = async uuid => uuid === definition.uuid ? definition : uuid === "Item.spark" ? source : null;
  t.after(() => { for (const key of ["foundry", "game", "fromUuid"]) delete globalThis[key]; });

  assert.equal(validateTalentDefinition(tiers, nodes, "power", "mixed"), null);
  assert.equal(validateTalentDefinition(tiers, nodes, "trait", "mixed"), "InvalidTraitTalent");
  assert.equal(await enrollInTalentTree(library, definition.uuid), undefined);
  const item = equipment("Actor.a.Item.power-copy", library.toObject());
  item.type = "power";
  assert.equal(await adjustTalentBudget(item, definition.uuid, 2, "points"), undefined);
  assert.equal(await adjustTalentBudget(item, definition.uuid, 1, "quantity"), undefined);
  const ids = nodes.map(node => node.id);
  const plan = evaluateTalentDraft(definition.system, talentEnrollments(item)[0], ids);
  assert.equal(plan.budgets.points.drafted, 2);
  assert.equal(plan.budgets.quantity.drafted, 1);
  const quote = traitTalentCostPreview(item, plan.pending);
  assert.deepEqual(quote, { before: 4, after: 6, mode: "automatic", totalBefore: 6, totalAfter: 8, skillPoints: 2 });
  const signature = talentPurchaseSignature("mixed", plan.pending, quote);

  item.system.alternative_cost_mode = "manual";
  assert.deepEqual(traitTalentCostPreview(item, plan.pending),
    { before: 7, after: 7, mode: "manual", totalBefore: 9, totalAfter: 9, skillPoints: 2 });
  assert.equal(await purchaseTalents(item, definition.uuid, ids, signature), "DraftChanged");
  item.system.cost_paid = "full";
  assert.deepEqual(traitTalentCostPreview(item, plan.pending),
    { before: 20, after: 30, mode: "full", totalBefore: 22, totalAfter: 32, skillPoints: 2 });
  item.system.cost_paid = "alternative";
  item.system.alternative_cost_mode = "automatic";
  assert.equal(await purchaseTalents(item, definition.uuid, ids, signature), undefined);
  assert.equal(item.system.modifiers.power1.cost, "+50%");
  assert.equal(item.system.activationEffects.success.power1.recipient, "target");
  assert.equal(item.system.activationEffects.failure.power2.recipient, "self");
  assert.equal(await revokeTalent(item, definition.uuid, "surge"), undefined);
  assert.deepEqual(Object.keys(item.system.activationEffects.success), ["manual"]);
  assert.deepEqual(Object.keys(item.system.activationEffects.failure), ["power2"]);
  assert.deepEqual(Object.keys(item.system.modifiers), []);
});

test("spell trees purchase native effect links while preserving study points and casting costs", async t => {
  const flash = { type: "effect", name: "Flash", system: { actions: [{ type: "resource_change" }] } };
  const glow = { type: "effect", name: "Glow", system: { actions: [{ type: "attribute" }] } };
  const nodes = [
    { id: "flash", tierId: "base", sourceUuid: "Item.flash", budget: "points", points: 2, exclusiveGroup: "Cast",
      reward: flash, effect: { trigger: "success", recipient: "target" } },
    { id: "glow", tierId: "base", sourceUuid: "Item.glow", budget: "quantity", choices: 1,
      reward: glow, effect: { trigger: "manual" } },
    { id: "backlash", tierId: "base", sourceUuid: "Item.flash", budget: "points", points: 2, exclusiveGroup: "cast",
      reward: flash, effect: { trigger: "failure" } }
  ];
  const definition = { ...tree, uuid: "Item.spell-tree", system: { ...tree.system, scope: "spell", mode: "mixed", nodes } };
  const library = equipment("Item.spell-source");
  library.type = "spell";
  library.parent = null;
  const spellFields = { points: 4, auto_points: false, skill_level: 0, mana_cost: "1", mana_maint: "1",
    consumptionGroups: { casting: { amount: "1" } } };
  Object.assign(library.system, structuredClone(spellFields), {
    activationEffects: { success: { original: { effectUuid: "Item.flash", recipient: "self" } } }
  });
  let nextId = 0;
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => `spell${++nextId}` } };
  globalThis.game = { user: { isGM: true }, gum: { getEffectActions: system => system.actions } };
  const sources = { [definition.uuid]: definition, "Item.flash": flash, "Item.glow": glow };
  globalThis.fromUuid = async uuid => sources[uuid];
  t.after(() => { for (const key of ["foundry", "game", "fromUuid"]) delete globalThis[key]; });

  assert.equal(validateTalentDefinition(tiers, nodes, "spell", "mixed"), null);
  const modifier = { ...nodes[0], reward: { type: "modifier", name: "Modifier", system: { cost: "+25%", points: 2 } } };
  assert.equal(validateTalentDefinition(tiers, [modifier], "spell", "mixed"), "UnsupportedSpellReward");
  assert.equal(await enrollInTalentTree(library, definition.uuid), undefined);
  assert.equal(await adjustTalentBudget(library, definition.uuid, 2, "points"), "LibraryTraitTree");
  const item = equipment("Actor.a.Item.spell-copy", library.toObject());
  item.type = "spell";
  assert.equal(await adjustTalentBudget(item, definition.uuid, 2, "points"), undefined);
  assert.equal(await adjustTalentBudget(item, definition.uuid, 1, "quantity"), undefined);
  const ids = ["flash", "glow"];
  const plan = evaluateTalentDraft(definition.system, talentEnrollments(item)[0], ids);
  assert.equal(plan.budgets.points.drafted, 2);
  assert.equal(plan.budgets.quantity.drafted, 1);
  assert.equal(await purchaseTalents(item, definition.uuid, ids, talentPurchaseSignature("mixed", plan.pending)), undefined);
  assert.equal(item.system.activationEffects.success.spell1.recipient, "target");
  assert.equal(item.system.stateEffectGroups.spell2.mode, "manual");
  const { resolveTalentEffect } = await import("../module/services/talent-effect.mjs");
  assert.equal(await resolveTalentEffect(item, "Item.flash", "activationEffects.success", "spell1"), flash);
  delete sources["Item.flash"];
  delete sources["Item.glow"];
  const restored = await resolveTalentEffect(item, "Item.flash", "activationEffects.success", "spell1");
  assert.deepEqual(restored.system, flash.system);
  assert.deepEqual((await resolveTalentEffect(item, "Item.glow", "stateEffectGroups", "spell2")).system, glow.system);
  assert.equal(await resolveTalentEffect(item, "Item.flash", "activationEffects.failure", "spell1"), null);
  assert.equal(await resolveTalentEffect(item, "Item.flash", "activationEffects.success", "other"), null);
  assert.equal(talentEnrollments(item)[0].acquisitions[0].exclusiveGroup, "Cast");
  definition.system.nodes = nodes.slice(1);
  assert.equal(evaluateTalentDraft(definition.system, talentEnrollments(item)[0], []).status.get("backlash").reason, "ExclusiveTalent");
  for (const [key, original] of Object.entries(spellFields)) assert.deepEqual(item.system[key], original);
  assert.equal(await revokeTalent(item, definition.uuid, "flash"), undefined);
  assert.deepEqual(Object.keys(item.system.activationEffects.success), ["original"]);
  const after = evaluateTalentDraft(definition.system, talentEnrollments(item)[0], []);
  assert.equal(after.budgets.points.available, 2);
  assert.equal(after.status.get("backlash").state, "available");
});

test("direct effect upgrades use native state groups and damage links, and revocation removes the owned link", async t => {
  const effectItem = { type: "effect", name: "Ward", system: { actions: [{ id: "ht", type: "attribute" }, { id: "pay", type: "resource_change" }] } };
  const effectNodes = [
    { id: "ward", sourceUuid: "Item.ward", tierId: "base", points: 1, effect: { trigger: "equipped" } },
    { id: "toggle", sourceUuid: "Item.ward", tierId: "base", points: 1, effect: { trigger: "equipped_manual" } },
    { id: "hit", sourceUuid: "Item.ward", tierId: "base", points: 1, effect: { trigger: "damage", attackType: "melee", attackMode: " Corte ", minInjury: 2, chance: 75 } }
  ].map(node => ({ ...node, reward: effectItem }));
  const definition = { ...tree, system: { ...tree.system, nodes: effectNodes } };
  const armor = equipment("Actor.a.Item.direct-effects");
  armor.id = "direct-effects";
  armor.system.location = "equipped";
  const actor = Object.assign(armor.parent, { effects: [], async deleteEmbeddedDocuments(type, ids) {
    this.effects = this.effects.filter(effect => !ids.includes(effect.id));
  } });
  let id = 0;
  let sourceAvailable = false;
  const contexts = [];
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => `effect${++id}` } };
  globalThis.ui = { notifications: { error: message => assert.fail(message) } };
  globalThis.fromUuid = async uuid => uuid === definition.uuid ? definition : sourceAvailable ? effectItem : null;
  globalThis.game = { user: { isGM: true }, gum: {
    getEffectActions: system => system.actions,
    async applySingleEffect(source, targets, context) {
      contexts.push(context);
      actor.effects.push({ id: `active${++id}`, flags: { gum: { originItemId: context.originItemId,
        stateEffectGroupId: context.stateEffectGroupId, stateEffectLinkId: context.stateEffectLinkId, actionId: "ht" } } });
    }
  } };
  t.after(() => { for (const key of ["foundry", "fromUuid", "game", "ui"]) delete globalThis[key]; });
  assert.equal(validateTalentDefinition(tiers, effectNodes, "equipment"), null);
  await enrollInTalentTree(armor, definition.uuid);
  await adjustTalentBudget(armor, definition.uuid, 3);
  const ids = effectNodes.map(node => node.id);
  const quote = evaluateTalentDraft(definition.system, talentEnrollments(armor)[0], ids);
  const signature = talentPurchaseSignature("points", quote.pending);
  assert.equal(await purchaseTalents(armor, definition.uuid, ids, signature), "MissingUpgradeEffect");
  assert.equal(talentEnrollments(armor)[0].acquisitions.length, 0);
  sourceAvailable = true;
  assert.equal(await purchaseTalents(armor, definition.uuid, ids, signature), undefined);

  const [ward, toggle, hit] = talentEnrollments(armor)[0].acquisitions.map(entry => entry.effectLink);
  assert.equal(equipmentTalentOwnsEffect(armor, ward.collection, ward.id), true);
  assert.deepEqual(armor.system.eqp_modifiers, {});
  assert.equal(armor.system.onDamageEffects[hit.id].minInjury, 2);
  assert.equal(armor.system.onDamageEffects[hit.id].activationChance, 75);
  const links = { ...armor.system.onDamageEffects, old: { id: "old", effectUuid: "Item.old" } };
  assert.deepEqual(Object.keys(equipmentOnDamageEffects(links, "melee", "corte")), [hit.id, "old"]);
  assert.deepEqual(Object.keys(equipmentOnDamageEffects(links, "melee", "Estocada")), ["old"]);
  assert.deepEqual(Object.keys(equipmentOnDamageEffects(links, "ranged", "corte")), ["old"]);

  await syncItemStateEffects(armor);
  assert.deepEqual(actor.effects.map(effect => effect.flags.gum.stateEffectGroupId), [ward.id]);
  assert.deepEqual(contexts[0].durationOverride, { isPermanent: true });
  assert.equal(contexts[0].skipInstantEffects, true);
  assert.equal(await setStateEffectGroupActive(armor, toggle.id, true), true);
  assert.equal(actor.effects.length, 2);
  armor.system.location = "carried";
  await syncItemStateEffects(armor);
  assert.equal(actor.effects.length, 0);
  armor.system.location = "equipped";
  await syncItemStateEffects(armor);
  assert.equal(actor.effects.length, 2);
  const effects = armor.system.stateEffectGroups[ward.id].effects;
  effects.manual = { effectUuid: "Item.extra" };
  assert.equal(await revokeTalent(armor, definition.uuid, "ward"), "BrokenAttachment");
  assert.equal(armor.system.stateEffectGroups[ward.id].effects.manual.effectUuid, "Item.extra");
  delete effects.manual;
  assert.equal(await revokeTalent(armor, definition.uuid, "ward"), undefined);
  await syncItemStateEffects(armor);
  assert.deepEqual(actor.effects.map(effect => effect.flags.gum.stateEffectGroupId), [toggle.id]);
  assert.equal(await revokeTalent(armor, definition.uuid, "hit"), undefined);
  assert.deepEqual(armor.system.onDamageEffects, {});
});

test("purchases install onto one piece, preserve native effects and carry progress with the item", async t => {
  let id = 0;
  let visible = true;
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => `upgrade${++id}` } };
  globalThis.fromUuid = async () => visible ? tree : null;
  globalThis.game = { user: { isGM: true } };
  t.after(() => { for (const key of ["foundry", "fromUuid", "game"]) delete globalThis[key]; });
  const first = equipment("Actor.a.Item.first");
  const second = equipment("Actor.a.Item.second");
  second.system.quantity = 2;
  assert.equal(await enrollInTalentTree(second, tree.uuid), "SingleEquipment");
  second.system.quantity = 1;
  await enrollInTalentTree(first, tree.uuid);
  await enrollInTalentTree(second, tree.uuid);
  await adjustTalentBudget(first, tree.uuid, 3);
  const ids = ["reinforcement", "lining"];
  const draft = evaluateTalentDraft(tree.system, talentEnrollments(first)[0], ids);
  const signature = talentPurchaseSignature("points", draft.pending);
  assert.equal(await purchaseTalents(first, tree.uuid, ids, signature), undefined);
  assert.ok(hasEquipmentGrantRelevantChange(first.lastUpdate));
  const paid = talentEnrollments(first)[0];
  assert.deepEqual(paid.acquisitions.map(entry => entry.points), [1, 2]);
  assert.equal(equipmentTalentOwnsModifier(first, paid.acquisitions[0].modifierId), true);
  assert.deepEqual(second.system.eqp_modifiers, {});
  assert.equal(talentEnrollments(second)[0].grants.points, 0);
  assert.equal(resolveEquipment(first.system).drLocations.torso.base, 4);
  assert.equal(resolveEquipment(first.system).cost.unitFinal, 150);
  assert.equal(collectActiveEquipmentGrantedEffects(first.system).length, 0);
  assert.deepEqual(collectActiveEquipmentGrantedEffects({ ...first.system, location: "equipped" }).map(grant => grant.effectUuid), ["Item.warmth"]);
  assert.equal(await revokeTalent(first, tree.uuid, "reinforcement"), "DependentTalent");

  visible = false;
  const transferred = equipment("Actor.b.Item.copied", first.toObject());
  const transferredRecord = talentEnrollments(transferred)[0];
  const portableTree = await getEnrolledTalentTree(transferred, transferredRecord);
  assert.equal(portableTree.system.scope, "equipment");
  assert.equal(evaluateTalentDraft(portableTree.system, transferredRecord, []).status.get("lining").state, "acquired");
  assert.equal(await revokeTalent(transferred, tree.uuid, "lining"), undefined);
  assert.equal(evaluateTalentDraft(portableTree.system, talentEnrollments(transferred)[0], []).balance, 2);
  assert.equal(collectActiveEquipmentGrantedEffects({ ...transferred.system, location: "equipped" }).length, 0);
  assert.equal(Object.keys(first.system.eqp_modifiers).length, 2);
});

test("equipment grants preserve native ability definitions and price cursed gear independently", () => {
  const rewards = [
    { id: "light", level: -1, energy: { source: "fp", cost: 2 }, reward: { type: "spell", name: "Light", system: { skill_level: 1, points: 4, difficulty: "M" } } },
    { id: "bolt", level: 2, energy: { source: "charges", cost: 1 }, reward: { type: "power", name: "Bolt", system: { level: 1, can_level: true, points: 5, points_per_level: 3, points_skill: 2 } } },
    { id: "ward", level: 2, reward: { type: "advantage", name: "Ward", system: { can_level: true, level: 1, points_per_level: 3 } } },
    { id: "curse", reward: { type: "disadvantage", name: "Curse", system: { points: -10, passiveEffects: { curse: { effectUuid: "Item.curse" } } } } }
  ].map(node => ({ ...node, points: 1, tierId: "base" }));
  rewards[3].budget = "quantity";
  rewards[3].choices = 2;
  const definition = { ...tree.system, mode: "mixed", nodes: rewards };
  assert.equal(validateTalentDefinition(tiers, rewards, "equipment", "mixed"), null);
  assert.equal(validateTalentDefinition(tiers, [rewards[3]]), "UnsupportedReward");
  const plan = evaluateTalentDraft(definition, { grants: { points: 20, quantity: 2 }, acquisitions: [] }, rewards.map(node => node.id));
  assert.equal(plan.budgets.points.drafted, 20);
  assert.equal(plan.budgets.quantity.drafted, 2);
  assert.deepEqual([...plan.pending.values()].map(entry => entry.itemPoints), [1, 13, 6, -10]);
  assert.equal(evaluateTalentDraft({ ...definition, mode: "quantity" }, { grants: { quantity: 1 } }, ["bolt"]).status.get("bolt").itemPoints, 13);
  const light = plan.pending.get("light").reward.system;
  assert.equal(light.skill_level, -1);
  assert.equal(normalizeMagicConsumptionGroups(light.consumptionGroups)[0].sources[0].type, "fp");
  assert.equal(plan.pending.get("ward").reward.system.level, 2);
  assert.equal(plan.pending.get("curse").reward.system.passiveEffects.curse.effectUuid, "Item.curse");

  const legacy = { nodeId: "light", points: 1, level: -1, ability: { reward: rewards[0].reward } };
  const acquired = evaluateTalentDraft(definition, { grants: { points: 1 }, acquisitions: [legacy] }, []);
  assert.equal(acquired.status.get("light").itemPoints, 1);
});

test("equipment abilities follow equip, transfer and undo, and spend the originating item's charges", async t => {
  let id = 0;
  const definition = { ...tree, system: { ...tree.system, nodes: [{ id: "light", tierId: "base", points: 1, sourceUuid: "Item.light",
    energy: { source: "charges", cost: 2 }, reward: { type: "spell", name: "Light", system: { skill_level: 0, points: 2 } } }] } };
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => `grant${++id}` } };
  globalThis.fromUuid = async () => definition;
  globalThis.game = { user: { isGM: true } };
  t.after(() => { for (const key of ["foundry", "fromUuid", "game"]) delete globalThis[key]; });
  class Items extends Map { [Symbol.iterator]() { return this.values(); } }
  function wearer(uuid, piece) {
    const actor = { uuid, isOwner: true, documentName: "Actor", items: new Items(),
      async createEmbeddedDocuments(type, docs) {
        for (const doc of docs) {
          const created = { ...doc, id: `item${++id}`, parent: this };
          this.items.set(created.id, created);
        }
      },
      async deleteEmbeddedDocuments(type, ids) { for (const id of ids) this.items.delete(id); }
    };
    piece.id = `gear${++id}`;
    piece.parent = actor;
    actor.items.set(piece.id, piece);
    return actor;
  }
  const ring = equipment("Actor.a.Item.ring");
  Object.assign(ring.system, { uses_mode: "charges", max_uses: 3, current_uses: 0 });
  const first = wearer("Actor.a", ring);
  await enrollInTalentTree(ring, definition.uuid);
  await adjustTalentBudget(ring, definition.uuid, 2);
  const draft = evaluateTalentDraft(definition.system, talentEnrollments(ring)[0], ["light"]);
  assert.equal(await purchaseTalents(ring, definition.uuid, ["light"], talentPurchaseSignature("points", draft.pending)), undefined);
  assert.equal(talentEnrollments(ring)[0].acquisitions[0].itemPoints, 2);
  await syncEquipmentAbilities(first);
  assert.equal(first.items.size, 1);

  ring.system.location = "equipped";
  await Promise.all([syncEquipmentAbilities(first), syncEquipmentAbilities(first)]);
  const [spell] = [...first.items].filter(equipmentAbilityOrigin);
  assert.equal(first.items.size, 2);
  assert.equal(spell.name, "Light");
  assert.equal(activeEquipmentAbility(spell).equipment, ring);
  const attempts = await Promise.all([spendEquipmentAbilityCharge(spell, first), spendEquipmentAbilityCharge(spell, first)]);
  assert.deepEqual(attempts, [true, false]);
  assert.equal(ring.system.current_uses, 2);

  ring.system.location = "carried";
  assert.equal(activeEquipmentAbility(spell), null);
  await syncEquipmentAbilities(first);
  assert.equal(first.items.size, 1);

  const moved = equipment("Actor.b.Item.ring", ring.toObject());
  const second = wearer("Actor.b", moved);
  first.items.delete(ring.id);
  moved.system.location = "equipped";
  await syncEquipmentAbilities(second);
  const [transferredSpell] = [...second.items].filter(equipmentAbilityOrigin);
  assert.equal(activeEquipmentAbility(transferredSpell).equipment, moved);
  assert.equal(moved.system.current_uses, 2);
  assert.equal(await revokeTalent(moved, definition.uuid, "light"), undefined);
  await syncEquipmentAbilities(second);
  assert.equal(second.items.size, 1);
});

test("weighted choices and native points open mixed tiers by number acquired and refund the recorded currency", async t => {
  let id = 0;
  const effectItem = { name: "Ward", type: "effect", system: { actions: [{ id: "ht", type: "attribute" }] } };
  const effectNode = { id: "ward", tierId: "third", sourceUuid: "Item.ward", points: 4, reward: effectItem };
  const mixedNodes = [{ ...nodes[0], budget: "quantity", choices: 3 }, ...nodes.slice(1), effectNode];
  const mixedTiers = [...tiers, { id: "third", threshold: 2 }];
  const definition = { ...tree, system: { ...tree.system, mode: "mixed", nodes: mixedNodes, tiers: mixedTiers } };
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => `upgrade${++id}` } };
  globalThis.fromUuid = async uuid => uuid === definition.uuid ? definition : effectItem;
  globalThis.game = { user: { isGM: true }, gum: { getEffectActions: system => system.actions } };
  t.after(() => { for (const key of ["foundry", "fromUuid", "game"]) delete globalThis[key]; });
  const armor = equipment("Actor.a.Item.mixed");
  assert.equal(validateTalentDefinition(mixedTiers, mixedNodes, "equipment", "mixed"), null);
  await enrollInTalentTree(armor, definition.uuid);
  assert.equal(await adjustTalentBudget(armor, definition.uuid, 3), "InvalidGrant");
  await adjustTalentBudget(armor, definition.uuid, 6, "points");
  await adjustTalentBudget(armor, definition.uuid, 3, "quantity");
  const record = talentEnrollments(armor)[0];
  const first = evaluateTalentDraft(definition.system, record, ["reinforcement"]);
  assert.equal(first.status.get("ward").reason, "NeedsInvestment");
  assert.equal(first.status.get("ward").amount, 1);
  const ids = ["reinforcement", "lining", "ward"];
  const plan = evaluateTalentDraft(definition.system, record, ids);
  assert.equal(plan.valid, true);
  assert.equal(plan.budgets.points.drafted, 6);
  assert.equal(plan.budgets.quantity.drafted, 3);
  assert.equal(await purchaseTalents(armor, definition.uuid, ids, talentPurchaseSignature("mixed", plan.pending)), undefined);
  assert.equal(await adjustTalentBudget(armor, definition.uuid, -1, "quantity"), "InsufficientBudgetToRemove");
  assert.equal(await revokeTalent(armor, definition.uuid, "ward"), undefined);
  const after = evaluateTalentDraft(definition.system, talentEnrollments(armor)[0], []);
  assert.equal(after.budgets.points.available, 4);
  assert.equal(after.budgets.quantity.available, 0);

  const legacy = { grants: { points: 5, quantity: 3 }, definition: { system: { mode: "points" } },
    acquisitions: [{ nodeId: "reinforcement", points: 5 }] };
  const historic = evaluateTalentDraft(definition.system, legacy, []);
  assert.equal(historic.budgets.points.spent, 5);
  assert.equal(historic.budgets.quantity.available, 3);
  assert.equal(historic.status.get("reinforcement").budget, "points");
});

test("charge purchases check effective capacity, including an empty battery in the same draft", async t => {
  const battery = { ...nodes[0], id: "battery", level: 1, reward: { type: "eqp_modifier", name: "Battery",
    system: { points: 1, features_data: { supply: { id: "supply", type: "equipment_property", path: "max_uses",
      reserveType: "spell", operation: "set", value: 3 } } } } };
  const spell = { id: "light", sourceUuid: "Item.light", tierId: "base", energy: { source: "charges", cost: 2 },
    reward: { type: "spell", name: "Light", system: { points: 2 } } };
  const definition = { ...tree, system: { ...tree.system, nodes: [battery,spell] } };
  const record = { uuid: tree.uuid, grants: { points: 10 }, acquisitions: [] };
  const item = equipment("Item.charges", { records: [record], system: { quantity: 1, eqp_modifiers: {} } });
  let serial = 0;
  globalThis.game = { user: { isGM: true } };
  globalThis.fromUuid = async () => definition;
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => "id" + (++serial) } };
  t.after(() => { for (const key of ["foundry","game","fromUuid"]) delete globalThis[key]; });
  const plan = ids => evaluateSubjectTalents(item,definition.system,talentEnrollments(item)[0],ids);
  const buy = ids => purchaseTalents(item,tree.uuid,ids,talentPurchaseSignature("points",plan(ids).pending));
  assert.equal(plan([]).status.get("light").reason, "EquipmentNeedsCharges");
  assert.equal(await buy(["light"]), "EquipmentNeedsCharges");
  Object.assign(item.system, { uses_mode: "charges", max_uses: 1, current_uses: 1 });
  assert.equal(await buy(["light"]), "EquipmentChargeCapacity");
  assert.equal(plan([]).spent, 0);
  Object.assign(item.system, { uses_mode: "quantity", current_uses: 3 });
  assert.equal(plan(["battery"]).status.get("light").state, "available");
  assert.equal(await buy(["battery","light"]), undefined);
  assert.equal(resolveEquipment(item.system).uses.remaining, 0);
  assert.equal(await revokeTalent(item,tree.uuid,"battery"), "ChargeCapacityInUse");
  assert.equal(await revokeTalent(item,tree.uuid,"light"), undefined);
  const update = item.update;
  item.update = async () => {};
  assert.equal(await revokeTalent(item,tree.uuid,"battery"), "TalentRemovalFailed");
  // Simulate a hook allowing only the flag write, then only the modifier deletion.
  const key = talentEnrollments(item)[0].acquisitions[0].modifierId;
  for (const field of ["flags.gum.talentTrees", "system.eqp_modifiers.-=" + key]) {
    item.update = async function(changes) {
      this.update = update;
      await this.update({ [field]: changes[field] });
    };
    assert.equal(await revokeTalent(item,tree.uuid,"battery"), "TalentRemovalFailed");
    assert.ok(item.system.eqp_modifiers[key]);
    assert.equal(plan([]).spent, 1);
  }
  item.update = update;
  assert.equal(await revokeTalent(item,tree.uuid,"battery"), undefined);
});

test("a replaced modifier remains reserved across trees but permits further ranks", async t => {
  const rank = (id,sourceUuid,replaces) => ({ ...nodes[0], id, sourceUuid, replaces });
  const first = rank("I","Item.a"), second = rank("II","Item.b","I"), third = rank("III","Item.a","II");
  const duplicate = rank("duplicate","Item.a");
  const definition = { ...tree, system: { ...tree.system, nodes: [first,second,third,duplicate] } };
  const other = { ...tree, uuid: "Item.other", system: { ...tree.system, nodes: [duplicate] } };
  const records = [definition,other].map(d => ({ uuid: d.uuid, grants: { points: 15 }, acquisitions: [] }));
  const item = equipment("Item.blade", { records, system: { quantity: 1, eqp_modifiers: {} } });
  let serial = 0;
  globalThis.game = { user: { isGM: true } };
  globalThis.fromUuid = async uuid => uuid === other.uuid ? other : definition;
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => "id" + (++serial) } };
  t.after(() => { for (const key of ["foundry","game","fromUuid"]) delete globalThis[key]; });
  const buy = (ids,i = 0) => {
    const d = [definition,other][i];
    const draft = evaluateTalentDraft(d.system,talentEnrollments(item)[i],ids);
    return purchaseTalents(item,d.uuid,ids,talentPurchaseSignature("points",draft.pending));
  };
  assert.equal(await buy(["I","II","duplicate"]), "ReservedTalentModifier");
  assert.equal(await buy(["I","II","III"]), undefined);
  assert.equal(await revokeTalent(item,tree.uuid,"III"), undefined);
  assert.equal(await buy(["duplicate"]), "ReservedTalentModifier");
  assert.equal(await buy(["duplicate"],1), "ReservedTalentModifier");
  assert.equal(await revokeTalent(item,tree.uuid,"II"), undefined);
  assert.deepEqual(Object.values(item.system.eqp_modifiers).map(m => m.source_uuid), ["Item.a"]);
});

test("refused budget changes and mismatched origins never count as successful upgrades", async t => {
  const definition = structuredClone(tree);
  definition.system.nodes[1].replaces = "reinforcement";
  globalThis.game = { user: { isGM: true } };
  globalThis.fromUuid = async () => definition;
  let serial = 0;
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => "id" + (++serial) } };
  t.after(() => { for (const key of ["foundry","game","fromUuid"]) delete globalThis[key]; });
  const item = equipment("Item.armor");
  await enrollInTalentTree(item, tree.uuid);
  await adjustTalentBudget(item, tree.uuid, 6);
  item.setFlag = async () => {};
  assert.equal(await adjustTalentBudget(item, tree.uuid, 2), "TalentWriteFailed");
  assert.equal(talentEnrollments(item)[0].grants.points, 6);
  const buy = id => {
    const draft = evaluateTalentDraft(definition.system, talentEnrollments(item)[0], [id]);
    return purchaseTalents(item, tree.uuid, [id], talentPurchaseSignature("points", draft.pending));
  };
  assert.equal(await buy("reinforcement"), undefined);
  const modifier = item.system.eqp_modifiers.id1;
  modifier.talentGrant.treeUuid = "Item.other";
  const before = item.toObject();
  assert.equal(await buy("lining"), "TalentOriginMismatch");
  assert.equal(await revokeTalent(item, tree.uuid, "reinforcement"), "TalentOriginMismatch");
  assert.deepEqual(item.toObject(), before);
  delete modifier.talentGrant;
  const records = item.getFlag();
  records.push({ uuid: "other", acquisitions: [{ nodeId: "extra", modifierId: "id1" }] });
  assert.equal(await revokeTalent(item, tree.uuid, "reinforcement"), "InvalidLedger");
  records.pop();
  assert.equal(await revokeTalent(item, tree.uuid, "reinforcement"), undefined);
});
