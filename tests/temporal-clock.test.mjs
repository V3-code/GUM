import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { advanceClock, recoveryChange, BATCH_LIMIT } from "../module/utils/temporal-clock.mjs";
import { createTemporalService } from "../module/services/temporal-service.mjs";
import { parseCompendiumLibraryExport } from "../module/utils/compendium-library-json.mjs";

const library = parseCompendiumLibraryExport(JSON.parse(await readFile(new URL("../docs/examples/temporal/gum-teste-temporal.json", import.meta.url))));
const jump = (worldTime, delta) => ({ phase: delta > 0 ? "advance" : "rewind", worldTime, delta });
const step = (state, t, delta, paused = false) => advanceClock(state, { ...jump(t, delta), seconds: 3600, paused });
const settle = () => new Promise(resolve => setImmediate(resolve));

test("partial time survives serialization, pause, rewind, duplicate and overlap", () => {
  const a = step(null, 900, 900);
  const b = step(JSON.parse(JSON.stringify(a)), 2700, 1800);
  const c = step(b, 3900, 1200);
  assert.deepEqual([c.pending,c.remainder],[1,300]);
  assert.equal(step(c, 3900, 1200),null);
  assert.equal(step(c, 0, -3900),null);
  assert.equal(step(c, 4000, 4000).remainder,400);
  const d = step(c, 7500, 3600, true);
  assert.equal(d.remainder,300);
  assert.equal(step(d, 18300,10800).pending,4);
});

test("invalid jumps, overflow and excessive resources", () => {
  for (const n of [0,NaN,Infinity,-1,0.5,Number.MAX_SAFE_INTEGER+1])
    assert.equal(advanceClock(null,{seconds:n,worldTime:1,delta:1}),null);
  assert.equal(recoveryChange({value:12,final:10},300,1),0);
  assert.equal(recoveryChange({value:-2,final:10},864000,1),12);
  assert.throws(()=>step({...step(null,3600,3600),pending:Number.MAX_SAFE_INTEGER},7200,3600));
});

let serial = 0;
globalThis.foundry = {utils:{randomID:()=>String(++serial)}};
globalThis.game = {i18n:{format:key=>key}};
globalThis.ui = {notifications:{info(){},warn(){},error(){}}};
function runtime(index=0) {
  const item = structuredClone(library.documents[index]);
  item.id = item._id;
  const items = [item];
  items.get = id => items.find(i=>i.id===id);
  const hp = {value:1,final:15};
  const state = {};
  const writes = [], pulses = [], dialogs = [];
  const actor = {uuid:"Actor.test", items, flags:{gum:{temporal:state}}, system:{attributes:{hp}},
    async update(data) {
      writes.push(data);
      state[item.id] = structuredClone(data["flags.gum.temporal."+item.id]);
      hp.value = data["system.attributes.hp.value"] ?? hp.value;
    }};
  const deps = {actors:()=>[actor,actor], authority:()=>true,
    pulse:async (_,event)=>{pulses.push(event);return true;},
    prompt:rows=>new Promise(resolve=>dialogs.push({rows,resolve}))};
  return {item,hp,writes,pulses,dialogs,deps,clock:()=>state[item.id],service:createTemporalService(deps)};
}

test("simultaneous world hooks serialize, restart cannot replay prior hours",async()=>{
  const {hp,service,deps,clock} = runtime(1);
  await Promise.all([service.advance(jump(1800,1800)), service.advance(jump(3600,1800)), service.advance(jump(3600,1800))]);
  assert.equal(hp.value,2);
  const restart = createTemporalService(deps);
  await restart.advance(jump(3600,3600));
  await restart.advance(jump(0,-3600));
  await restart.advance(jump(7200,7200));
  assert.equal(hp.value,3);
  assert.equal(clock().pending,0);
});

test("ten days of per-second recovery stay pending, then cap with one resource update",async()=>{
  const {hp,service,writes,dialogs,clock} = runtime();
  await service.advance(jump(864000,864000));
  await settle();
  assert.equal(dialogs.length,1);
  assert.equal(hp.value,1);
  assert.equal(clock().pending,864000);
  await service.advance(jump(864002,2));
  dialogs[0].resolve("apply");
  await settle();
  assert.equal(hp.value,15);
  assert.equal(clock().pending,2);
  assert.equal(writes.filter(row=>"system.attributes.hp.value" in row).length,1);
});

test("defer and settle manually across restart, without replay or unauthorized changes",async()=>{
  const {hp,service,deps,dialogs,clock} = runtime();
  await createTemporalService({...deps,authority:()=>false}).advance(jump(50,50));
  assert.equal(clock(),undefined);
  await service.advance(jump(50,50));
  await settle();
  dialogs[0].resolve(null);
  await settle();
  assert.equal(clock().pending,50);
  await createTemporalService({...deps,prompt:async()=>"manual"}).review();
  assert.equal(hp.value,1);
  assert.equal(clock().pending,0);
});

test("nonlinear effects require explicit bounded batches, never one call per second of a large jump",async()=>{
  const {item,service,dialogs,clock,pulses} = runtime();
  delete item.flags.gum.periodic.recovery;
  await service.advance(jump(864000,864000));
  await settle();
  assert.equal(pulses.length,0);
  dialogs[0].resolve("apply");
  await settle();
  assert.equal(pulses.length,BATCH_LIMIT);
  assert.equal(clock().pending,864000-BATCH_LIMIT);
  assert.equal(new Set(pulses.map(e=>e.eventId)).size,BATCH_LIMIT);
  assert(pulses.every(e=>e.periodicItemId===item.id));
});

test("manual override pauses accumulation and retains the remaining time",async()=>{
  const {item,service,hp,clock} = runtime(1);
  await service.advance(jump(3500,3500));
  item.flags.gum.manual_override = true;
  await service.advance(jump(7100,3600));
  assert.equal(clock().remainder,3500);
  item.flags.gum.manual_override = false;
  await service.advance(jump(7200,100));
  assert.equal(hp.value,2);
});
