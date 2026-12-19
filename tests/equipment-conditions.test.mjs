import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { prepareItemBundle } from "../module/utils/item-bundle-json.mjs";
import { inheritedConditions, loadEquipmentConditions, cleanupEquipmentClocks, validGrantSource } from "../module/utils/equipment-conditions.mjs";
import { libraryLinks, relocateLibrary } from "../module/utils/talent-library.mjs";
import { resolveEquipment } from "../module/utils/equipment-resolution.mjs";
import { createTemporalService } from "../module/services/temporal-service.mjs";
const bundle = JSON.parse(await readFile(new URL("../docs/examples/temporal/gum-teste-condicoes-equipamento.json",import.meta.url)));
const pack=prepareItemBundle(bundle,"world.demo");
const docs=new Map(pack.documents.map(d=>[d.uuid,{...d.data,uuid:d.uuid}]));
function makeActor(id){
  const items=[];
  items.get = key => items.find(i=>i.id===key);
  const actor={uuid:"Actor."+id,items,flags:{gum:{temporal:{},equipmentConditions:{}}},system:{attributes:{hp:{value:3,final:10},fp:{value:2,final:10}}},
    async update(changes){
      for(const [path,value] of Object.entries(changes)){
        const parts=path.split("."),key=parts.pop();
        const parent=parts.reduce((p,k)=>p[k],this);
        if(key.startsWith("-=")) delete parent[key.slice(2)];
        else parent[key]=structuredClone(value);
      }
    }};
  return actor;
}
const blade=()=>structuredClone({...docs.get(pack.rootUuid),id:"blade"});
const features=g=>g.system.eqp_modifiers.aurora.features_data;

test("bundle links survive import, carrying and equipping; the bearer never gains a copy",async()=>{
  const a=makeActor("a"), b=makeActor("b"), gear=blade();
  a.items.push(gear);
  await loadEquipmentConditions(a,async uuid=>docs.get(uuid));
  assert.equal(inheritedConditions(a).length,1);
  const service=createTemporalService({authority:()=>true,actors:()=>[a,b],pulse:async()=>true});
  let now=0;
  const advance=delta=>service.advance({phase:"advance",delta,worldTime:now+=delta});
  await advance(30);
  assert.equal(a.system.attributes.hp.value,3);
  gear.system.location="stored";
  await advance(600);
  assert.equal(inheritedConditions(a).length,0);
  gear.system.location="equipped";
  await advance(30);
  assert.equal(a.system.attributes.hp.value,4);
  assert.equal(a.system.attributes.fp.value,3);
  assert.equal(a.items.length,1);
  gear.system.location="carried";
  await advance(30);
  assert.equal(a.system.attributes.fp.value,3);
  a.items.pop();b.items.push(gear);
  await cleanupEquipmentClocks(a);
  assert.deepEqual(a.flags.gum.temporal,{});
  await advance(30);
  assert.equal(b.system.attributes.hp.value,3);
  await advance(30);
  assert.equal(b.system.attributes.hp.value,4);
  assert.equal(a.system.attributes.hp.value,4);
  assert.equal(inheritedConditions(b)[0].equipmentOrigin.gearName,gear.name);
});

test("stack policies, disabled modifiers and source lifecycle",()=>{
  const a=makeActor("a"), x=blade(), y=blade();
  y.id="other"; a.items.push(x,y);
  const resolve=uuid=>docs.get(uuid);
  const active=()=>inheritedConditions(a,{resolve});
  features(x).hp.condition_stacking=features(y).hp.condition_stacking="unique";
  assert.equal(active().length,1);
  features(y).hp.condition_stacking="stack";
  assert.equal(active().length,2);
  y.system.eqp_modifiers.aurora.enabled=false;
  features(x).hp.lifecycle="while_active";
  assert.equal(active().length,0);
  x.system.active=true;
  assert.equal(active().length,1);
  x.system.active=false;x.system.location="stored";features(x).hp.lifecycle="while_possessed";
  assert.equal(active().length,1);
  features(x).hp.enabled=false;
  assert.equal(active().length,0);
  assert.equal(resolveEquipment(y.system).grantedEffects.length,0);
  assert.equal(validGrantSource({type:"condition",system:{bindingMode:"status-link"}}),false);
});

test("highest rate wins per resource, then slower source resumes",()=>{
  const a=makeActor("a"), x=blade(), y=blade();
  y.id="other"; a.items.push(x,y);
  features(y).hp.condition_uuid="Item.fast";
  const resolve=uuid=>uuid==="Item.fast"?{type:"condition",uuid,flags:{gum:{periodic:{recovery:"hp",amount:2,seconds:30}}},system:{}}:docs.get(uuid);
  assert.deepEqual(inheritedConditions(a,{resolve}).map(c=>c.uuid),["Item.fast"]);
  a.items.pop();
  assert.equal(inheritedConditions(a,{resolve})[0].uuid,features(x).hp.condition_uuid);
});

test("continuous state is bearer-owned and provides one exit pass after deletion",async()=>{
  const actor=makeActor("a");actor.items.push(blade());
  const source={type:"condition",uuid:"Item.example",system:{effects:[{uuid:"Item.effect"}]}};
  const resolve=()=>source;
  const [c]=inheritedConditions(actor,{resolve});
  await c.setFlag("gum","wasActive",true);
  assert.equal(source.flags,undefined);
  actor.items.pop();
  const [exit]=inheritedConditions(actor,{resolve,exits:true});
  assert.equal(exit.getFlag("gum","manual_override"),true);
  assert.equal(exit.getFlag("gum","wasActive"),true);
  assert.equal(exit.system.effects[0].uuid,"Item.effect");
  await exit.setFlag("gum","wasActive",false);
  assert.deepEqual(inheritedConditions(actor,{resolve,exits:true}),[]);
});

test("portable library remaps modifier, condition and linked effect without requiring a tree",()=>{
  const documents=pack.documents.map(d=>structuredClone(d.data));
  const effect={_id:"TestEffect000001",type:"effect",system:{}};
  documents.push(effect);
  documents.find(d=>d.type==="condition").system.effects=[{uuid:"Compendium.world.demo.Item."+effect._id}];
  const links=libraryLinks(documents,"world.demo");
  assert.equal(links.external.size,0);
  assert.equal(links.internal.size,4);
  const copies=relocateLibrary(documents,links,"world.another");
  assert(!JSON.stringify(copies).includes("world.demo"));
  assert.equal(features(copies.find(c=>c.type==="equipment")).hp.condition_uuid,"Compendium.world.another.Item."+pack.idByKey.get("hp"));
});
