import test from "node:test";
import assert from "node:assert/strict";
import { primaryGM, createWorldTimeHandler } from "../module/integrations/world-time.mjs";
import { createTemporalService } from "../module/services/temporal-service.mjs";
import { canCommitTemporalUpdate, memoryJournal } from "../module/services/temporal-journal.mjs";
import { configureCombatTime, createConditionGate } from "../module/utils/combat-time.mjs";
import { buildCombatConditionEvent } from "../module/utils/condition-event-data.mjs";
import { passageSeconds, clockParts, targetDelta } from "../module/utils/time-passage.mjs";

function session(t, start=0) {
  const old={game:globalThis.game,ui:globalThis.ui,foundry:globalThis.foundry};
  t.after(()=>Object.assign(globalThis,old));
  const users=["a","b","player"].map(id=>({id,active:true,isGM:id!=="player"}));
  users.activeGM=users[1];
  const time={worldTime:start}, journal=memoryJournal(), clocks={}, pulses=[], events=[], writes=[];
  const items=[{id:"c",name:"Tick",type:"condition",flags:{gum:{periodic:{seconds:1}}},system:{}}];
  items.get=id=>items.find(item=>item.id===id);
  const actor={uuid:"Actor.a",items,flags:{gum:{temporal:clocks}},async update(data,options){
    if(!canCommitTemporalUpdate(actor,options.gumTemporalGuard)) return false;
    writes.push(data);
    clocks.c=structuredClone(data["flags.gum.temporal.c"]);
    return this;
  }};
  globalThis.game={time,i18n:{format:k=>k}};
  globalThis.ui={notifications:{warn(){},error(){},info(){}}};
  const randomId=()=>crypto.randomUUID();
  globalThis.foundry={utils:{randomID:randomId}};
  const clients=users.map(user=>{
    const authority=()=>primaryGM(users)===user;
    const gate=createConditionGate();
    const dispatch=(event,task)=>gate(actor.uuid,event,async()=>{
      if(!authority()) return false;
      events.push([user.id,event]);
      return task ? task() : true;
    });
    const service=createTemporalService({authority,journal,actors:()=>[actor],prompt:async()=>null,
      pulse:(_,event)=>dispatch(event,()=>{pulses.push(event);return true})});
    const onTime=createWorldTimeHandler({authority,service,legacy:event=>dispatch(event),time:()=>time,randomId});
    const combat=(id,phase,task)=>dispatch(buildCombatConditionEvent({combat:{id},phase}),task);
    return {service,onTime,combat};
  });
  function tick(delta,options,sender="player"){
    const start=time.worldTime;
    time.worldTime+=delta;
    const dt=time.worldTime-start;
    return Promise.all(clients.map(c=>c.onTime(time.worldTime,dt,options,sender)));
  }
  // Foundry broadcasts the hook without awaiting listener promises.
  time.advance=async(delta,options)=>{void tick(delta,options,"b");return time.worldTime};
  return {clients,api:clients[1].service,events,time,users,pulses,writes,clocks,tick};
}

test("sender is not the authority, two GMs, player, handoff and no GM",async t=>{
  const {clients,users,tick,pulses,events,writes}=session(t);
  for (const {service} of [clients[0],clients[2]]) {
    assert.throws(()=>service.preview({delta:1}),/Primary GM/);
    assert.equal(await service.apply({delta:1},"",true),"Busy");
    assert.equal(await service.recover("x"),"Busy");
    await service.review();
    assert.deepEqual(service.pending(),[]);
  }
  assert.equal(writes.length,0);
  await tick(1);
  assert.deepEqual(events.map(([id])=>id),["b","b"]);
  users[1].active=false;
  await tick(1,{}, "b");
  assert.deepEqual(events.map(([id])=>id),["b","b","a","a"]);
  users[0].active=false;
  await tick(2);
  assert.equal(pulses.length,2);
  assert.equal(primaryGM(users),null);
  assert.equal(primaryGM(undefined),null);
});

test("two encounters, end during processing, external fractional advances and duplicate hooks",async t=>{
  const {clients,tick,pulses,events,time}=session(t);
  const gm=clients[1],config={};
  configureCombatTime(config,true);
  let release;
  const turn=gm.combat("one","turn_start",()=>new Promise(resolve=>{release=resolve}));
  const advances=[tick(config.turnTime),tick(.5),tick(.5)];
  const end=gm.combat("one","combat_end");
  const round=gm.combat("two","round_start");
  advances.push(tick(config.roundTime),gm.onTime(2,1,{}));
  release();
  await Promise.all([turn,end,round,...advances]);
  assert.deepEqual(events.map(([,e])=>e).filter(e=>e.type==="combat").map(e=>[e.combatId,e.phase]),
    [["one","turn_start"],["one","combat_end"],["two","round_start"]]);
  assert.equal(time.worldTime,2);
  assert.deepEqual(pulses.map(e=>e.worldTime),[1,2]);
  assert.equal(events.filter(([,e])=>e.reason==="timeAdvance").length,3);
  await tick(-1);
  await tick(1);
  assert.equal(pulses.length,2);
  await tick(1);
  assert.equal(pulses.length,3);
});

test("third-party clock drops options, fractional origin, narrative and clock-only correction",async t=>{
  const {api,tick,time,pulses,events}=session(t,.1);
  time.advance=async delta=>{void tick(delta);return time.worldTime};
  const apply=req=>api.apply(req,api.preview(req).signature,true);
  assert.equal(await apply({delta:4,clockOnly:true}),"Applied");
  assert.equal(events.length,0);
  assert.equal(await apply({delta:2,context:{activity:"rest",tags:["sol"]}}),"Applied");
  assert.deepEqual(pulses.map(e=>e.worldTime),[5.1,6.1]);
  assert.ok(events.every(([,e])=>e.context.activity==="rest"));
  await tick(1,{gumClockOnly:true});
  assert.equal(pulses.length,3);
  assert.equal(api.recovery(),null);
});

test("custom midnight, absolute GURPS intervals and historical components after delayed review",async t=>{
  const days={hoursPerDay:10,minutesPerHour:50,secondsPerMinute:30};
  const {api,tick,time,pulses}=session(t,14995);
  time.calendar={days,timeToComponents:now=>clockParts(now,days)};
  const delta=targetDelta(time.worldTime,{offset:1,hours:0,minutes:0,seconds:6},days);
  assert.equal(delta,11);
  assert.equal(passageSeconds({days:1}),86400);
  assert.equal(passageSeconds({hours:1}),3600);
  assert.equal(clockParts(-1,days).hours,9);
  assert.equal(clockParts(3600,{hoursPerDay:0}).hours,1);
  await tick(delta,{gumNarrative:{activity:"travel"}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(pulses.length,0);
  const pending=api.pending();
  assert.equal(pending[0].state.pending,11);
  const actor=pending[0].actor;
  const reviewer=createTemporalService({authority:()=>true,actors:()=>[actor],prompt:async()=>"apply",
    pulse:async(_,e)=>{pulses.push(e);return true}});
  await reviewer.review();
  assert.equal(pulses[3].components.hours,9);
  assert.equal(pulses[4].components.hours,0);
  assert.ok(pulses.every(e=>e.context.activity==="travel"));
});

test("calendar failure before a pulse leaves it retryable and preserves its time",async t=>{
  const {api,tick,time,clocks,pulses}=session(t);
  t.mock.method(console,"error",()=>{});
  time.calendar={timeToComponents(){throw Error("calendar offline")}};
  await tick(1);
  assert.equal(clocks.c.interrupted,false);
  assert.equal(clocks.c.pending,1);
  assert.equal(pulses.length,0);
  assert.equal(await api.recover(api.recovery().id),"Recovered");
  time.calendar.timeToComponents=now=>clockParts(now);
  const actor=api.pending()[0].actor;
  await createTemporalService({authority:()=>true,actors:()=>[actor],prompt:async()=>"apply",
    pulse:async(_,e)=>{pulses.push(e);return true}}).review();
  assert.deepEqual(pulses.map(e=>e.worldTime),[1]);
});

test("a delayed adjustment notification cannot run legacy effects after journal completion",async t=>{
  const {clients,api,time,events,pulses}=session(t);
  let options;
  time.advance=async(delta,opts)=>{options=opts;time.worldTime+=delta};
  const request={delta:300,clockOnly:true};
  assert.equal(await api.apply(request,api.preview(request).signature,true),"Applied");
  assert.equal(api.recovery(),null);
  await clients[1].onTime(300,300,options);
  assert.equal(events.length,0);
  time.worldTime=301;
  await clients[1].onTime(301,1,options);
  assert.equal(pulses.length,1);
});

test("a late rounded world hook completes before success and preserves the original operation",async t=>{
  const {api,time,pulses,clients}=session(t,0.1);
  let notification;
  time.advance=async (delta,opts)=>{
    const start=time.worldTime;
    time.worldTime=Number((start+delta).toFixed(6));
    notification=new Promise(resolve=>setImmediate(()=>resolve(
      clients[1].onTime(time.worldTime,time.worldTime-start,opts))));
    return time.worldTime;
  };
  const req={delta:2.2,context:{activity:"sleep"}};
  assert.equal(await api.apply(req,api.preview(req).signature,true),"Applied");
  assert.equal(pulses.length,2);
  await notification;
  assert.equal(api.recovery(),null);
  assert.deepEqual(pulses.map(e=>e.context.activity),["sleep","sleep"]);
});
