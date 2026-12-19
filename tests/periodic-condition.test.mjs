import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { clockFor, periodicView, preparePeriodicUpdate } from "../module/utils/periodic-condition.mjs";
const samples = JSON.parse(await readFile(new URL("../docs/examples/temporal/gum-teste-temporal.json", import.meta.url))).documents;
const revision = () => "new";
const update = (item, data, links=[]) => preparePeriodicUpdate(item,data,links,revision);

test("existing trial conditions round-trip without changing their effective schedule", () => {
  for (const item of samples) {
    const view = periodicView(item);
    assert.equal(view.frequency,1);
    assert.equal(view.unit,item.flags.gum.periodic.seconds);
    assert.equal(view.recovery,"hp");
    const data={"system.bindingMode":"periodic"};
    assert.deepEqual(update(item,data),{reset:false});
    assert.equal(data["flags.gum.periodic"].revision,"");
    assert.equal(data["flags.gum.periodic"].seconds,view.seconds);
    assert.equal(data["system.bindingMode"],"conditional");
  }
});

test("new condition defaults to linked effects and keeps expressions and old phases",()=>{
  const item={system:{when:"actor.active"}}, links=[{phase:"enter",uuid:"Item.test"}];
  const data={"system.bindingMode":"periodic"};
  update(item,data,links);
  assert.equal(data["flags.gum.periodic"].recovery,null);
  assert.equal(links[0].phase,"enter");
  assert.equal(item.system.when,"actor.active");
  assert.equal(update(item,{"system.bindingMode":"periodic",periodRecovery:"fp"}).error,"Conflict");
  assert.equal(update(samples[0],{},links).error,"Conflict");
});

test("converts units exactly and supports switching to FP, links and legacy mode",()=>{
  const data={periodUnit:"60",periodFrequency:"60",periodRecovery:"fp",periodAmount:"3"};
  update(samples[0],data);
  assert.deepEqual(data["flags.gum.periodic"],{unit:60,seconds:3600,recovery:"fp",amount:3,revision:"new"});
  assert(!Object.keys(data).some(key=>key.startsWith("period")));
  const effects={periodRecovery:""};
  update(samples[0],effects);
  assert.equal(effects["flags.gum.periodic"].recovery,null);
  const legacy={"system.bindingMode":"conditional"};
  update(samples[0],legacy);
  assert.equal(legacy["flags.gum.-=periodic"],null);
  const old={"system.bindingMode":"status-link"};
  update({system:{}},old);
  assert.deepEqual(old,{"system.bindingMode":"status-link"});
});

test("invalid intervals and quantities never become schedules",()=>{
  for(const value of ["",0,-1,2.3,"abc",1e30]) {
    assert.equal(update(samples[1],{periodFrequency:value}).error,"Invalid");
    assert.equal(update(samples[1],{periodAmount:value}).error,"Invalid");
  }
});

test("preserves elapsed time on equivalent edits, protects pending ticks and resets by revision",()=>{
  const state={owner:"Actor.a",seconds:3600,remainder:1200,pending:0};
  const parent={uuid:state.owner,flags:{gum:{temporal:{one:state}}}};
  const item={...samples[1],id:"one",parent};
  assert.equal(update(item,{periodUnit:60,periodFrequency:60}).reset,false);
  const data={periodFrequency:2};
  assert.equal(update(item,data).reset,true);
  const next={...item,flags:{gum:{periodic:data["flags.gum.periodic"]}}};
  assert.equal(clockFor(parent,next),null);
  state.pending=3;
  assert.equal(update(item,{periodAmount:2}).error,"Pending");
  assert.equal(update(item,{"system.bindingMode":"conditional"}).error,"Pending");
});
