import test from "node:test";
import assert from "node:assert/strict";
import { createTemporalService } from "../module/services/temporal-service.mjs";
import { cleanupEquipmentClocks } from "../module/utils/equipment-conditions.mjs";
import { preparePeriodicUpdate } from "../module/utils/periodic-condition.mjs";
import { pendingReview } from "../module/utils/time-review.mjs";

const settle=()=>new Promise(resolve=>setImmediate(resolve));
function actor(id) {
  const items=[];
  items.get=id=>items.find(i=>i.id===id);
  return {uuid:"Actor."+id,documentName:"Actor",items,flags:{gum:{temporal:{}}},
    system:{attributes:{hp:{value:1,final:15},fp:{value:2,final:18}}},
    async update(changes) {
      for (const [path,value] of Object.entries(changes)) {
        const keys=path.split("."), key=keys.pop();
        const parent=keys.reduce((o,k)=>o[k],this);
        if (key.startsWith("-=")) delete parent[key.slice(2)];
        else parent[key]=structuredClone(value);
      }
    }};
}

async function setup(t, linked=false) {
  const old={game:globalThis.game,ui:globalThis.ui,foundry:globalThis.foundry};
  t.after(()=>Object.assign(globalThis,old));
  const source={type:"condition",uuid:"Item.regen",id:"regen",name:"Regeneration",
    flags:{gum:{periodic:{seconds:2,revision:"v1",...(!linked && {recovery:"hp",amount:1})}}},
    system:{effects:linked?[{uuid:"Item.test"}]:[]}};
  const gear={id:"blade",name:"Sword",type:"equipment",system:{location:"equipped",
    eqp_modifiers:{one:{features_data:[{type:"granted_condition",condition_uuid:source.uuid}]}}}};
  const a=actor("a"),b=actor("b");
  a.items.push(gear);
  const prompts=[],warnings=[],errors=[],pulses=[];
  globalThis.game={items:new Map([[source.id,source]]),time:{worldTime:0},i18n:{format:k=>k}};
  globalThis.ui={notifications:{warn:k=>warnings.push(k),error:k=>errors.push(k),info(){}}};
  globalThis.foundry={utils:{randomID:()=>String(pulses.length)}};
  const deps={actors:()=>[a,b],authority:()=>true,pulse:async (_,event)=>{pulses.push(event);return true},
    prompt:rows=>new Promise(resolve=>prompts.push({rows,resolve}))};
  const service=createTemporalService(deps);
  const advance=async delta=>{
    game.time.worldTime+=delta;
    await service.advance({phase:"advance",delta,worldTime:game.time.worldTime});
    await settle();
  };
  const review=decision=>createTemporalService({...deps,prompt:async()=>decision}).review();
  await advance(23);
  assert.equal(prompts.length,1);
  const clock=()=>Object.values(a.flags.gum.temporal)[0];
  t.after(()=>assert.deepEqual(errors,[]));
  return {source,gear,a,b,service,advance,review,clock,prompts,warnings,pulses};
}

test("stored equipment pauses, refuses stale confirmation, retains progress and resumes",async t=>{
  const {source,gear,service,advance,review,clock,prompts,warnings,a}=await setup(t);
  gear.system.location="stored";
  prompts[0].resolve("apply");
  await settle();
  assert.ok(warnings.includes("GUM.Time.Stale"));
  assert.equal(service.hasPendingSource(source),true);
  assert.equal(service.preview({delta:60}).pendingConditions,1);
  assert.equal(service.pending()[0].problem,"Inactive");
  assert.equal(pendingReview(service.pending()).ready,0);
  await advance(60);
  await review("manual");
  assert.equal(clock().pending,11);
  assert.equal(clock().remainder,1);
  gear.system.location="equipped";
  await review("apply");
  assert.equal(a.system.attributes.hp.value,12);
  assert.equal(clock().pending,0);
  await advance(1);
  assert.equal(a.system.attributes.hp.value,13);
});

test("transfer keeps old debt on the original bearer and caps explicit recovery exactly once",async t=>{
  const {a,b,gear,review,advance,service,prompts}=await setup(t);
  prompts[0].resolve(null);
  await settle();
  a.items.pop();
  b.items.push(gear);
  await cleanupEquipmentClocks(a);
  assert.equal(service.pending()[0].problem,"Removed");
  await advance(2);
  assert.equal(b.system.attributes.hp.value,2);
  assert.equal(a.system.attributes.hp.value,1);
  a.system.attributes.hp.value=13;
  await review({protected:{0:"recover"}});
  assert.equal(a.system.attributes.hp.value,15);
  assert.equal(service.pending().length,0);
  assert.equal(b.system.attributes.hp.value,2);
  assert.deepEqual(a.flags.gum.temporal,{});
});

test("updated shared source cannot overwrite backlog or apply the replacement values",async t=>{
  const {source,a,clock,review,advance,service,prompts}=await setup(t);
  source.flags.gum.periodic.amount=5;
  prompts[0].resolve("apply");
  await settle();
  await advance(2);
  assert.equal(service.pending()[0].problem,"Changed");
  assert.equal(clock().pending,11);
  assert.equal(a.system.attributes.hp.value,1);
  await review({protected:{0:"recover"}});
  assert.equal(a.system.attributes.hp.value,12);
  assert.equal(service.hasPendingSource(source),false);
});

test("linked effects are never replayed from removed sources",async t=>{
  const {a,pulses,clock,service,review,prompts}=await setup(t,true);
  a.items.pop();
  prompts[0].resolve("apply");
  await settle();
  await review({protected:{0:"recover"}});
  assert.equal(clock().pending,11);
  assert.equal(service.pending()[0].problem,"Removed");
  await review({protected:{0:"discard"}});
  assert.equal(service.pending().length,0);
  assert.deepEqual(pulses,[]);
});

test("changed expression or effect links invalidate pending triggers, equivalent edits do not",async t=>{
  const {source,service,prompts,review,clock,a}=await setup(t,true);
  const state=clock();
  const direct={...source,parent:a,id:"direct"};
  a.flags.gum.temporal.direct=structuredClone(state);
  const edit=(data,links=direct.system.effects)=>preparePeriodicUpdate(direct,data,links,()=>"new");
  assert.equal(edit({}).reset,false);
  assert.equal(edit({"system.when":"false"}).error,"Pending");
  assert.equal(edit({},[{uuid:"Item.other"}]).error,"Pending");
  delete a.flags.gum.temporal.direct;
  source.system.effects[0].uuid="Item.other";
  prompts[0].resolve("apply");
  await settle();
  assert.equal(service.pending()[0].problem,"Changed");
  await review({protected:{0:"manual"}});
  assert.equal(service.pending().length,0);
});

test("legacy clocks with no snapshot are visible and cannot invent a recovery",async t=>{
  const {a,clock,review,prompts,service}=await setup(t);
  prompts[0].resolve(null);
  await settle();
  delete clock().pendingSource;
  game.items.clear();
  assert.equal(service.pending()[0].problem,"Unavailable");
  await review({protected:{0:"recover"}});
  assert.equal(clock().pending,11);
  await review({protected:{0:"manual"}});
  assert.equal(clock().pending,0);
  assert.equal(a.system.attributes.hp.value,1);
});
