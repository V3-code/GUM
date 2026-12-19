import test from "node:test";
import assert from "node:assert/strict";
import { pendingReview } from "../module/utils/time-review.mjs";
import { BATCH_LIMIT } from "../module/utils/temporal-clock.mjs";

function row(uuid, pending, {recovery, paused, interrupted} = {}) {
  return {
    actor:{uuid, name:"Guard"},
    item:{name:"Condition", flags:{gum:{periodic:{recovery}, manual_override:paused}}},
    state:{pending, interrupted}
  };
}

test("pending review uses service order, even with interleaved actors sharing a name", () => {
  const rows = [row("a",1), row("b",BATCH_LIMIT), row("a",2), row("a",50,{recovery:"hp"})];
  const before = structuredClone(rows);
  const preview = pendingReview(rows);
  assert.deepEqual(rows,before);
  assert.equal(preview.groups.length,2);
  assert.deepEqual(preview.groups[0].lines.map(line=>line.next),[1,0,50]);
  assert.equal(preview.groups[1].lines[0].next,BATCH_LIMIT-1);
  assert.equal(preview.ready,BATCH_LIMIT+50);
  assert.equal(preview.remaining,3);
});

test("pending review leaves paused and interrupted events pending and identifies equipment", () => {
  const rows = [row("a",10,{recovery:"fp",paused:true}),row("b",7,{interrupted:true})];
  rows[0].item.equipmentOrigin = {gearName:"Living blade"};
  const preview = pendingReview(rows);
  assert.equal(preview.ready,0);
  assert.equal(preview.remaining,17);
  assert.equal(preview.groups[0].lines[0].source,"Living blade");
  assert.deepEqual(preview.groups.map(g=>g.lines[0].mode),["Paused","Interrupted"]);
});

test("deferred rows release the batch and exceptions require explicit decisions",()=>{
  const rows=[row("a",500),row("b",30),row("c",12),row("c",5,{paused:true}),row("c",7,{interrupted:true})];
  rows[2].problem="Removed";
  const plan=pendingReview(rows,{choices:{0:"keep",1:"apply",2:"apply",3:"manual",4:"ack"}});
  assert.deepEqual(plan.actions.map(a=>a.next),[0,BATCH_LIMIT,0,0,0]);
  assert.equal(plan.manual,6);
  assert.equal(plan.remaining,plan.total-6-BATCH_LIMIT);
  assert.equal(pendingReview(rows,{choices:{2:"discard"}}).discarded,12);
  assert.equal(pendingReview(rows,{choices:{}}).remaining,plan.total);
});
