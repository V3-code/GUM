import test from "node:test";
import assert from "node:assert/strict";
import { planPassage, passageSeconds, targetDelta } from "../module/utils/time-passage.mjs";
import { createTemporalService } from "../module/services/temporal-service.mjs";

function actor(uuid) {
  const items = [];
  items.get = id => items.find(item => item.id === id);
  return {
    uuid, name: uuid, items, effects: [], flags:{gum:{temporal:{}}},
    system:{attributes:{hp:{value:5,final:10}, fp:{value:3,final:10}}},
    async update(changes) {
      for (const [path,value] of Object.entries(changes)) {
        if (path.startsWith("flags.gum.temporal.")) this.flags.gum.temporal[path.split(".").pop()] = value;
        else this.system.attributes[path.split(".")[2]].value = value;
      }
    }
  };
}
function add(a, recovery="hp", seconds=60, amount=1) {
  const item = {type:"condition",name:"Test",id:String(a.items.length),system:{},
    flags:{gum:{periodic:{seconds,recovery,amount}}}};
  a.items.push(item);
  return {actor:a,item};
}
function setup() {
  const a=actor("a"), b=actor("b");
  add(a);add(b);
  globalThis.game={time:{worldTime:0, async advance(n){this.worldTime+=n;}}};
  const api=createTemporalService({authority:()=>true,actors:()=>[a,b],pulse:async()=>true});
  return {api,a,b};
}

test("custom duration and invalid inputs",()=>{
  assert.equal(passageSeconds({days:"1",hours:2,minutes:3,seconds:4}),93784);
  for (const hours of [-1,0.3,Infinity,1e20,"abc"]) assert.equal(passageSeconds({hours}),0);
});

test("preview accounts for simultaneous gains, partial progress and pending effects without any writes",()=>{
  const a=actor("a");
  const entries=[add(a,"hp",60,3),add(a,"hp",60,4),add(a,"fp"),add(a,null),add(a),add(a)];
  entries[3].item.system.when="throw new Error('never execute')";
  entries[4].state={seconds:60,through:0,pending:2,remainder:40};
  entries[5].item.flags.gum.manual_override=true;
  const before=JSON.stringify(a);
  const plan=planPassage(entries,0,{delta:90});
  assert.equal(JSON.stringify(a),before);
  const lines=plan.groups[0].lines;
  assert.deepEqual(lines.slice(0,3).map(l=>l.gain),[3,2,1]);
  assert.equal(lines[3].count,1);
  assert.equal(lines[4].count,2);
  assert.equal(lines[4].gain,undefined);
  assert.equal(lines[5].count,0);
  assert.equal(lines[0].remainder,30);
});

test("selected actors can advance twice, then the global clock catches up without duplicate healing",async()=>{
  const {api,a,b}=setup();
  const request={delta:90,selected:["a"]};
  for(let i=0;i<2;i++){
    const plan=api.preview(request);
    assert.equal(plan.groups.length,1);
    assert.equal(await api.apply(request,plan.signature),"Applied");
    assert.equal(await api.apply(request,plan.signature),"Stale");
  }
  assert.equal(game.time.worldTime,0);
  assert.equal(a.system.attributes.hp.value,8);
  assert.equal(b.system.attributes.hp.value,5);
  const world={delta:180};
  const preview=api.preview(world);
  assert.equal(preview.total,3);
  // Deliberately withhold the Foundry notification. A changed clock alone
  // must never be reported as a successful application to the actors.
  assert.equal(await api.apply(world,preview.signature),"Incomplete");
  assert.ok(api.recovery());
  assert.equal(game.time.worldTime,180);
  assert.equal(b.system.attributes.hp.value,5);
  await api.advance({phase:"advance",worldTime:180,delta:180});
  assert.equal(api.recovery(),null);
  assert.equal(a.system.attributes.hp.value,8);
  assert.equal(b.system.attributes.hp.value,8);
});

test("requires fresh preview, explicit selection and extra confirmation for large jumps",async()=>{
  const {api,a}=setup();
  const world={delta:60};
  const plan=api.preview(world);
  a.system.attributes.hp.value=1;
  assert.equal(await api.apply(world,plan.signature),"Stale");
  const empty={delta:1,selected:[]};
  assert.equal(await api.apply(empty,api.preview(empty).signature),"Select");
  const large={delta:864000};
  const preview=api.preview(large);
  assert.equal(preview.review,true);
  assert.equal(await api.apply(large,preview.signature),"Confirm");
  assert.equal(game.time.worldTime,0);
});

test("duration forecast only covers enabled world effects crossing the interval",()=>{
  const a=actor("a");
  a.effects=[{name:"A",duration:{startTime:0,seconds:90}},{name:"B",disabled:true,duration:{startTime:0,seconds:90}}];
  assert.equal(planPassage([],60,{delta:30},[a]).groups[0].lines.length,1);
  assert.equal(planPassage([],60,{delta:30,selected:["a"]},[a]).groups.length,0);
  assert.equal(planPassage([],90,{delta:30},[a]).groups.length,0);
});

test("target time uses the world day and validates seconds, negative dates and custom calendars",()=>{
  const now=14*3600+35*60;
  const target={offset:1,hours:7,minutes:0,seconds:0};
  assert.equal(targetDelta(now,target),16*3600+25*60);
  assert.equal(targetDelta(now,{...target,offset:0}),-7*3600-35*60);
  assert.equal(targetDelta(-1,{...target,hours:0}),1);
  assert.equal(targetDelta(0,{...target,hours:0,offset:0}),0);
  for(const invalid of [{minutes:60},{hours:24},{seconds:-1},{offset:0.5},{hours:NaN}])
    assert.equal(targetDelta(now,{...target,...invalid}),null);
  assert.equal(targetDelta(100,target,{hoursPerDay:20,minutesPerHour:40,secondsPerMinute:50}),53900);
});

test("corrections require confirmation, current preview and world scope",async()=>{
  const {api}=setup();
  const req={delta:-60,clockOnly:true};
  assert.throws(()=>api.preview({...req,selected:["a"]}));
  assert.throws(()=>api.preview({delta:-60}));
  const plan=api.preview(req);
  assert.equal(await api.apply(req,plan.signature),"Confirm");
  assert.equal(game.time.worldTime,0);
  game.time.worldTime=1;
  assert.equal(await api.apply(req,plan.signature,true),"Stale");
  assert.equal(game.time.worldTime,1);
});

test("clock correction skips seconds, preserves progress and prevents replay after rewind",async()=>{
  const {api,a,b}=setup();
  const move=async delta=>{
    game.time.worldTime+=delta;
    await api.advance({phase:"advance",delta,worldTime:game.time.worldTime});
  };
  const correct=async delta=>{
    const req={delta,clockOnly:true};
    const preview=api.preview(req);
    assert.equal(preview.total,0);
    assert.equal(await api.apply(req,preview.signature,true),"Applied");
  };
  await move(90);
  assert.equal(a.system.attributes.hp.value,6);
  b.flags.gum.temporal[0].pending=2;
  await correct(86400);
  assert.equal(a.flags.gum.temporal[0].remainder,30);
  assert.equal(b.flags.gum.temporal[0].pending,2);
  await correct(-3600);
  await move(3600);
  assert.equal(a.system.attributes.hp.value,6);
  await move(30);
  assert.equal(a.system.attributes.hp.value,7);
  assert.equal(b.flags.gum.temporal[0].pending,3);
});

test("clock-only changes flag the global hook and preserve local advances",async()=>{
  const {api,a}=setup();
  const local={delta:120,selected:["a"]};
  await api.apply(local,api.preview(local).signature);
  const req={delta:60,clockOnly:true};
  game.time.advance=async function(delta,options){
    assert.equal(options.gumClockOnly,true);
    this.worldTime+=delta;
  };
  await api.apply(req,api.preview(req).signature,true);
  assert.equal(a.flags.gum.temporal[0].through,120);
  assert.equal(a.system.attributes.hp.value,7);
  assert.equal(api.preview({delta:60}).groups[0].lines[0].count,0);
});
