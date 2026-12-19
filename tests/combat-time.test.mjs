import test from "node:test";
import assert from "node:assert/strict";
import { configureCombatTime, createConditionGate } from "../module/utils/combat-time.mjs";
import { createTemporalService } from "../module/services/temporal-service.mjs";
import { buildWorldTimeConditionEvent } from "../module/utils/condition-event-data.mjs";

test("native clock uses a single second per full round and leaves external clocks alone when opted out", () => {
  const time = { roundTime: 6, turnTime: 2, calendar: "custom" };
  configureCombatTime(time,false);
  assert.deepEqual(time,{roundTime:6,turnTime:2,calendar:"custom"});
  configureCombatTime(time,true);
  assert.deepEqual(time,{roundTime:1,turnTime:0,calendar:"custom"});
});

function setup(seconds) {
  const item={id:"c",type:"condition",system:{},flags:{gum:{periodic:{seconds,recovery:"hp"}}}};
  const items=[item];
  items.get=id=>items.find(i=>i.id===id);
  const hp={value:1,final:100};
  const temporal={};
  const actor={uuid:"Actor.a",items,flags:{gum:{temporal}},system:{attributes:{hp}},
    async update(changes){
      temporal.c=structuredClone(changes["flags.gum.temporal.c"]);
      hp.value=changes["system.attributes.hp.value"] ?? hp.value;
    }};
  const service=createTemporalService({authority:()=>true,actors:()=>[actor],pulse:async()=>true});
  let now=0;
  return {hp,temporal,advance(delta) {
    now+=delta;
    return service.advance(buildWorldTimeConditionEvent({worldTime:now,delta}));
  }};
}

test("40 seconds in exploration, 20 rounds with eight combatants, then exploration again",async()=>{
  const {hp,temporal,advance}=setup(60);
  const config={};
  configureCombatTime(config,true);
  await advance(40);
  for(let round=0; round<20; round++){
    for(let turn=0;turn<8;turn++) await advance(config.turnTime);
    assert.equal(hp.value,1);
    await advance(config.roundTime);
  }
  assert.equal(hp.value,2);
  assert.equal(temporal.c.remainder,0);
  await advance(60);
  assert.equal(hp.value,3);
});

test("one-second recovery ignores opening the encounter, a rewind and replaying the same second",async()=>{
  const {hp,advance}=setup(1);
  for(const delta of [0,0,1,-1,1,0]) await advance(delta);
  assert.equal(hp.value,2);
  await Promise.all([advance(1),advance(1),advance(1)]);
  assert.equal(hp.value,5);
});

test("combat and world pulses wait for each other while recursive updates stay suppressed",async()=>{
  const gate=createConditionGate();
  const order=[];
  let release;
  const first=gate("a",{type:"combat"},async()=>{
    order.push("start");
    await new Promise(resolve=>{release=resolve;});
    order.push("end");
  });
  const tick=gate("a",{type:"world_time"},async()=>order.push("second"));
  const turn=gate("a",{type:"combat"},async()=>order.push("turn"));
  await gate("a",null,async()=>order.push("recursive"));
  await gate("b",{type:"combat"},async()=>order.push("other"));
  assert.deepEqual(order,["start","other"]);
  release();
  await Promise.all([first,tick,turn]);
  assert.deepEqual(order,["start","other","end","second","turn"]);
});

test("an interrupted condition cannot strand a waiting combat event",async()=>{
  const gate=createConditionGate();
  const first=gate("a",{type:"world_time"},async()=>{throw Error("failure");});
  const next=gate("a",{type:"combat"},async()=>42);
  await assert.rejects(first,/failure/);
  assert.equal(await next,42);
});
