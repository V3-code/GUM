import test from "node:test";
import assert from "node:assert/strict";
import { createGumApi } from "../module/api/gum-api.mjs";
import { createGumEffectRegionBehaviorType } from "../module/integrations/scene-effect-integration.mjs";

const clone = value => structuredClone(value);
const getPath = (target, path) => path.split(".").reduce((value, part) => value?.[part], target);
const setPath = (target, path, value) => {
  const parts = path.split(".");
  const key = parts.pop();
  const parent = parts.reduce((object, part) => object[part] ??= {}, target);
  parent[key] = value;
};
const merge = (base, source) => {
  const result = clone(base);
  for (const [key, value] of Object.entries(source || {})) {
    if (value && typeof value === "object" && !Array.isArray(value)) result[key] = merge(result[key] || {}, value);
    else result[key] = value;
  }
  return result;
};

let randomId = 0;
globalThis.foundry = { utils: {
  deepClone: clone,
  duplicate: clone,
  mergeObject: (base, source) => merge(base, source),
  getProperty: getPath,
  setProperty: setPath,
  randomID: () => `application-${++randomId}`
} };
globalThis.CONST = {
  ACTIVE_EFFECT_CHANGE_TYPES: { ADD: 2 },
  ACTIVE_EFFECT_MODES: { ADD: 2, OVERRIDE: 5 }
};
globalThis.CONFIG = { statusEffects: [] };
globalThis.game = {
  combat: null,
  time: { worldTime: 10 },
  users: [],
  release: { generation: 13 },
  settings: { get: () => "publicroll" },
  macros: { getName: () => null }
};
globalThis.ui = { notifications: { warn() {}, error() {} } };
globalThis.ChatMessage = {
  getSpeaker: () => ({}),
  create: async () => {},
  getWhisperRecipients: () => []
};
globalThis.Roll = class {
  constructor(formula) { this.formula = formula; this.total = Number(formula) || 0; }
  async evaluate() { return this; }
  async toMessage() {}
};
if (!String.prototype.slugify) {
  Object.defineProperty(String.prototype, "slugify", {
    configurable: true,
    value() { return this.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); }
  });
}

const { applySingleEffect, getEffectActions } = await import("../scripts/effects-engine.js");
const { syncPassiveItemEffects } = await import("../module/services/passive-item-effect-service.mjs");

function makeActor({ createDelay = 0 } = {}) {
  let nextEffectId = 0;
  const actor = {
    id: `actor-${Math.random()}`,
    uuid: `Actor.${Math.random()}`,
    isToken: false,
    system: { attributes: { hp: { value: 10 } }, spell_reserves: {}, power_reserves: {}, combat: { combat_meters: {} } },
    items: [],
    effects: [],
    sheet: { render() {} },
    getRollData: () => ({}),
    async update(changes) {
      for (const [path, value] of Object.entries(changes)) setPath(this, path, value);
    },
    async createEmbeddedDocuments(_type, documents) {
      if (createDelay) await new Promise(resolve => setTimeout(resolve, createDelay));
      const created = documents.map(data => {
        const document = {
          id: `ae-${++nextEffectId}`,
          ...clone(data),
          async update(updateData) {
            for (const [path, value] of Object.entries(clone(updateData))) {
              if (path.includes(".")) setPath(this, path, value);
              else this[path] = value;
            }
          }
        };
        this.effects.push(document);
        return document;
      });
      return created;
    },
    async deleteEmbeddedDocuments(_type, ids) {
      this.effects = this.effects.filter(effect => !ids.includes(effect.id));
    }
  };
  return actor;
}

function makeEffect(mode, actions, duration = { isPermanent: true, inCombat: false, _uiMode: "permanent" }) {
  return {
    id: `effect-${mode}`,
    uuid: `Item.effect-${mode}-${Math.random()}`,
    name: `Effect ${mode}`,
    img: "icons/svg/aura.svg",
    system: { conditionStackingMode: mode, tokenIconPolicy: "never", duration, actions }
  };
}

const attributeAction = (value = 1) => ({
  id: "attribute-action",
  type: "attribute",
  path: "system.attributes.st.passive",
  operation: "ADD",
  value,
  value_mode: "fixed",
  attribute_chat_visibility: "none"
});

test("manual region applies damage, resource and persistent actions to the event token", async t => {
  const previous = { game, ChatMessage, Hooks:globalThis.Hooks, Roll };
  t.after(() => Object.assign(globalThis, previous));
  const actor = makeActor();
  const token = { documentName:"Token", id:"victim", uuid:"Scene.test.Token.victim", actor };
  const effect = Object.assign(makeEffect("unique", [
    { id:"trap", type:"damage_roll", damage_formula:"1d6", damage_type:"cor" },
    { id:"heal", type:"resource_change", category:"hp", value:1, chat_notice:false },
    attributeAction(2)
  ]), { documentName:"Item", type:"effect" });
  const messages = [];
  globalThis.ChatMessage = { ...ChatMessage, create:async data => { messages.push(data); return data; } };
  globalThis.Hooks = { callAll() {} };
  globalThis.Roll = class extends previous.Roll {
    constructor(formula) {
      super(formula);
      if (formula === "1d6") this.total = 4;
      this.dice = [{results:[{result:this.total}]}];
    }
  };
  globalThis.game = { ...game, release:{generation:14}, user:{id:"gm",isGM:true},
    users:[{id:"gm",isGM:true,active:true}], i18n:{localize:key=>key}, gum:{} };
  // Use the non-resisted branch of the public API with the real effect engine.
  game.gum.api = createGumApi({
    resolveUuid:async uuid => uuid === effect.uuid ? effect : null,
    dependencies:{applyEffectWithResistance:applySingleEffect}
  });
  const Behavior = createGumEffectRegionBehaviorType({
    foundryRef:{data:{regionBehaviors:{RegionBehaviorType:class {}}}},
    constRef:{REGION_EVENTS:{TOKEN_ENTER:"tokenEnter", TOKEN_TURN_START:"tokenTurnStart"}}
  });
  const behavior = Object.assign(new Behavior(), {
    region:{uuid:"Scene.test.Region.trap"}, effectUuid:effect.uuid,
    sourceTokenUuid:null, instantTrigger:"on_enter", actionIds:new Set()
  });
  const event = {name:"tokenEnter",data:{token},user:{isSelf:true}};
  const result = await behavior._handleRegionEvent(event);
  assert.equal(result?.targets[0].actor,actor);
  assert.equal(messages.length,1);
  assert.equal(messages[0].rolls[0].total,4);
  assert.match(messages[0].content,/apply-damage-button/);
  assert.match(messages[0].content,/Scene\.test\.Token\.victim/);
  assert.equal(actor.system.attributes.hp.value,11);
  assert.equal(actor.effects.length,1);
  assert.equal(actor.effects[0].flags.gum.sceneTrigger.sourceUuid,behavior.region.uuid);
  behavior.actionIds = new Set(["trap"]);
  await behavior._handleRegionEvent({...event,name:"tokenTurnStart"});
  assert.equal(messages.length,2);
  assert.equal(actor.system.attributes.hp.value,11);
  await behavior._handleRegionEvent({...event,user:{id:"player",isSelf:false}});
  assert.equal(messages.length,3, "active GM handles player moves");
  game.user = {id:"player",isGM:false};
  await behavior._handleRegionEvent({...event,user:{id:"player",isSelf:true}});
  assert.equal(messages.length,3, "mover does not also roll");
});

test("unique deduplica persistentes diretos, mas repete ações pontuais", async () => {
  const actor = makeActor();
  const effect = makeEffect("unique", [
    attributeAction(2),
    { id: "hp-action", type: "resource_change", category: "hp", value: 1, chat_notice: false }
  ]);
  const targets = [{ actor }];

  await applySingleEffect(effect, targets, { actor, origin: effect });
  await applySingleEffect(effect, targets, { actor, origin: effect });

  assert.equal(actor.effects.length, 1);
  assert.equal(actor.system.attributes.hp.value, 12);
  assert.equal(actor.effects[0].flags.gum.stackingDomain, "direct");
  assert.equal(actor.effects[0].flags.gum.stackingMode, "unique");
  assert.ok(actor.effects[0].flags.gum.applicationId);
});

test("an integration can request the standard token icon carrier without bypassing the effect engine", async () => {
  const actor = makeActor();
  const effect = makeEffect("unique", [attributeAction()]);

  await applySingleEffect(effect, [{ actor }], { actor, origin: effect, tokenIconPolicyOverride: "always" });

  assert.equal(actor.effects.length, 1);
  assert.equal(actor.effects[0].img, effect.img);
  assert.equal(actor.effects[0].showIcon, 2);
  assert.deepEqual(actor.effects[0].statuses, ["effect-unique-a1"]);
  assert.equal(actor.effects[0].flags.core.statusId, "effect-unique-a1");
});

test("Emanação cria um controlador inerte e transmite o efeito inteiro sem ícone genérico nos afetados", async () => {
  const previousGeneration = game.release.generation;
  const previousRegion = CONFIG.Region;
  game.release.generation = 14;
  CONFIG.Region = { documentClass: { createTokenEmanation() {} } };
  try {
    const emitter = makeActor();
    const affected = makeActor();
    const effect = makeEffect("unique", [
      attributeAction(2),
      { id: "hp-action", type: "resource_change", category: "hp", value: -1, chat_notice: false }
    ]);
    effect.system.dynamicRegion = { enabled: true };
    effect.system.tokenIconPolicy = "always";

    await applySingleEffect(effect, [{ actor: emitter }], { actor: emitter, origin: effect });
    assert.equal(emitter.effects.length, 1);
    assert.equal(emitter.effects[0].flags.gum.actionType, "dynamic_region");
    assert.equal(emitter.effects[0].flags.gum.dynamicRegionController, true);
    assert.equal(emitter.system.attributes.hp.value, 10, "instant actions must wait for the Emanation");

    await applySingleEffect(effect, [{ actor: affected }], {
      actor: emitter,
      origin: effect,
      skipDynamicRegionController: true,
      gumFlags: { dynamicRegionGrant: { sourceUuid: "Scene.s.Region.aura" } },
      durationOverride: { isPermanent: true, inCombat: false }
    });
    assert.equal(affected.effects.length, 1);
    assert.equal(affected.effects[0].flags.gum.actionType, "attribute");
    assert.equal(affected.effects[0].flags.gum.dynamicRegionGrant.sourceUuid, "Scene.s.Region.aura");
    assert.equal(affected.effects[0].img, null);
    assert.equal(affected.effects[0].showIcon, 0);
    assert.equal(affected.system.attributes.hp.value, 9);

    const passiveActor = makeActor();
    const passiveItem = {
      id: "aura-item",
      uuid: `${passiveActor.uuid}.Item.aura-item`,
      parent: passiveActor,
      system: { passiveEffects: { aura: { effectUuid: effect.uuid } } }
    };
    const passiveOptions = {
      resolveUuid: async () => effect,
      getActions: getEffectActions,
      applyEffect: applySingleEffect,
      buildTargets: targetActor => [{ actor: targetActor }]
    };
    await syncPassiveItemEffects(passiveItem, { ...passiveOptions, mode: "initial" });
    await syncPassiveItemEffects(passiveItem, passiveOptions);
    assert.equal(passiveActor.effects.length, 1);
    assert.equal(passiveActor.effects[0].flags.gum.actionType, "dynamic_region");
    assert.equal(passiveActor.effects[0].flags.gum.passiveEffectLinkId, "aura");
  } finally {
    game.release.generation = previousGeneration;
    if (previousRegion === undefined) delete CONFIG.Region;
    else CONFIG.Region = previousRegion;
  }
});

test("alteração de registro de combate alcança a integridade vinculada do equipamento", async () => {
  const actor = makeActor();
  const equipmentSystem = {
    quantity: 1,
    item_hp: 12,
    item_hp_current: 8,
    item_dr: 3,
    integrity_record_enabled: true,
    current_uses: 2,
    max_uses: 6
  };
  const equipment = {
    id: "shield",
    name: "Escudo",
    type: "equipment",
    system: clone(equipmentSystem),
    _source: { system: clone(equipmentSystem) },
    async update(changes) {
      for (const [path, value] of Object.entries(changes)) {
        setPath(this, path, value);
        setPath(this._source, path.replace(/^system\./, "system."), value);
      }
    }
  };
  actor.items.push(equipment);
  const effect = makeEffect("unique", [{
    id: "integrity-action",
    type: "resource_change",
    category: "combat_tracker",
    name: "Escudo",
    value: -3,
    chat_notice: false
  }]);

  await applySingleEffect(effect, [{ actor }], { actor, origin: effect });

  assert.equal(equipment.system.item_hp_current, 5);
  assert.equal(equipment.system.current_uses, 2);
});

test("stack cria uma cópia por aplicação e fontes administradas ignoram a deduplicação genérica", async () => {
  const stackedActor = makeActor();
  const stacked = makeEffect("stack", [attributeAction()]);
  await applySingleEffect(stacked, [{ actor: stackedActor }]);
  await applySingleEffect(stacked, [{ actor: stackedActor }]);
  assert.equal(stackedActor.effects.length, 2);

  const managedActor = makeActor();
  const managed = makeEffect("unique", [attributeAction()]);
  await applySingleEffect(managed, [{ actor: managedActor }], { source: "passiveItem", stackingDomain: "managed", passiveEffectLinkId: "first-link" });
  await applySingleEffect(managed, [{ actor: managedActor }], { source: "passiveItem", stackingDomain: "managed" });
  assert.equal(managedActor.effects.length, 2);
  assert.ok(managedActor.effects.every(effect => effect.flags.gum.stackingDomain === "managed"));
  assert.equal(managedActor.effects[0].flags.gum.passiveEffectLinkId, "first-link");
});

test("a sincronização pós-importação aplica uma vez o passivo escalado pelo nível do item", async () => {
  const actor = makeActor();
  const effect = makeEffect("unique", [{
    ...attributeAction(1),
    value_mode: "per_origin_level"
  }]);
  const item = {
    id: "magery",
    uuid: `${actor.uuid}.Item.magery`,
    name: "Magery",
    parent: actor,
    system: { level: 2, passiveEffects: { st: { effectUuid: effect.uuid } } }
  };

  const options = {
    mode: "initial",
    resolveUuid: async uuid => uuid === effect.uuid ? effect : null,
    getActions: getEffectActions,
    applyEffect: applySingleEffect,
    buildTargets: targetActor => [{ actor: targetActor }]
  };
  await syncPassiveItemEffects(item, options);
  await syncPassiveItemEffects(item, { ...options, mode: "reconcile" });

  assert.equal(actor.effects.length, 1);
  assert.equal(actor.effects[0].changes[0].value, 2);
  assert.equal(actor.effects[0].origin, item.uuid);
  assert.equal(actor.effects[0].flags.gum.originItemId, item.id);
  assert.equal(actor.effects[0].flags.gum.passiveEffectLinkId, "st");
});

test("refresh recalcula a cópia existente e reinicia sua duração", async () => {
  const actor = makeActor();
  const effect = makeEffect("refresh", [attributeAction(1)], { isPermanent: false, inCombat: false, unit: "seconds", value: 30 });
  await applySingleEffect(effect, [{ actor }]);
  const originalId = actor.effects[0].id;
  const originalApplicationId = actor.effects[0].flags.gum.applicationId;
  assert.equal(actor.effects[0].duration.startTime, 10);
  assert.equal(actor.effects[0].changes[0].value, 1);

  game.time.worldTime = 25;
  effect.system.actions[0].value = 4;
  await applySingleEffect(effect, [{ actor }]);

  assert.equal(actor.effects.length, 1);
  assert.equal(actor.effects[0].id, originalId);
  assert.equal(actor.effects[0].duration.startTime, 25);
  assert.equal(actor.effects[0].changes[0].value, 4);
  assert.notEqual(actor.effects[0].flags.gum.applicationId, originalApplicationId);
});

test("condições compartilham proprietários sem se misturar com aplicação direta", async () => {
  const actor = makeActor();
  const effect = makeEffect("unique", [attributeAction()]);
  await applySingleEffect(effect, [{ actor }], { source: "condition", conditionId: "condition-1" });
  await applySingleEffect(effect, [{ actor }], { source: "condition", conditionId: "condition-2" });
  await applySingleEffect(effect, [{ actor }], { stackingDomain: "direct" });

  assert.equal(actor.effects.length, 2);
  const conditionEffect = actor.effects.find(entry => entry.flags.gum.stackingDomain === "condition");
  assert.deepEqual(conditionEffect.flags.gum.conditionIds, ["condition-1", "condition-2"]);
  assert.ok(actor.effects.some(entry => entry.flags.gum.stackingDomain === "direct"));
});

test("aplicações unique concorrentes são serializadas", async () => {
  const actor = makeActor({ createDelay: 10 });
  const effect = makeEffect("unique", [attributeAction()]);
  await Promise.all([
    applySingleEffect(effect, [{ actor }]),
    applySingleEffect(effect, [{ actor }])
  ]);
  assert.equal(actor.effects.length, 1);
});

test("region lifetimes survive overlaps and rapid exits without losing instant policies", async t => {
  const previous = globalThis.game;
  t.after(() => globalThis.game = previous);
  const actor = makeActor({createDelay:5});
  const token = {documentName:"Token",uuid:"Scene.s.Token.a",actor};
  const effect = Object.assign(makeEffect("unique",[
    attributeAction(2), {id:"heal",type:"resource_change",category:"hp",value:1,chat_notice:false}
  ]), {type:"effect",documentName:"Item"});
  const gm = {id:"gm",isGM:true,active:true};
  globalThis.game = {...previous, user:gm, users:[gm], gum:{api:createGumApi({
    resolveUuid:async () => effect, dependencies:{applyEffectWithResistance:applySingleEffect}
  })}};
  const Behavior = createGumEffectRegionBehaviorType({
    foundryRef:{data:{regionBehaviors:{RegionBehaviorType:class {}}}},
    constRef:{REGION_EVENTS:{TOKEN_ENTER:"tokenEnter",TOKEN_EXIT:"tokenExit",TOKEN_MOVE_IN:"tokenMoveIn",
      TOKEN_MOVE_OUT:"tokenMoveOut",TOKEN_TURN_START:"tokenTurnStart",TOKEN_TURN_END:"tokenTurnEnd"}}
  });
  const make = id => Object.assign(new Behavior(),{
    parent:{uuid:"Region.r.RegionBehavior."+id},region:{uuid:"Region.r", tokens:new Set()},
    effectUuid:effect.uuid,events:new Set(["tokenEnter","tokenMoveIn","tokenExit","tokenMoveOut"]),
    removeOnExit:true,instantPolicy:"event"
  });
  const a = make("a"), b = make("b");
  const fire = (behavior,name,movement={}) => behavior._handleRegionEvent({name,data:{token,movement}});
  const movement = {};
  await Promise.all([fire(a,"tokenEnter",movement),fire(b,"tokenEnter",movement),fire(a,"tokenMoveIn",movement)]);
  assert.equal(actor.system.attributes.hp.value,11);
  assert.equal(actor.effects.length,1);
  assert.deepEqual(actor.effects[0].flags.gum.dynamicRegionGrant.sourceUuids,[a.parent.uuid,b.parent.uuid]);
  await Promise.all([fire(a,"tokenExit"),fire(b,"tokenExit")]);
  assert.equal(actor.effects.length,0);
  await Promise.all([fire(a,"tokenEnter"),fire(a,"tokenExit")]);
  assert.equal(actor.effects.length,0);
  assert.equal(actor.system.attributes.hp.value,12);
  game.combat = {id:"combat",started:true,round:2,turn:0};
  a.instantPolicy = b.instantPolicy = "turn";
  await fire(a,"tokenEnter");
  await fire(b,"tokenTurnStart");
  await fire(a,"tokenTurnEnd");
  assert.equal(actor.system.attributes.hp.value,13);
  game.combat.turn++;
  await fire(b,"tokenTurnStart");
  assert.equal(actor.system.attributes.hp.value,14);
  await fire(b,"tokenExit");
  a.region.tokens.add({...token,uuid:"Scene.s.Token.linked"});
  await fire(a,"tokenExit");
  assert.equal(actor.effects.length,1);
  a.region.tokens.clear();
  await fire(a,"tokenExit");
  assert.equal(actor.effects.length,0);
});

test("periodic effects use the original narrative in formulas and give macros an isolated event",async t=>{
  const actor=makeActor();
  const old=game.macros;
  t.after(()=>{game.macros=old;});
  const received=[];
  game.macros={getName:()=>({execute:async scope=>{
    received.push(scope.eventData.worldTime);
    scope.eventData.context.tags.length=0;
  }})};
  const eventData={reason:"periodicInterval",worldTime:7200,components:{hour:2},
    context:{activity:"rest",tags:["solo natural"]}};
  const effect=makeEffect("unique",[
    {id:"m",type:"macro",value:"Record"},
    {id:"hp",type:"resource_change",category:"hp",chat_notice:false,
      value:'eventData.context.tags.includes("solo natural") ? eventData.components.hour : 0'},
    attributeAction('se(atividade("rest"), 3, 1)')
  ]);
  await applySingleEffect(effect,[{actor}],{actor,origin:effect,eventData,source:"condition"});
  assert.deepEqual(received,[7200]);
  assert.equal(actor.system.attributes.hp.value,12);
  assert.deepEqual(eventData.context.tags,["solo natural"]);
  assert.equal(Number(actor.effects[0].changes[0].value),3);
});
