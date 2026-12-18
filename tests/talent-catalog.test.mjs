import assert from "node:assert/strict";
import test from "node:test";
import { listTalentTrees, previewCatalogTree, getTalentTree } from "../module/services/talent-tree-service.mjs";
import { contentSourceService } from "../module/services/content-source-service.mjs";

test("a shared pack supplies rewards and ready trees independently while respecting priorities and enrollment", async () => {
  let mode = "configured";
  const reads = [];
  const tree = (name, scope = "actor", selfEnroll = true) => ({
    name, type: "talent_tree", system: { scope, selfEnroll }, testUserPermission: () => true
  });
  const packs = ["first", "second", "other", "hidden"].map(collection => ({
    collection, visible: collection !== "hidden", documentName: "Item", testUserPermission: () => true,
    async getIndex() {
      reads.push(collection);
      return [tree(collection), tree("item", "equipment"), tree("private", "actor", false),
        { type: "skill", name: "skill" }].map((entry, i) => ({ ...entry, _id: String(i) }));
    }
  }));
  packs.get = id => packs.find(p => p.collection === id);
  globalThis.game = {
    items: [{ ...tree("world"), uuid: "Item.world" }, { ...tree("secret"), testUserPermission: () => false }],
    user: { isGM: false }, i18n: { lang: "pt-BR" }, packs,
    settings: { get: (_, key) => key === "contentSources" ? { talentTrees: ["second", "missing", "hidden", "first"] } : mode }
  };
  const names = async scope => (await listTalentTrees(scope)).map(row => row.name);
  assert.deepEqual(await names(), ["world", "second", "first"]);
  assert.deepEqual(reads, ["second", "first"]);
  assert.deepEqual(await names("equipment"), ["item", "item"]);
  const sources = await contentSourceService.getIndex("talentTrees");
  assert.ok(sources.entries.length && sources.entries.every(e => e.type === "skill"));
  const doc = { ...tree("second"), pack: "second", uuid: "Compendium.second.Item.0" };
  globalThis.fromUuid = async () => doc;
  assert.equal(await previewCatalogTree(doc.uuid, "actor"), doc);
  mode = "world";
  assert.deepEqual(await names(), ["world"]);
  assert.equal(await previewCatalogTree(doc.uuid, "actor"), null);
  assert.equal(await getTalentTree(doc.uuid), doc);
  mode = "all";
  assert.deepEqual(await names(), ["world", "first", "second", "other"]);
  game.user.isGM = true;
  assert.ok((await names()).includes("private"));
});
