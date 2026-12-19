import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pendingBadge, temporalIndicator } from "../module/utils/temporal-indicators.mjs";
import { createTemporalService } from "../module/services/temporal-service.mjs";

function translations(lang) {
  const strings = JSON.parse(readFileSync(new URL("../lang/" + lang + ".json", import.meta.url)));
  const localize = key => {
    assert.ok(strings[key], key);
    return strings[key];
  };
  return {lang,localize,format:(key, data) => localize(key).replace(/\{(\w+)\}/g, (_,k) => data[k])};
}
const pt = translations("pt-BR");
const en = translations("en");

function condition(id = "direct") {
  const clock = {owner:"Actor.hero",seconds:3600,remainder:300,pending:0,occurrences:1};
  const parent = {uuid:clock.owner,flags:{gum:{temporal:{[id]:clock}}}};
  const periodic = {seconds:3600, amount:2, recovery:"hp", rules:{
    activities:["rest"], required:["sol"], excluded:["chuva"], limit:4, interruption:"reset"
  }};
  const item = {id,parent,type:"condition",system:{},flags:{gum:{periodic}}};
  parent.items = [item];
  return {clock,item,parent};
}

test("card renders interval, active context and progress on the bearer of a virtual condition", () => {
  const {item,clock} = condition("eqc123");
  item.equipmentOrigin = {gearName:"Viva"};
  const view = temporalIndicator(item,pt);
  assert.equal(view.label,"+2 PV / 1 h");
  for (const text of ["5 min","Descanso","sol","chuva","1 de 4","Reiniciar"]) assert.ok(view.hint.includes(text));
  clock.owner = "other";
  assert.ok(!temporalIndicator(item,en).hint.includes("5 min"));
});

test("card distinguishes manual pause, exhausted limits, pending and interrupted effects", () => {
  const {item,clock} = condition();
  const state = () => temporalIndicator(item,en).status;
  clock.occurrences = 4;
  assert.equal(state(),"exhausted");
  item.flags.gum.manual_override = true;
  assert.equal(state(),"paused");
  clock.pending = 12;
  assert.equal(state(),"pending");
  clock.interrupted = true;
  assert.equal(state(),"interrupted");
  item.flags.gum.periodic.recovery = null;
  assert.equal(temporalIndicator(item,en).label,"1 h");
  item.system.bindingMode = "status-link";
  assert.equal(temporalIndicator(item,en),null);
  assert.equal(temporalIndicator({flags:{}},pt),null);
});

test("GM counter counts conditions separately from occurrences and clears after review", () => {
  const {parent,clock} = condition();
  const api = createTemporalService({authority:()=>true,actors:()=>[parent]});
  assert.equal(pendingBadge(api.pending(),pt),null);
  clock.pending = 30;
  const badge = pendingBadge(api.pending(),pt);
  assert.equal(badge.text,"1");
  assert.match(badge.hint,/30/);
  assert.equal(pendingBadge([...api.pending(),{state:{pending:4}}],en).text,"2");
  clock.pending = 0;
  assert.equal(pendingBadge(api.pending(),pt),null);
});
