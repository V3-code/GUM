import test from "node:test";
import assert from "node:assert/strict";
import { buildCompendiumLibraryExport, parseCompendiumLibraryExport } from "../module/utils/compendium-library-json.mjs";
import { collectTalentDependencies, libraryLinks, relocateLibrary } from "../module/utils/talent-library.mjs";
import { prepareItemBundle } from "../module/utils/item-bundle-json.mjs";
import { prepareTalentReward } from "../module/utils/talent-tree.mjs";

const wrap = data => ({ documentName: "Item", toObject: () => structuredClone(data) });
const ward = { _id: "abc", name: "Ward", type: "effect", system: { actions: [] } };
const source = "Compendium.world.old.Item.abc";
const destination = "Compendium.world.new.Item.abc";
const tree = { _id: "tree", name: "Test", type: "talent_tree", system: {
  scope: "equipment", description: source, nodes: [
    { id: "fire", reward: ward, sourceUuid: source, points: 2, effect: { trigger: "damage" } },
    { id: "ice", reward: ward, sourceUuid: "Item.abc", points: 3 }
  ]
} };

test("export and reimport preserve distinct sources with a shared ID, nested links and acquisition costs", async () => {
  const gear = { _id: "gear", type: "equipment", flags: { gum: { talentTrees: [{
    uuid: "Compendium.world.old.Item.tree", definition: { ...tree, uuid: "Compendium.world.old.Item.tree" },
    acquisitions: [], grants: { points: 0 }
  }] } } };
  const library = buildCompendiumLibraryExport({ collection: "world.old" }, [tree, ward, gear].map(wrap));
  const external = { ...ward, system: { passiveEffects: { one: { effectUuid: source } } } };
  const collect = () => collectTalentDependencies(library, async uuid => {
    assert.equal(uuid, "Item.abc");
    return wrap(external);
  });
  const { included } = await collect();
  assert.equal(included.length, 1);
  assert.equal((await collect()).included[0].data._id, included[0].data._id);
  library.dependencies = included.map(({ uuid, data }) => ({ uuid, id: data._id }));
  library.documents.push(included[0].data);
  const { documents, sourceCollection, dependencies } = parseCompendiumLibraryExport(JSON.parse(JSON.stringify(library)));
  const links = libraryLinks(documents, sourceCollection, dependencies);
  assert.equal(links.external.size, 0);
  const results = relocateLibrary(documents, links, "world.new");
  const [first, second] = results[0].system.nodes;
  assert.equal(first.sourceUuid, destination);
  assert.equal(prepareTalentReward(first, "equipment").effect.effectUuid, destination);
  assert.equal(prepareTalentReward(first, "equipment").points, 2);
  assert.equal(second.sourceUuid, "Compendium.world.new.Item." + results[3]._id);
  assert.notEqual(first.sourceUuid, second.sourceUuid);
  assert.equal(results[3].system.passiveEffects.one.effectUuid, destination);
  const record = results[2].flags.gum.talentTrees[0];
  assert.equal(record.uuid, "Compendium.world.new.Item.tree");
  assert.equal(record.definition.uuid, record.uuid);
  assert.deepEqual(record.definition.system.nodes, results[0].system.nodes);
  assert.equal(results[0].system.description, source);
  assert.equal(documents[0].system.nodes[0].sourceUuid, source);
  assert.deepEqual(relocateLibrary(documents, links, "world.new"), results);
});

test("legacy exports retain ambiguous links until a target is supplied", () => {
  const docs = [structuredClone(tree), ward];
  docs[0].system.nodes[1].linkedEffect = { uuid: source };
  const links = libraryLinks(docs);
  assert.equal(links.external.size, 2);
  assert.deepEqual(relocateLibrary(docs, links, "world.new"), docs);
  const [copy] = relocateLibrary(docs, links, "world.new", new Map([[source, destination]]));
  assert.equal(copy.system.nodes[1].linkedEffect.uuid, destination);
  assert.equal(copy.system.nodes[1].sourceUuid, "Item.abc");
  assert.throws(() => libraryLinks([tree, { ...ward, type: "skill" }], "world.old"), /Invalid reference/);
});

test("item bundles resolve source and modifier effect by key in the destination", () => {
  const input = { format: "gum-item-bundle", version: 1, id: "pack", root: "tree", documents: {
    tree: { type: "talent_tree", name: "Tree", system: { nodes: [{ sourceRef: "mod", linkedEffectRef: "ward" }] } },
    mod: { name: "Mod", type: "modifier", system: {} },
    ward: { name: "Ward", type: "effect", system: {} }
  } };
  const prepared = prepareItemBundle(input, "world.new");
  const node = prepared.documents.find(entry => entry.root).data.system.nodes[0];
  assert.equal(node.sourceUuid, prepared.uuidByKey.get("mod"));
  assert.equal(node.reward.type, "modifier");
  assert.equal(node.linkedEffect.uuid, prepared.uuidByKey.get("ward"));
});

test("GUM import dialog writes a mixed library to a renamed pack and updates it by ID", async t => {
  globalThis.Hooks = { on() {} };
  const { importFromJson } = await import("../module/apps/importers.js");
  const file = buildCompendiumLibraryExport({ collection: "world.old" }, [tree, ward].map(wrap));
  let input, dialog;
  const stored = new Map();
  const pack = { collection: "world.new", title: "New", locked: false, metadata: { type: "Item", name: "new" },
    getDocuments: async () => [...stored.values()] };
  globalThis.document = { createElement() { return input = { click() {} }; } };
  globalThis.game = { user: { isGM: true }, packs: [pack], i18n: { localize: key => key, format: key => key } };
  globalThis.ui = { notifications: { info() {}, error: message => assert.fail(message) } };
  globalThis.Dialog = class { constructor(config) { dialog = config; } render() {} };
  globalThis.fromUuid = async () => null;
  const write = (docs, create) => {
    for (const data of docs) {
      assert.equal(stored.has(data._id), !create);
      stored.set(data._id, { ...data, id: data._id });
    }
  };
  globalThis.Item = { createDocuments: docs => write(docs, true), updateDocuments: docs => write(docs, false) };
  t.after(() => {
    for (const key of ["Hooks", "document", "game", "ui", "Dialog", "fromUuid", "Item"]) delete globalThis[key];
  });
  for (let pass = 0; pass < 2; pass++) {
    await importFromJson({ pack });
    await input.onchange({ target: { files: [{ name: "tree.json", text: async () => JSON.stringify(file) }] } });
    assert.match(dialog.content, /MissingLinks/);
    globalThis.fromUuid = async uuid => uuid === "Item.new" ? { uuid, documentName: "Item", type: "effect" } : null;
    await dialog.buttons.import.callback({ find: () => ({ val: () => "Item.new", prop: () => false }) });
    assert.equal(stored.size, 2);
    assert.deepEqual(stored.get("tree").system.nodes.map(n => n.sourceUuid), [destination, "Item.new"]);
  }
});
