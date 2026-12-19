import { createTemporalIndex } from "../module/services/temporal-index.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createTemporalService } from "../module/services/temporal-service.mjs";
import { worldJournal,canCommitTemporalUpdate } from "../module/services/temporal-journal.mjs";
import { queueRegionOperation } from "../module/integrations/region-event-policy.mjs";

function setup(t) {
  const previous = {game:globalThis.game,foundry:globalThis.foundry,ui:globalThis.ui};
  const errors=[];
  t.mock.method(console,"error",(...args)=>errors.push(args));
  t.after(()=>Object.assign(globalThis,previous));
  let json="[]",gm=true;
  const clocks={}, items=["hp","fp"].map(id=>({type:"condition",id,name:id,system:{},
    flags:{gum:{periodic:{seconds:1,recovery:id}}}}));
  items.get=id=>items.find(item=>item.id===id);
  const hp={value:5,final:20},fp={value:1,final:10};
  const actor={uuid:"Actor.a",items,flags:{gum:{temporal:clocks}},system:{attributes:{hp,fp}},
    async update(data,options){
      if (!canCommitTemporalUpdate(actor,options.gumTemporalGuard)) return null;
      for(const [path,value] of Object.entries(data)){
        const parts=path.split("."),last=parts.pop();
        parts.reduce((o,k)=>o[k],this)[last]=structuredClone(value);
      }
      return this;
    }};
  globalThis.foundry={utils:{randomID:()=>crypto.randomUUID()}};
  globalThis.game={settings:{get:()=>json,set:async(_,key,value)=>{json=value}},
    i18n:{format:k=>k}, time:{worldTime:0,async advance(delta){this.worldTime+=delta}}};
  globalThis.ui={notifications:{error(){},warn(){},info(){}}};
  const start=(pulse=async()=>true)=>createTemporalService({
    actors:()=>[actor],authority:()=>gm,journal:worldJournal(),prompt:async()=>"apply",pulse});
  const req={delta:1,selected:[actor.uuid]};
  const apply=(api,request=req)=>api.apply(request,api.preview(request).signature,true);
  return {actor,items,clocks,hp,fp,start,req,apply,errors,setGM:value=>{gm=value}};
}

test("partial registration survives restart, blocks retries, resumes once and preserves later world ticks",async t=>{
  const {actor,start,hp,fp,apply}=setup(t);
  const api=start(), update=actor.update;
  actor.update=async function(data,opts){
    if(data["flags.gum.temporal.fp"]) {
      // Simulate a world interrupted under the previous single-clock writer.
      await update.call(this,{"flags.gum.temporal.hp":data["flags.gum.temporal.hp"]},opts);
      throw Error("offline");
    }
    return update.call(this,data,opts);
  };
  assert.equal(await apply(api),"Incomplete");
  assert.equal(hp.value,5);
  const next=start();
  assert.equal(await apply(next),"Incomplete");
  const info=next.recovery();
  assert.equal(info.left,1);
  assert.equal(info.recorded,1);
  actor.update=update;
  await next.advance({phase:"advance",worldTime:3,delta:3});
  assert.equal(next.recovery().queued,1);
  assert.equal(await next.recover(info.id),"Incomplete");
  assert.equal(await next.recover(info.id),"Stale");
  assert.equal(await next.recover(next.recovery().id),"Recovered");
  await next.review();
  assert.deepEqual([hp.value,fp.value],[8,4]);
  assert.equal(next.recovery(),null);
});

test("lost acknowledgement after HP update cannot replay healing",async t=>{
  const {actor,start,hp,fp,apply}=setup(t);
  const api=start(),update=actor.update;
  actor.update=async function(data,opts){
    await update.call(this,data,opts);
    if ("system.attributes.hp.value" in data) throw Error("connection lost after commit");
  };
  assert.equal(await apply(api),"Incomplete");
  actor.update=update;
  const next=start();
  assert.equal(next.recovery().left,0);
  await next.recover(next.recovery().id);
  await next.review();
  assert.deepEqual([hp.value,fp.value],[6,2]);
});

test("interrupted pulse requires manual review across a GM handoff",async t=>{
  const {start,apply,items,setGM,clocks}=setup(t);
  delete items[0].flags.gum.periodic.recovery;
  let fired=0;
  const api=start(async()=>{fired++;setGM(false);return true});
  assert.equal(await apply(api),"Incomplete");
  assert.equal(clocks.hp.interrupted,true);
  assert.equal(api.recovery(),null);
  setGM(true);
  const next=start(async()=>{fired++;return true});
  await next.recover(next.recovery().id);
  await next.review();
  assert.equal(fired,1);
  assert.equal(next.pending().length,1);
});

test("concurrent submissions and overlapping region writes do not overwrite damage",async t=>{
  const {actor,start,hp,fp,req}=setup(t);
  const api=start(),signature=api.preview(req).signature;
  const damage=queueRegionOperation(actor,async()=>{await new Promise(r=>setImmediate(r));hp.value-=3});
  const result=await Promise.all([api.apply(req,signature),api.apply(req,signature)]);
  await damage;
  assert.deepEqual(result,["Applied","Stale"]);
  assert.deepEqual([hp.value,fp.value],[3,2]);
});

test("pre-update guard rejects a resource change during recovery",async t=>{
  const {actor,start,hp,apply}=setup(t);
  const api=start(),update=actor.update;
  actor.update=async function(data,opts){
    if("system.attributes.hp.value" in data) hp.value=2;
    return update.call(this,data,opts);
  };
  assert.equal(await apply(api),"Incomplete");
  assert.equal(hp.value,2);
  actor.update=update;
  await api.recover(api.recovery().id);
  await api.review();
  assert.equal(hp.value,3);
});

test("clock correction can resume without moving world time twice, changed sources require confirmation",async t=>{
  const {actor,start,items,apply,hp}=setup(t);
  const api=start(),update=actor.update;
  actor.update=async()=>null;
  assert.equal(await apply(api,{delta:99,clockOnly:true}),"Incomplete");
  actor.update=update;
  items[0].flags.gum.periodic.seconds=2;
  const info=api.recovery();
  assert.equal(info.conflicts,1);
  assert.equal(await api.recover(info.id),"Conflict");
  assert.equal(await api.recover(info.id,"skipMissing",info.check),"Recovered");
  assert.equal(game.time.worldTime,99);
  assert.equal(hp.value,5);
  assert.equal(actor.flags.gum.temporal.fp.through,99);
});

test("world time hook handles matching requests once and ignores duplicates",async t=>{
  const {start,apply,hp,fp}=setup(t);
  const api=start();
  let hook;
  game.time.advance=async function(delta,options){
    this.worldTime+=delta;
    const event={phase:"advance",worldTime:this.worldTime,delta,operationId:options.gumTemporalId};
    hook=Promise.all([api.advance(event),api.advance(event)]);
  };
  assert.equal(await apply(api,{delta:2}),"Applied");
  await hook;
  assert.equal(api.recovery(),null);
  assert.deepEqual([hp.value,fp.value],[7,3]);
});

function countWrites(actor) {
  const writes=[], update=actor.update;
  actor.update=async function(data,options) {
    writes.push({data,options});
    return update.call(this,data,options);
  };
  return writes;
}

test("50 partial clocks use one actor update and one guarded review for both pools",async t=>{
  const {actor,start,hp,fp,items,apply,clocks}=setup(t);
  for(let i=2;i<50;i++) items.push({...structuredClone(items[i%2]),id:"more"+i});
  for(const item of items) item.flags.gum.periodic.seconds=3600;
  const writes=countWrites(actor),api=start();
  assert.equal(await apply(api),"Applied");
  assert.equal(writes.length,1);
  assert.equal(Object.keys(clocks).length,50);
  assert.equal(writes[0].options.gumClockOnly,true);
  assert.ok(Object.values(clocks).every(c=>c.remainder===1));
  assert.equal(await apply(api,{delta:3599,selected:[actor.uuid]}),"Applied");
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(writes.length,3);
  assert.equal(writes[2].options.gumTemporalGuard.clocks.length,50);
  assert.equal(writes[2].options.gumTemporalGuard.pools.length,2);
  assert.deepEqual([hp.value,fp.value],[hp.final,fp.final]);
  assert.equal(api.pending().length,0);
});

test("a refused combined registration leaves both clocks for a single replay",async t=>{
  const {actor,start,hp,fp,apply,clocks}=setup(t);
  const update=actor.update;
  actor.update=async()=>null;
  assert.equal(await apply(start()),"Incomplete");
  assert.deepEqual(clocks,{});
  actor.update=update;
  const api=start(), info=api.recovery();
  assert.equal(info.left,2);
  assert.equal(await api.recover(info.id),"Recovered");
  await api.review();
  await api.review();
  assert.deepEqual([hp.value,fp.value],[6,2]);
});

test("a change to a capped pool rejects the whole recovery without consuming credits",async t=>{
  const {actor,start,hp,fp,apply}=setup(t);
  const update=actor.update, api=start();
  fp.value=fp.final;
  actor.update=async function(data,options){
    if(!options.gumClockOnly) fp.value=7;
    return update.call(this,data,options);
  };
  assert.equal(await apply(api),"Incomplete");
  assert.deepEqual([hp.value,fp.value],[5,7]);
  assert.equal(api.pending().length,2);
  actor.update=update;
  await api.recover(api.recovery().id);
  await api.review();
  assert.deepEqual([hp.value,fp.value],[6,8]);
});

test("simple recoveries cannot cross a pulse that observes or changes the pools",async t=>{
  const {actor,items,start,hp,fp,apply,clocks}=setup(t);
  items.splice(1,0,{type:"condition",id:"pulse",name:"pulse",system:{},flags:{gum:{periodic:{seconds:1}}}});
  const seen=[];
  const api=start(async()=>{
    seen.push([hp.value,fp.value,clocks.pulse.interrupted]);
    fp.value=4;
    return true;
  });
  assert.equal(await apply(api),"Applied");
  assert.deepEqual(seen,[[6,1,true]]);
  assert.deepEqual([hp.value,fp.value],[6,5]);
  assert.equal(actor.flags.gum.temporal.pulse.pending,0);
});

test("world index reuses inventories and refreshes conditions, equipment and token membership",()=>{
  let scans=0, reads=0;
  const hooks={},items=[],base={documentName:"Actor",id:"a",get items(){reads++;return items}};
  const roster=[base],index=createTemporalIndex(()=>{scans++;return roster},{on:(name,fn)=>hooks[name]=fn});
  assert.deepEqual(index.periodic(),[]);
  const initial=reads;
  hooks.updateActor(base,{flags:{gum:{temporal:{}}}});
  assert.deepEqual(index.legacy(),[]);
  assert.equal(reads,initial);
  assert.equal(scans,1);
  const item={parent:base,type:"condition"};
  items.push(item);
  hooks.createItem(item);
  assert.deepEqual(index.legacy(),[base]);
  item.flags={gum:{periodic:{seconds:5}}};
  hooks.updateItem(item);
  assert.deepEqual(index.legacy(),[]);
  assert.deepEqual(index.periodic(),[base]);
  const token={...base,isToken:true};
  roster.push(token);
  hooks.createToken();
  assert.deepEqual(index.periodic(),roster);
  items.pop();
  hooks.deleteItem(item);
  assert.deepEqual(index.periodic(),[]);
  const feature={type:"granted_condition",condition_uuid:"Item.test"};
  const gear={id:"gear",parent:base,type:"equipment",system:{eqp_modifiers:{m:{features_data:{feature}}}}};
  items.push(gear);
  hooks.createItem(gear);
  assert.deepEqual(index.periodic(),roster);
  assert.deepEqual(index.legacy(),roster);
  roster.pop();
  hooks.deleteToken();
  assert.deepEqual(index.periodic(),[base]);
  items.pop();
  hooks.deleteItem(gear);
  assert.deepEqual(index.periodic(),[]);
});

test("the index cannot hide detached credits from preview or review",async t=>{
  const {actor,clocks,req}=setup(t);
  clocks.orphan={owner:actor.uuid,pending:2};
  const api=createTemporalService({actors:()=>[actor],candidates:()=>[],authority:()=>true});
  assert.equal(api.preview(req).pendingConditions,1);
  assert.equal(api.pending().length,1);
});

test("one confirmation applies, settles manually and defers separate conditions",async t=>{
  const {actor,items,hp,fp,clocks}=setup(t);
  items.push({...structuredClone(items[0]),id:"deferred"});
  const api=createTemporalService({actors:()=>[actor],authority:()=>true,
    prompt:async()=>({choices:{0:"apply",1:"manual",2:"keep"}})});
  await api.advance({phase:"advance",worldTime:12,delta:12});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual([hp.value,fp.value],[17,1]);
  assert.deepEqual([clocks.hp.pending,clocks.fp.pending,clocks.deferred.pending],[0,0,12]);
});

test("acknowledge only a reserved pulse and run the remaining original instants later",async t=>{
  const {actor,items,clocks}=setup(t);
  items.pop();
  delete items[0].flags.gum.periodic.recovery;
  let decision=null;
  const times=[];
  const api=createTemporalService({actors:()=>[actor],authority:()=>true,
    pulse:async(a,event)=>{times.push(event.worldTime);return times.length!==1},
    prompt:async()=>decision});
  await api.advance({phase:"advance",worldTime:12,delta:12});
  await new Promise(resolve=>setImmediate(resolve));
  decision={choices:{0:"apply"}};
  await api.review();
  assert.equal(clocks.hp.interrupted,true);
  decision={choices:{0:"ack"}};
  await api.review();
  assert.equal(clocks.hp.pending,11);
  assert.equal(clocks.hp.interrupted,false);
  decision={choices:{0:"apply"}};
  await api.review();
  assert.deepEqual(times,Array.from({length:12},(_,i)=>i+1));
  assert.equal(clocks.hp.pending,0);
});
