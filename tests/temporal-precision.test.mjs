import test from "node:test";
import assert from "node:assert/strict";
import { advanceClock } from "../module/utils/temporal-clock.mjs";
import { planPassage, targetDelta } from "../module/utils/time-passage.mjs";
import { intervalLabel } from "../module/utils/temporal-indicators.mjs";
import { createTemporalService } from "../module/services/temporal-service.mjs";

function setup(t, sources, now = 0) {
  const previous = globalThis.game;
  t.after(() => { globalThis.game = previous; });
  const definitions = new Map();
  const features = sources.map((config,i) => {
    const id = String(i);
    definitions.set(id, {type:"condition", uuid:"Item."+id, name:id, system:{},
      flags:{gum:{periodic:{seconds:1,amount:1,recovery:"hp",...config}}}});
    return {id, type:"granted_condition", condition_uuid:"Item."+id, condition_stacking:"best"};
  });
  globalThis.game = {items:definitions, time:{worldTime:now}};
  const actor = {uuid:"Actor.A", flags:{gum:{temporal:{}}},
    items:[{id:"gear",type:"equipment",system:{location:"equipped",
      eqp_modifiers:{mod:{features_data:features}}}}],
    system:{attributes:{hp:{value:0,final:100}, fp:{value:0,final:100}}},
    async update(changes) {
      for (const [path,value] of Object.entries(changes)) {
        const keys=path.split("."), last=keys.pop();
        keys.reduce((p,k)=>p[k],this)[last]=structuredClone(value);
      }
    }
  };
  const service=createTemporalService({authority:()=>true,actors:()=>[actor],prompt:async()=>null});
  const advance=async delta=>{
    game.time.worldTime+=delta;
    await service.advance({phase:"advance",worldTime:game.time.worldTime,delta});
  };
  return {actor,service,advance,hp:actor.system.attributes.hp,fp:actor.system.attributes.fp};
}

test("best recovery switches at exhaustion in the preview, world and individual advances",async t=>{
  const sources=[{amount:2,rules:{limit:1}},{}];
  for (const steps of [[4],[1,1,1,1],[0.4,1.1,2.5]]) {
    const {service,advance,hp}=setup(t,sources);
    const preview=service.preview({delta:4});
    assert.equal(preview.groups[0].pools.hp.value,5);
    assert.deepEqual(preview.groups[0].lines.map(l=>l.count),[1,3]);
    for(const step of steps) await advance(step);
    assert.equal(hp.value,5);
  }
  const {service,advance,hp,actor}=setup(t,sources,0.5);
  const request={delta:4,selected:[actor.uuid]};
  const preview=service.preview(request);
  assert.equal(await service.apply(request,preview.signature),"Applied");
  assert.equal(hp.value,5);
  await advance(4);
  assert.equal(hp.value,5);
  await advance(1);
  assert.equal(hp.value,6);
});

test("multiple limits, a partial interval and independent FP share a fractional passage",async t=>{
  const {advance,service,hp,fp}=setup(t,[
    {amount:2,seconds:2,rules:{limit:1}}, {amount:6,seconds:2,rules:{limit:1}},
    {seconds:3}, {recovery:"fp",seconds:3}
  ]);
  await advance(1.5);
  const request={delta:5.5};
  const plan=service.preview(request);
  assert.deepEqual(plan.groups[0].lines.map(l=>l.count),[1,1,1,2]);
  await advance(request.delta);
  assert.deepEqual([hp.value,fp.value],[9,2]);
  assert.equal(service.preview(request).groups[0].lines[1].remaining,0);
});

test("a huge jump allocates by exhaustion, never iterating through seconds",t=>{
  const {service}=setup(t,[{amount:2,rules:{limit:10}},{}]);
  const preview=service.preview({delta:86400000});
  assert.deepEqual(preview.groups[0].lines.map(l=>l.count),[10,86399990]);
  assert.equal(preview.large,true);
  assert.equal(preview.review,true);
});

test("old clocks retain pending counts, progress and revision through decimal ticks and rewinds",()=>{
  let state={through:0,seconds:2,pending:4,remainder:1,revision:"old",occurrences:7};
  let worldTime=0;
  for(let n=0;n<10;n++){
    worldTime+=0.1;
    state=advanceClock(JSON.parse(JSON.stringify(state)),{worldTime,seconds:2,delta:0.1});
  }
  assert.deepEqual(state,{through:1,seconds:2,pending:5,remainder:0,revision:"old",occurrences:7});
  assert.equal(advanceClock(state,{worldTime:0.5,seconds:2,delta:0.5}),null);
  const after=advanceClock(state,{worldTime:1.25,seconds:2,delta:0.75});
  assert.equal(after.remainder,0.25);
  assert.equal(advanceClock(after,{worldTime:1.75,seconds:2,delta:0.5,paused:true}).remainder,0.25);
  assert.equal(intervalLabel(after.remainder,"pt-BR"),"0,25 s");
});

test("whole target times remain exact from fractional positions including midnight",()=>{
  const target={offset:0,hours:0,minutes:0,seconds:0};
  assert.equal(targetDelta(0.5,target),-0.5);
  assert.equal(targetDelta(86399.75,{...target,offset:1}),0.25);
  assert.equal(targetDelta(-0.3,{...target,offset:1}),0.3);
  assert.equal(planPassage([],0.5,{delta:-0.5,clockOnly:true}).clockOnly,true);
  assert.throws(()=>planPassage([],Infinity,{delta:1}));
});

test("an individually advanced clock only competes for uncovered time",()=>{
  const actor={uuid:"Actor.A",system:{attributes:{hp:{value:0,final:100}}}};
  const sources=[2,1].map((amount,i)=>({actor,
    item:{id:String(i),name:"item",system:{},equipmentOrigin:{stacking:"best"},
      flags:{gum:{periodic:{seconds:1,recovery:"hp",amount,rules:{limit:i ? 0 : 1}}}}},
    state:{through:i ? 0 : 2,seconds:1,remainder:0,pending:0}
  }));
  const plan=planPassage(sources,0,{delta:4});
  assert.deepEqual(plan.groups[0].lines.map(l=>l.count),[1,3]);
  assert.equal(plan.groups[0].pools.hp.value,5);
});
