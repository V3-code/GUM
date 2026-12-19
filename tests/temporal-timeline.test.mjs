import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTemporalService } from "../module/services/temporal-service.mjs";
import { projectInterval,planPassage } from "../module/utils/time-passage.mjs";
import { consumePending,periodicEvent } from "../module/utils/narrative-time.mjs";
import { normalizeRollRequest } from "../module/utils/roll-request-data.mjs";
import { resolveConditionalValue } from "../module/utils/effect-value-expression.mjs";

function fixture(seconds=1,rules) {
  const item={id:"pulse",uuid:"Item.pulse",type:"condition",system:{},flags:{gum:{periodic:{seconds,rules}}}};
  const items=[item];
  items.get=id=>items.find(i=>i.id===id);
  const actor={uuid:"Actor.A",items,flags:{gum:{temporal:{}}},async update(data){
    this.flags.gum.temporal.pulse=JSON.parse(JSON.stringify(data["flags.gum.temporal.pulse"]));
  }};
  return {actor,item};
}
const rest={activity:"rest",tags:["Sol","Água","sol"]};
const travel={activity:"travel",tags:["chuva"]};
const calendar={timeToComponents:time=>({hour:Math.floor(time/3600)%24,second:time%60})};

test("backlog preserves original times, tags and calendar after restart and partial review",async t=>{
  const old={game:globalThis.game,foundry:globalThis.foundry,ui:globalThis.ui};
  t.after(()=>Object.assign(globalThis,old));
  globalThis.game={time:{worldTime:99999,calendar},i18n:{format:k=>k}};
  globalThis.foundry={utils:{randomID:()=>crypto.randomUUID()}};
  globalThis.ui={notifications:{warn(){},info(){}}};
  const {actor}=fixture();
  const calls=[];
  const deps={actors:()=>[actor],authority:()=>true,pulse:async(_,event)=>{calls.push(event);return true}};
  const api=createTemporalService({...deps,prompt:async()=>null});
  await api.advance({phase:"advance",worldTime:3603,delta:11,context:rest});
  await new Promise(resolve=>setImmediate(resolve));
  await api.advance({phase:"advance",worldTime:3621,delta:18,context:travel});
  const review=()=>createTemporalService({...deps,prompt:async()=>"apply"}).review();
  await review();
  assert.equal(calls.length,25);
  assert.equal(actor.flags.gum.temporal.pulse.batches[0].first,3618);
  await review();
  assert.deepEqual(calls.map(e=>e.worldTime),Array.from({length:29},(_,i)=>3593+i));
  assert.deepEqual(calls[0].context,{activity:"rest",tags:["sol","água"]});
  assert.equal(calls[6].components.hour,0);
  assert.equal(calls[7].components.hour,1);
  assert.equal(calls[10].context.activity,"rest");
  assert.equal(calls[11].context.activity,"travel");
  assert.equal(calls[11].previousWorldTime,3603);
  assert.ok(calls.every(e=>e.timeKnown && e.reason==="periodicInterval"));
});

test("pauses, fractions, local advances and occurrence limits preserve the actual deadline",()=>{
  const row=fixture(10,{activities:["rest"],limit:3});
  const step=(end,delta,context)=>row.state=projectInterval(row,end,delta,context);
  step(15.25,15,rest);
  step(25.25,10,travel);
  step(30.25,5,rest);
  step(100.25,70,rest);
  assert.deepEqual(row.state.batches.map(b=>[b.first,b.count]),[[10.25,1],[30.25,2]]);
  assert.equal(periodicEvent(consumePending(row.state,2),row.item,"id",calendar).worldTime,40.25);
  const local=fixture(60);
  local.state=projectInterval(local,120,120,rest);
  const plan=planPassage([local],10,{delta:120,selected:[local.actor.uuid],context:rest});
  assert.equal(plan.rows[0].next.batches.length,1);
  assert.equal(consumePending(plan.rows[0].next,3).batches[0].first,240);
});

test("a million occurrences stay compact and skipped world time separates identical contexts",()=>{
  const row=fixture();
  row.state=projectInterval(row,1000000,1000000,rest);
  assert.equal(row.state.batches.length,1);
  row.state=planPassage([row],1000000,{delta:3600,clockOnly:true}).rows[0].next;
  const next=projectInterval(row,1003602,2,rest);
  assert.equal(next.batches.length,2);
  assert.equal(consumePending(next,1000000).batches[0].first,1003601);
});

test("legacy entries keep their last recorded horizon without inventing an exact timestamp",()=>{
  const row=fixture(5);
  row.state={owner:row.actor.uuid,seconds:5,through:60,pending:2,remainder:0};
  const next=projectInterval(row,70,10,travel);
  const legacy=periodicEvent(next,row.item,"old",calendar);
  assert.equal(legacy.worldTime,60);
  assert.equal(legacy.timeKnown,false);
  const fresh=periodicEvent(consumePending(next,2),row.item,"new",calendar);
  assert.equal(fresh.timeKnown,true);
  assert.equal(fresh.worldTime,65);
});

test("resistance snapshots retain event data and computed modifiers across chat serialization",()=>{
  const main=readFileSync(new URL("../scripts/main.js",import.meta.url),"utf8");
  const code=main.slice(main.indexOf("function buildEffectApplicationContext"),main.indexOf("async function _promptActivationResistance"));
  const snapshot=Function(code+";return buildEffectApplicationContext;")();
  const row=fixture();
  const eventData=periodicEvent(projectInterval(row,3600,1,rest),row.item,"event",calendar);
  const payload=snapshot({eventData,source:"condition",actor:row.actor});
  eventData.context.tags.length=0;
  const saved=JSON.parse(JSON.stringify(payload));
  assert.equal(saved.eventData.worldTime,3600);
  assert.equal(saved.actor,undefined);
  assert.equal(resolveConditionalValue('se(todos(atividade("rest"), circunstância("Água"), eventData.components.hour >= 1), 2, 1)',saved),"2");
  assert.equal(resolveConditionalValue("se(eventData.worldTime >= 3600, 4, 0)",saved),"4");
  assert.equal(snapshot({eventData:{type:"combat"}}).eventData,undefined);
  const req=normalizeRollRequest({test:{fixedModifier:4,fixedModifierFormula:""}});
  assert.equal(normalizeRollRequest(JSON.parse(JSON.stringify(req))).test.fixedModifier,4);
});
