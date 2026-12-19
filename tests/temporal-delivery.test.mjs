import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseCompendiumLibraryExport } from "../module/utils/compendium-library-json.mjs";
import { createTemporalService } from "../module/services/temporal-service.mjs";
import { periodicView } from "../module/utils/periodic-condition.mjs";
import { matchesWorldOperation } from "../module/utils/temporal-clock.mjs";

const read = path=>readFile(new URL("../"+path,import.meta.url),"utf8");
const json = async path=>JSON.parse(await read(path));

test("documented rest, rain and rest sequence survives reload and stops at three awards",async t=>{
  const {documents}=parseCompendiumLibraryExport(await json("docs/examples/temporal/gum-teste-contexto-narrativo.json"));
  const item=documents[0];
  item.id=item._id;
  const items=[item];
  items.get=id=>items.find(i=>i.id===id);
  const fp={value:0,final:10};
  const actor={uuid:"Actor.restart",items,flags:{gum:{temporal:{}}},system:{attributes:{fp}},
    async update(data){
      this.flags.gum.temporal[item.id]=structuredClone(data["flags.gum.temporal."+item.id]);
      fp.value=data["system.attributes.fp.value"] ?? fp.value;
    }};
  item.parent=actor;
  const old=globalThis.game;
  t.after(()=>{globalThis.game=old});
  globalThis.game={time:{worldTime:0}};
  async function advance(delta,tags=["solo natural"]){
    const service=createTemporalService({authority:()=>true,actors:()=>[actor]});
    const request={selected:[actor.uuid],delta,context:{activity:"rest",tags}};
    const preview=service.preview(request);
    const before=fp.value;
    assert.equal(await service.apply(request,preview.signature,true),"Applied");
    assert.equal(fp.value-before,preview.total);
    actor.flags=JSON.parse(JSON.stringify(actor.flags));
  }
  await advance(300);
  await advance(600,["SOLO NATURAL","Chuva"]);
  assert.equal(periodicView(item).remainder,300);
  assert.equal(fp.value,0);
  await advance(300);
  assert.equal(fp.value,1);
  await advance(3600);
  await advance(600);
  assert.equal(fp.value,3);
  assert.equal(periodicView(item).occurrences,3);
  assert.equal(game.time.worldTime,0);
});

test("clock and journal agree at microsecond precision without accepting a different advance",()=>{
  const job={id:"job",kind:"world",start:0.1,end:0.1+0.2};
  assert.equal(matchesWorldOperation(job,0.3,0.2),true);
  assert.equal(matchesWorldOperation(job,0.3,0.2,"other"),false);
  assert.equal(matchesWorldOperation(job,0.3,0.1,"job"),false);
  assert.equal(matchesWorldOperation({...job,kind:"local"},0.3,0.2),false);
  assert.equal(matchesWorldOperation(job,0.300002,0.2),false);
});

test("temporal labels share keys and placeholders in both supported languages",async()=>{
  const dictionaries=await Promise.all(["pt-BR","en"].map(lang=>json("lang/"+lang+".json")));
  const keys=new Set(dictionaries.flatMap(dict=>Object.keys(dict)));
  for(const path of ["templates/apps/time-passage.hbs","templates/items/condition-sheet.hbs","templates/apps/gm-screen.hbs"]){
    for(const [,key] of (await read(path)).matchAll(/localize\s+["'](GUM\.[\w.]+)["']/g)) keys.add(key);
  }
  const placeholders=value=>(value.match(/\{\w+\}/g)??[]).sort();
  for(const key of keys){
    if(!/^GUM\.(Passage|Time|Period|Narrative)\./.test(key)) continue;
    const [pt,en]=dictionaries.map(dict=>dict[key]);
    assert.ok(pt && en,key);
    assert.deepEqual(placeholders(pt),placeholders(en),key);
  }
});
