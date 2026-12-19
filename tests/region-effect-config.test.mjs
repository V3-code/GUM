import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { registerRegionEffectConfig } from "../module/apps/region-effect-config.mjs";

const setup = (t, system = {}, lang = "pt-BR") => {
  const messages = JSON.parse(readFileSync(new URL("../lang/" + lang + ".json", import.meta.url)));
  const previous = { game:globalThis.game, fromUuid:globalThis.fromUuid };
  t.after(() => Object.assign(globalThis, previous));
  globalThis.game = { i18n:{localize:key=>messages[key] ?? key} };
  globalThis.fromUuid = async uuid => ({uuid,name:"Aura"});
  const events = ["tokenEnter","tokenExit","tokenMoveIn","tokenMoveOut","tokenTurnStart","tokenTurnEnd","tokenRoundStart","tokenRoundEnd"];
  const fields = { events:{element:{choices:Object.fromEntries(events.map(event=>[event,event]))}} };
  class Base {
    static PARTS = {footer:{template:"footer"}};
    async _prepareContext() { return {buttons:["submit"]}; }
    _processFormData(_event,_form,formData) { return structuredClone(formData); }
  }
  let Sheet, browser;
  const registry = {registerSheet(cls, scope, sheet, options) {
    assert.equal(scope,"gum");
    assert.deepEqual(options.types,["applyEffect"]);
    assert.equal(options.makeDefault,true);
    Sheet = sheet;
  }};
  class Browser {
    constructor(_, options) { browser = options; }
    render() {}
  }
  const config = {RegionBehavior:{documentClass:class {},dataModels:{applyEffect:{schema:{fields}}}}};
  const foundryRef = {applications:{sheets:{RegionBehaviorConfig:Base},apps:{DocumentSheetConfig:registry}}};
  assert.equal(registerRegionEffectConfig({foundryRef,config,EffectBrowser:Browser}),true);
  const sheet = new Sheet();
  const source = {system:{events:["tokenEnter"],effectUuid:"Item.effect",...system}};
  sheet.document = {type:"applyEffect",system:source.system,_source:source,schema:{fields:{}}};
  sheet.isEditable = true;
  const browse = () => { Sheet.DEFAULT_OPTIONS.actions.browseEffect.call(sheet); return browser; };
  return {sheet,browse,source};
};

test("manual regions expose translated events and preserve hidden action filters",async t=>{
  const {sheet,browse,source} = setup(t,{actionIds:["hurt"]});
  const context = await sheet._prepareContext();
  assert.equal(context.managed,false);
  assert.equal(context.filtered,true);
  assert.equal(context.eventChoices.length,8);
  assert.ok(context.eventChoices.every(e=>!e.label.startsWith("GUM.")));
  const slot = {};
  const input = {closest:()=>({dataset:{},querySelector:()=>slot}),dispatchEvent(){}};
  globalThis.fromUuid = async uuid=>({uuid,documentName:"Item",type:"effect",name:"Spikes"});
  sheet.element = {querySelector:()=>input};
  const browser = browse();
  assert.equal(browser.singleSelection,true);
  await browser.onSelect([{uuid:"Compendium.world.effects.Item.spikes"}]);
  assert.equal(input.value,"Compendium.world.effects.Item.spikes");
  assert.equal(source.system.effectUuid,"Item.effect");
  const data = sheet._processFormData(null,null,{system:{events:["tokenTurnStart"],effectUuid:input.value,
    actionIds:[],targetMode:"0",sourceTokenUuid:"",recipientIconMode:"0",instantTrigger:"0"}});
  assert.deepEqual(data.system,{events:["tokenTurnStart"],effectUuid:input.value});
  assert.deepEqual(source.system.actionIds,["hurt"]);
});

test("emanations preserve all managed data, including source and lifecycle settings",async t=>{
  const {sheet,browse} = setup(t,{sourceTokenUuid:"Scene.one.Token.source",targetMode:"enemies",
    instantTrigger:"turn_end",recipientIconMode:"custom",removeOnExit:true},"en");
  const view = await sheet._prepareContext();
  assert.ok(view.managed);
  assert.equal(view.effectName,"Aura");
  assert.deepEqual(view.settings.map(s=>s.value),["Enemies","At turn end","Custom"]);
  assert.equal(browse(),undefined);
  assert.deepEqual(sheet._processFormData(null,null,{disabled:true,name:"Aura",system:{events:[],removeOnExit:false}}),
    {disabled:true,name:"Aura"});
});

test("an orphaned managed region can still be disabled",async t=>{
  const {sheet} = setup(t);
  sheet.document.parent = {flags:{gum:{dynamicEffectRegion:{}}}};
  globalThis.fromUuid = async () => { throw new Error("missing"); };
  const view = await sheet._prepareContext();
  assert.ok(view.managed);
  assert.equal(view.effectName,"Efeito indisponível");
});

test("manual lifetime preserves original triggers and instant policy",async t=>{
  const {sheet}=setup(t);
  const result=sheet._processFormData(null,null,{system:{events:["tokenEnter"],instantPolicy:"turn",removeOnExit:true}});
  assert.deepEqual(result.system,{events:["tokenEnter"],instantPolicy:"turn",removeOnExit:true});
});
