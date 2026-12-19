import assert from "node:assert/strict";
import test from "node:test";
import { narrativeContext, matchesNarrative } from "../module/utils/narrative-time.mjs";
import { periodicView, preparePeriodicUpdate } from "../module/utils/periodic-condition.mjs";
import { planPassage, projectInterval } from "../module/utils/time-passage.mjs";
import { createTemporalService } from "../module/services/temporal-service.mjs";

const rest={activity:"rest",tags:["sol","solo natural"]};
const travel={activity:"travel",tags:[]};
const rule={activities:["rest","sleep"],required:["solo natural"],excluded:["chuva"]};
function fixture(rules=rule) {
  const item={type:"condition",id:"one",name:"Aura",system:{},flags:{gum:{periodic:{seconds:60,recovery:"hp",rules}}}};
  const items=[item];items.get=id=>items.find(i=>i.id===id);
  const actor={uuid:"Actor.one",items,system:{attributes:{hp:{value:1,final:100}}},flags:{gum:{temporal:{}}},
    async update(changes){
      this.flags.gum.temporal.one=structuredClone(changes["flags.gum.temporal.one"]);
      if ("system.attributes.hp.value" in changes) this.system.attributes.hp.value=changes["system.attributes.hp.value"];
    }};
  return {actor,item};
}

test("activity choices, tag normalization, required and excluded circumstances",()=>{
  assert.deepEqual(narrativeContext({activity:"rest",tags:" SOL ; Solo   Natural , sol "}),rest);
  assert.equal(matchesNarrative(rule,rest),true);
  assert.equal(matchesNarrative(rule,{...rest,activity:"sleep"}),true);
  assert.equal(matchesNarrative(rule,{...rest,tags:["solo natural","chuva"]}),false);
  assert.equal(matchesNarrative(rule,{activity:"rest"}),false);
  assert.equal(matchesNarrative(rule),false);
  assert.equal(matchesNarrative(null,travel),true);
});

test("preview suggests circumstances for the selection and keeps the review count global",()=>{
  const first = fixture();
  const other = fixture({required:["neve"]});
  other.actor.uuid = "Actor.other";
  const plan = planPassage([first, {...other,state:{pending:5}}],0,
    {delta:60,selected:[first.actor.uuid],context:rest});
  assert.deepEqual(plan.circumstances,["chuva","solo natural"]);
  assert.equal(plan.pendingConditions,1);
  assert.equal(plan.pending,0);
  assert.equal(plan.groups.length,1);
});

test("configuration round-trip and contradictory input",()=>{
  const {item}=fixture();
  const data={periodRules:"1",periodActivity_rest:true,periodActivity_sleep:true,periodRequired:" SOLO NATURAL ",
    periodExcluded:"Chuva",periodLimit:"3",periodInterruption:"reset"};
  assert.equal(preparePeriodicUpdate(item,data,[],()=>"a").reset,false);
  const config=data["flags.gum.periodic"];
  assert.deepEqual(config.rules,{...rule,interruption:"reset",limit:3});
  const view=periodicView({flags:{gum:{periodic:config}}});
  assert.equal(view.required,"solo natural");
  assert.equal(view.activities.filter(a=>a.checked).length,2);
  assert.equal(preparePeriodicUpdate(item,{periodRules:1,periodRequired:"Sol",periodExcluded:"sol"},[],()=>"b").error,"Contradiction");
  assert.equal(preparePeriodicUpdate(item,{periodRules:1,periodLimit:-1},[],()=>"c").error,"InvalidLimit");
});

test("pause, reset and running without credit retain the right fraction, ignoring repeated time",()=>{
  for (const [interruption,expected] of [["pause",40],["reset",0],["continue",10]]) {
    const row=fixture({...rule,interruption});
    row.state=projectInterval(row,40,40,rest);
    row.state=projectInterval(row,130,90,travel);
    assert.equal(row.state.remainder,expected);
    assert.equal(row.state.pending,0);
    assert.equal(projectInterval(row,130,90,rest),null);
    assert.equal(projectInterval(row,190-expected,60-expected,rest).pending,1);
  }
});

test("preview and selected passage share occurrence cap and stale-context protection",async()=>{
  const row=fixture({...rule,limit:3});
  globalThis.game={time:{worldTime:0}};
  const api=createTemporalService({authority:()=>true,actors:()=>[row.actor]});
  const request={selected:[row.actor.uuid],delta:864000,context:rest};
  const preview=api.preview(request);
  assert.equal(preview.total,3);
  assert.equal(preview.groups[0].lines[0].remaining,0);
  assert.equal(await api.apply({...request,context:travel},preview.signature,true),"Stale");
  assert.equal(await api.apply(request,preview.signature,true),"Applied");
  assert.equal(row.actor.system.attributes.hp.value,4);
  assert.equal(api.preview(request).total,0);
});

test("world advance passes its context only to that update and does not leak into combat",async()=>{
  const {actor}=fixture();
  let options;
  globalThis.game={time:{worldTime:0,advance:async(d,o)=>{options=o;}}};
  const api=createTemporalService({authority:()=>true,actors:()=>[actor]});
  const request={delta:60,context:rest};
  await api.apply(request,api.preview(request).signature);
  assert.deepEqual(options.gumNarrative,rest);
  await api.advance({phase:"advance",worldTime:60,delta:60,context:options.gumNarrative});
  await api.advance({phase:"advance",worldTime:120,delta:60});
  assert.equal(actor.system.attributes.hp.value,2);
});

test("deferred pulses retain original contexts in order through restart",async()=>{
  const {actor,item}=fixture({});
  delete item.flags.gum.periodic.recovery;
  const calls=[];
  globalThis.ui={notifications:{warn(){},info(){}}};
  globalThis.game={i18n:{format:key=>key}};
  globalThis.foundry={utils:{randomID:()=>String(calls.length)}};
  const deps={authority:()=>true,actors:()=>[actor],prompt:async()=>null,pulse:async(a,event)=>{calls.push(event.context.activity);return true}};
  const api=createTemporalService(deps);
  await api.advance({phase:"advance",worldTime:660,delta:660,context:rest});
  await new Promise(resolve=>setImmediate(resolve));
  await api.advance({phase:"advance",worldTime:720,delta:60,context:travel});
  assert.equal(actor.flags.gum.temporal.one.batches.length,2);
  await createTemporalService({...deps,prompt:async()=>"apply"}).review();
  assert.deepEqual(calls,[...Array(11).fill("rest"),"travel"]);
  assert.equal(actor.flags.gum.temporal.one.pending,0);
  assert.deepEqual(actor.flags.gum.temporal.one.batches,[]);
});

test("fastest recovery is selected among eligible equipment only",()=>{
  const row=fixture();
  row.item.equipmentOrigin={stacking:"best",gearName:"A"};
  row.item.flags.gum.periodic.amount=3;
  const other=fixture({}).item;
  other.id="other";other.equipmentOrigin={stacking:"best",gearName:"B"};
  const entries=[row,{actor:row.actor,item:other}];
  for(const [context,value] of [[rest,3],[travel,1]]){
    const preview=planPassage(entries,0,{delta:60,context});
    assert.equal(preview.total,1);
    assert.equal(preview.groups[0].pools.hp.value,1+value);
  }
});
