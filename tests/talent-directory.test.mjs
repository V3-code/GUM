import test from "node:test";
import assert from "node:assert/strict";
import { TalentDirectory } from "../module/item/talent-directory.mjs";

globalThis.game = { i18n: { lang: "pt-BR", localize: key => key, format: (key, data) => key + JSON.stringify(data) } };

test("directory indexes only lightweight fields once, filters compatible types and pages results", () => {
  const directory = new TalentDirectory("equipment");
  const items = new Map();
  for (let i = 40; i > 0; i--) {
    items.set(i, { id: i, type: "eqp_modifier", name: "Penetração de armadura " + i,
      get system() { throw Error("inspected reward data while indexing"); } });
  }
  items.set("a", { id: "a", type: "advantage", name: "Reflexos" });
  items.set("b", { id: "b", type: "skill", name: "Reflexos" });
  const first = directory.search(items);
  assert.equal(first.matches.length, 15);
  assert.equal(first.more, true);
  assert.equal(first.matches[1].id, 2);
  directory.query = "ARMADURA penetraCAO";
  directory.limit = 30;
  const cached = { values() { throw Error("read directory twice"); } };
  assert.equal(directory.search(cached).matches.length, 30);
  directory.type = "advantage";
  assert.equal(directory.search(cached).matches.length, 0);
  directory.query = "reflexos";
  directory.type = "";
  assert.deepEqual(directory.search(cached).matches.map(row => row.id), ["a"]);
  items.delete("a");
  directory.invalidate();
  assert.deepEqual(directory.search(items), { matches: [], more: false });
});

test("directory uses tree pricing, respects mode changes and invalidates prices", () => {
  const item = { id: "a", uuid: "Item.a", type: "advantage", system: { points: 5 } };
  const actor = new TalentDirectory("actor");
  assert.match(actor.price(item, "points").price, /"points":5/);
  assert.match(actor.price(item, "quantity").price, /OneChoice/);
  item.system.points = -3;
  actor.invalidate();
  assert.equal(actor.price(item, "points").negative, true);
  const equipment = new TalentDirectory("equipment");
  assert.match(equipment.price({ ...item, type: "disadvantage" }, "mixed").price, /OneChoice/);
});

test("spell trees only list effects and reuse the default point cost", () => {
  const spells = new TalentDirectory("spell");
  const item = { id: "a", uuid: "Item.a", name: "Fogo", type: "effect", system: {} };
  assert.equal(spells.search([item, { ...item, type: "spell" }]).matches.length, 1);
  assert.match(spells.price(item, "mixed").price, /"points":1/);
});

test("configured talent packs keep priority and UUID-specific prices without loading unrelated documents", async () => {
  const directory = new TalentDirectory("equipment");
  const calls = [];
  const sources = ["world.second", "missing", "world.first"];
  game.settings = { get: () => ({ talentTrees: sources, skills: ["other"] }) };
  game.packs = new Map(["world.first", "world.second", "other"].map((id, i) => [id, {
    documentName: "Item",
    async getIndex() {
      calls.push(id);
      return [{ _id: "same", type: "eqp_modifier", name: "Lâmina" }, { _id: "skill", type: "skill", name: "Lâmina" }];
    },
    async getDocument(key) {
      calls.push("document:" + id);
      return { id: key, uuid: "Compendium." + id + ".Item." + key, type: "eqp_modifier", system: { points: 3 + i } };
    }
  }]));
  const world = [{ id: "same", type: "eqp_modifier", name: "Lâmina" }];
  await directory.loadSources();
  await directory.loadSources();
  directory.query = "lamina";
  const { matches } = directory.search(world);
  assert.deepEqual(calls, ["world.second", "world.first"]);
  assert.deepEqual(directory.invalidSources, ["missing"]);
  assert.deepEqual(matches.map(m => m.pack), [undefined, "world.second", "world.first"]);
  assert.match(directory.price(await directory.resolve(matches[1]), "points").price, /"points":4/);
  assert.match(directory.price(await directory.resolve(matches[2]), "points").price, /"points":3/);
  sources.length = 0;
  await directory.loadSources();
  assert.equal(directory.search(world).matches.length, 1);
});
