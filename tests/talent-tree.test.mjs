import { syncTalentDefinition, talentVersionState, talentReview as versionReview } from "../module/services/talent-tree-service.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { canRevokeTalent, evaluateTalentDraft, prepareTalentReward, talentPrerequisiteOptions, validateTalentDefinition } from "../module/utils/talent-tree.mjs";
import { isManagedTalentItem, adjustTalentBudget, enrollInTalentTree, linkTalentItem, purchaseTalents, revokeTalent, talentPurchaseSignature } from "../module/services/talent-tree-service.mjs";
import { decorateTalentTree, layoutTalentTier, planTalentRoutes } from "../module/apps/talent-tree-graph.mjs";

const tiers = [{ id: "start", threshold: 0 }, { id: "trained", threshold: 5 }, { id: "veteran", threshold: 9 }];
const talent = (id, points, tierId = "start", requires = "") => ({ id, tierId, requires, level: null,
  reward: { name: id, type: "advantage", system: { points } } });
const nodes = [talent("voice", 2), talent("presence", 3), talent("order", 3, "trained", "voice"),
  talent("effort", 4, "trained", "presence"), talent("command", 6, "veteran", "order"), talent("rescue", 5, "veteran", "effort")];
const tree = { mode: "points", selfEnroll: true, tiers, nodes };
const enrollment = { grants: { points: 9, quantity: 3 }, acquisitions: [] };

test("same-tier paths keep their direction and overlapping paths use different lanes", () => {
  const tier = [talent("a", 1, "trained", ["b", "c", "earlier"]), talent("b", 1, "trained"), talent("c", 1, "trained"),
    talent("d", 1, "trained", "e"), talent("e", 1, "trained")];
  const { connections, laneCount } = layoutTalentTier(tier);
  assert.deepEqual(connections.get("a"), [
    { source: "b", target: "a", lane: 0 }, { source: "c", target: "a", lane: 1 },
    { source: "earlier", target: "a", lane: null }
  ]);
  assert.deepEqual(connections.get("d"), [{ source: "e", target: "d", lane: 0 }]);
  assert.equal(laneCount, 2);
});

test("a point draft unlocks tiers before confirming while retaining unmet requirements", () => {
  const initial = evaluateTalentDraft(tree, enrollment, []);
  assert.equal(initial.status.get("voice").state, "available");
  assert.equal(initial.status.get("effort").state, "blocked");
  const draft = evaluateTalentDraft(tree, enrollment, ["voice", "presence", "effort"]);
  assert.equal(draft.valid, true);
  assert.equal(draft.drafted, 9);
  assert.equal(draft.balance, 0);
  assert.equal(draft.status.get("rescue").reason, "NeedsBalance");
  assert.equal(draft.status.get("command").reason, "NeedsTalent");
  assert.equal(evaluateTalentDraft(tree, enrollment, ["presence", "effort"]).valid, false);
  assert.equal(evaluateTalentDraft(tree, enrollment, ["effort", "presence", "voice"]).valid, true);
});

test("one exclusive choice per group applies across item tree scopes", () => {
  const effects = [
    { id: "first", tierId: "start", sourceUuid: "Item.first", budget: "points", exclusiveGroup: "Path",
      reward: { name: "First", type: "effect", system: {} } },
    { id: "second", tierId: "start", sourceUuid: "Item.second", budget: "quantity", exclusiveGroup: " path ",
      reward: { name: "Second", type: "effect", system: {} } },
    { id: "independent", tierId: "start", sourceUuid: "Item.independent",
      reward: { name: "Independent", type: "effect", system: {} } }
  ];
  for (const scope of ["trait", "power", "spell"]) {
    const definition = { ...tree, scope, mode: "mixed", nodes: effects };
    const draft = evaluateTalentDraft(definition, enrollment, ["second", "first", "independent"]);
    assert.equal(draft.valid, false);
    assert.deepEqual([...draft.pending.keys()], ["second", "independent"]);
    assert.equal(draft.status.get("first").reason, "ExclusiveTalent");
    assert.equal(draft.status.get("first").conflict, "second");
    assert.equal(evaluateTalentDraft(definition, enrollment, ["first"]).valid, true);
  }
});

test("the native cost uses the configured level and leaves the source immutable", () => {
  const node = talent("command", 0, "veteran");
  Object.assign(node.reward.system, { can_level: true, points_per_level: 3, level: 1 });
  node.level = 2;
  const { reward, points } = prepareTalentReward(node);
  assert.equal(reward.system.level, 2);
  assert.equal(points, 6);
  assert.equal(node.reward.system.level, 1);
  const spell = { level: 2, reward: { type: "spell", system: { points: 1, difficulty: "M", auto_points: true } } };
  assert.equal(prepareTalentReward(spell).points, 8);
  assert.equal(prepareTalentReward({ ...spell, reward: { ...spell.reward, system: { ...spell.reward.system, auto_points: false } } }).points, 1);
  const freeSpell = { ...spell, reward: { ...spell.reward, system: { points: 0, difficulty: "linear", cost_per_level: 0 } } };
  assert.equal(prepareTalentReward(freeSpell).points, 0);
  const power = { level: 2, reward: { type: "power", system: { points: 5, level: 1, can_level: true, points_per_level: 3, points_skill: 2 } } };
  assert.equal(prepareTalentReward(power).points, 13);
});

test("quantity mode counts linked talents toward tiers while leaving their balance intact", () => {
  const quantityTree = { ...tree, mode: "quantity", tiers: [{ id: "start", threshold: 0 }, { id: "trained", threshold: 2 }] };
  const linked = { ...enrollment, acquisitions: [{ nodeId: "voice", points: 0, waived: true }] };
  const draft = evaluateTalentDraft(quantityTree, linked, ["presence", "effort"]);
  assert.equal(draft.valid, true);
  assert.equal(draft.drafted, 2);
  assert.equal(draft.balance, 1);
});

test("definitions reject cycles and corrections preserve dependent acquisitions", () => {
  assert.equal(validateTalentDefinition(tiers, nodes), null);
  assert.equal(validateTalentDefinition(tiers, [talent("a", 2, "start", "b"), talent("b", 2, "start", "a")]), "InvalidPrerequisite");
  const record = { acquisitions: [{ nodeId: "voice", points: 2 }, { nodeId: "presence", points: 3 }, { nodeId: "effort", points: 4 }] };
  assert.equal(canRevokeTalent(tree, record, "presence"), false);
  assert.equal(canRevokeTalent(tree, record, "voice"), false);
  assert.equal(canRevokeTalent(tree, record, "effort"), true);
});

test("all prerequisites must be acquired and the editor excludes later tiers and cycles", () => {
  const candidate = { ...nodes[2], requires: ["voice", "presence"] };
  const dependent = { ...nodes[3], requires: ["order"] };
  const independent = talent("independent", 1, "trained");
  const multiTree = { ...tree, nodes: [nodes[0], nodes[1], candidate, dependent, independent, nodes[4]] };
  assert.equal(validateTalentDefinition(tiers, multiTree.nodes), null);
  assert.deepEqual(talentPrerequisiteOptions(candidate, tiers, multiTree.nodes).map(node => node.id), ["independent"]);
  assert.deepEqual(evaluateTalentDraft(multiTree, enrollment, []).status.get("order").missing, ["voice", "presence"]);
  const draft = evaluateTalentDraft(multiTree, enrollment, ["voice", "presence", "order", "independent"]);
  assert.equal(draft.valid, true);
  assert.equal(draft.drafted, 9);
  const invalid = { ...candidate, requires: ["voice", "effort"] };
  assert.equal(validateTalentDefinition(tiers, multiTree.nodes.map(node => node.id === candidate.id ? invalid : node)), "InvalidPrerequisite");
  const record = { acquisitions: [{ nodeId: "voice", points: 2 }, { nodeId: "presence", points: 3 }, { nodeId: "order", points: 3 }] };
  assert.equal(canRevokeTalent(multiTree, record, "presence"), false);
  assert.equal(canRevokeTalent(multiTree, record, "voice"), false);
  assert.equal(canRevokeTalent(multiTree, record, "order"), true);
});

test("a template cannot be granted as a reward even in choice mode", () => {
  const template = { ...nodes[0], reward: { name: "Model", type: "template", system: {} } };
  assert.equal(validateTalentDefinition(tiers, [template]), "UnsupportedReward");
  assert.equal(evaluateTalentDraft({ ...tree, mode: "quantity", nodes: [template] }, enrollment, [template.id]).valid, false);
});

test("skills use the native relative-level cost and consume one choice in quantity mode", () => {
  const skill = { ...talent("sword", 1), level: 2, reward: {
    name: "Sword", type: "skill", system: { points: 1, skill_level: -1, difficulty: "M", auto_points: true }
  } };
  assert.equal(validateTalentDefinition(tiers, [skill]), null);
  const prepared = prepareTalentReward(skill);
  assert.equal(prepared.reward.system.skill_level, 2);
  assert.equal(prepared.reward.system.points, 8);
  assert.equal(skill.reward.system.skill_level, -1);
  const points = evaluateTalentDraft({ ...tree, nodes: [skill] }, enrollment, [skill.id]);
  const choices = evaluateTalentDraft({ ...tree, mode: "quantity", nodes: [skill] }, enrollment, [skill.id]);
  assert.equal(points.drafted, 8);
  assert.equal(choices.drafted, 1);
  assert.equal(choices.status.get(skill.id).points, 8);
});

test("negative final costs and disadvantages are ineligible in both purchase modes", () => {
  const adjusted = talent("adjusted", 3);
  adjusted.reward.system.modifiers = { discount: { cost: "-5" } };
  const drawback = talent("drawback", 0);
  drawback.reward.type = "disadvantage";
  const free = talent("free", 0);
  assert.equal(validateTalentDefinition(tiers, [adjusted]), "NegativeCost");
  assert.equal(validateTalentDefinition(tiers, [drawback]), "UnsupportedReward");
  assert.equal(validateTalentDefinition(tiers, [free]), null);
  for (const mode of ["points", "quantity"]) {
    const setup = { ...tree, mode, nodes: [adjusted, drawback, free] };
    const draft = evaluateTalentDraft(setup, enrollment, [adjusted.id, drawback.id, free.id]);
    assert.deepEqual([...draft.pending.keys()], [free.id]);
    assert.equal(draft.status.get(adjusted.id).reason, "NegativeCost");
    const legacy = evaluateTalentDraft(setup, { ...enrollment, acquisitions: [{ nodeId: adjusted.id, points: null }] }, []);
    assert.equal(legacy.status.get(adjusted.id).state, "acquired");
  }
});

test("shared definitions support independent actors and undo only the purchased item", async t => {
  const definition = { name: "Leadership", uuid: "Item.leadership", type: "talent_tree", system: tree,
    ownership: { default: 2 }, testUserPermission: () => true };
  let id = 0;
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => `id${++id}` } };
  globalThis.fromUuid = async () => definition;
  globalThis.game = { user: { isGM: true } };
  globalThis.CONST = { DOCUMENT_OWNERSHIP_LEVELS: { OBSERVER: 2 } };
  t.after(() => { for (const key of ["foundry", "fromUuid", "game", "CONST"]) delete globalThis[key]; });
  const makeActor = uuid => ({
    uuid, isOwner: true, items: Object.assign(new Map(), { find(predicate) { return [...this.values()].find(predicate); } }),
    records: [], getFlag() { return this.records; },
    async setFlag(namespace, key, records) { this.records = records; },
    async createEmbeddedDocuments(type, records) {
      return records.map(data => {
        const item = { ...data, id: data._id, toObject: () => data };
        this.items.set(item.id, item);
        return item;
      });
    },
    async deleteEmbeddedDocuments(type, ids) { ids.forEach(itemId => this.items.delete(itemId)); }
  });
  const first = makeActor("Actor.first");
  const second = makeActor("Actor.second");
  await enrollInTalentTree(first, definition.uuid);
  await enrollInTalentTree(second, definition.uuid);
  await adjustTalentBudget(first, definition.uuid, 10);
  await adjustTalentBudget(first, definition.uuid, -1);
  const selection = ["voice", "presence", "effort"];
  const plan = evaluateTalentDraft(tree, first.records[0], selection);
  const signature = talentPurchaseSignature(tree.mode, plan.pending);
  const { talentReview, talentOriginLabels } = await import("../module/services/talent-tree-service.mjs");
  const review = talentReview(definition, first.records[0]);
  await adjustTalentBudget(first, definition.uuid, 1);
  assert.equal(await purchaseTalents(first, definition.uuid, selection, signature, review), "DraftChanged");
  assert.equal(first.items.size, 0);
  await adjustTalentBudget(first, definition.uuid, -1);
  assert.equal(await purchaseTalents(first, definition.uuid, selection, signature, talentReview(definition, first.records[0])), undefined);
  game.i18n = { format: (key, { name }) => [key, name] };
  first.documentName = "Actor";
  const origins = talentOriginLabels(first);
  for (const id of first.items.keys()) assert.deepEqual(origins[id], ["GUM.Talents.Origin", "Leadership"]);
  assert.equal(first.items.size, 3);
  assert.equal(second.records[0].grants.points, 0);
  assert.equal(await adjustTalentBudget(first, definition.uuid, -1), "InsufficientBudgetToRemove");
  assert.equal(first.records[0].grants.points, 9);
  assert.equal(await purchaseTalents(first, definition.uuid, selection, signature), "DraftChanged");
  assert.equal(await revokeTalent(first, definition.uuid, "effort"), undefined);
  assert.equal(first.items.size, 2);
  assert.equal(evaluateTalentDraft(tree, first.records[0], []).balance, 4);
  const remaining = evaluateTalentDraft(tree, first.records[0], ["effort"]);
  const updatedSignature = talentPurchaseSignature(tree.mode, remaining.pending);
  const saveFailure = t.mock.method(first, "setFlag", async () => { throw new Error("save failed"); });
  await assert.rejects(purchaseTalents(first, definition.uuid, ["effort"], updatedSignature), /save failed/);
  assert.equal(first.items.size, 2);
  saveFailure.mock.restore();
  assert.equal(await purchaseTalents(first, definition.uuid, ["effort"], updatedSignature), undefined);
  assert.equal(first.items.size, 3);
  const existing = { id: "existing", name: "Existing trait", type: "advantage", system: { points: 2 },
    toObject() { return { type: this.type, name: this.name, system: this.system }; } };
  second.items.set(existing.id, existing);
  existing.system.points = -2;
  assert.equal(await linkTalentItem(second, definition.uuid, "voice", "existing"), "NegativeCost");
  existing.system.points = 2;
  assert.equal(await linkTalentItem(second, definition.uuid, "voice", "existing"), undefined);
  assert.equal(second.items.size, 1);
  assert.equal(await revokeTalent(second, definition.uuid, "voice"), undefined);
  assert.equal(second.items.has("existing"), true);

  const ranked = talent("ranked", 0);
  ranked.level = 2;
  Object.assign(ranked.reward.system, { level: 1, can_level: true, points_per_level: 3 });
  definition.system = { ...tree, nodes: [ranked] };
  await adjustTalentBudget(second, definition.uuid, 8);
  const priceCheck = evaluateTalentDraft(definition.system, second.records[0], ["ranked"]);
  assert.equal(priceCheck.status.get("ranked").cost, 6);
  assert.equal(await purchaseTalents(second, definition.uuid, ["ranked"], talentPurchaseSignature("points", priceCheck.pending)), undefined);
  assert.equal(second.items.find(item => item.name === "ranked").system.level, 2);
  assert.equal(second.records[0].acquisitions[0].points, 6);
  assert.equal(second.records[0].acquisitions[0].level, 2);
  assert.equal(await adjustTalentBudget(second, definition.uuid, -2), undefined);
  assert.equal(await adjustTalentBudget(second, definition.uuid, -1), "InsufficientBudgetToRemove");
  assert.equal(evaluateTalentDraft(definition.system, second.records[0], []).balance, 0);

  const skill = { ...talent("riding", 1), level: 2, reward: {
    name: "Riding", type: "skill", system: { points: 1, skill_level: -1, difficulty: "M", auto_points: true }
  } };
  const sync = async () => {
    const record = second.records[0];
    const state = await talentVersionState(second, record);
    return syncTalentDefinition(second, record.uuid, versionReview(state.tree, record), state.target);
  };
  definition.system = { ...tree, nodes: [ranked, skill] };
  assert.equal(await sync(), undefined);
  await adjustTalentBudget(second, definition.uuid, 8);
  const skillDraft = evaluateTalentDraft(definition.system, second.records[0], [skill.id]);
  assert.equal(await purchaseTalents(second, definition.uuid, [skill.id], talentPurchaseSignature("points", skillDraft.pending)), undefined);
  const learned = second.items.find(item => item.name === "Riding");
  assert.equal(learned.type, "skill");
  assert.equal(learned.system.skill_level, 2);
  assert.equal(learned.system.points, 8);
  assert.equal(evaluateTalentDraft(definition.system, second.records[0], []).balance, 0);

  const primary = { ...talent("primary", 2), exclusiveGroup: "Approach" };
  const alternate = { ...talent("alternate", 2), exclusiveGroup: " approach " };
  definition.system = { ...tree, nodes: [primary, alternate] };
  assert.equal(await sync(), "VersionNodeConflict");
  definition.system.nodes.unshift(ranked, skill);
  assert.equal(await sync(), undefined);
  assert.equal(await adjustTalentBudget(second, definition.uuid, 2), undefined);
  assert.equal(await linkTalentItem(second, definition.uuid, primary.id, existing.id), undefined);
  assert.equal(second.records[0].acquisitions.find(entry => entry.nodeId === primary.id).exclusiveGroup, "Approach");
  definition.system.nodes = [alternate];
  const blocked = evaluateTalentDraft(definition.system, second.records[0], [alternate.id]);
  assert.equal(blocked.status.get(alternate.id).reason, "ExclusiveTalent");
  assert.equal(await purchaseTalents(second, definition.uuid, [alternate.id], talentPurchaseSignature("points", blocked.pending)), "DraftChanged");
  assert.equal(await revokeTalent(second, definition.uuid, primary.id), undefined);
  const available = evaluateTalentDraft(definition.system, second.records[0], [alternate.id]);
  assert.equal(await purchaseTalents(second, definition.uuid, [alternate.id], talentPurchaseSignature("points", available.pending)), undefined);
  assert.equal(second.records[0].acquisitions.find(entry => entry.nodeId === alternate.id).exclusiveGroup, "approach");
  definition.system.nodes = [primary, alternate];
  assert.equal(await linkTalentItem(second, definition.uuid, primary.id, existing.id), "ExclusiveTalentLink");
});

test("equipment graph distinguishes replacements, adjacent and distant requirements and exclusive groups", () => {
  const rows = [
    [{ id: "a", exclusiveGroup: " Fire " }, { id: "b", requires: ["a"] }],
    [{ id: "c", replaces: "b" }],
    [{ id: "d", requires: ["a"], exclusiveGroup: "fire" }]
  ].map(nodes => {
    const { connections } = layoutTalentTier(nodes);
    return { nodes: nodes.map(n => ({
      id: n.id, group: n.exclusiveGroup, replacement: n.replaces,
      requirements: n.requires ?? [], connections: JSON.stringify(connections.get(n.id))
    })) };
  });
  const byId = new Map(rows.flatMap(row => row.nodes.map(n => [n.id, n])));
  decorateTalentTree(rows, byId, new Map([["c", { replaces: "b" }]]));
  assert.equal(byId.get("a").badge, "I");
  assert.deepEqual(byId.get("d").peers, ["a"]);
  assert.equal(byId.get("d").distant, true);
  assert.equal(byId.get("b").retired, true);
  assert.equal(JSON.parse(byId.get("b").connections)[0].adjacent, true);
  assert.equal(JSON.parse(byId.get("c").connections)[0].replace, true);
  assert.equal(rows[0].laneSpace, 0);
});

test("equipment ranks evolve within a group and only the replaced requirement retires", () => {
  const nodes = [
    { id: "first", state: "acquired", group: "Edge", requirements: [] },
    { id: "other", state: "selected", requirements: [] },
    { id: "rank", group: "Edge", replacement: "first", requirements: ["first", "other"] },
    { id: "alternative", group: "Edge", requirements: [] }
  ];
  const byId = new Map(nodes.map(node => [node.id, node]));
  const { connections } = layoutTalentTier(nodes.map(node => ({ ...node, requires: node.requirements })));
  for (const node of nodes) node.connections = JSON.stringify(connections.get(node.id));
  const tiers = [{ nodes }];
  decorateTalentTree(tiers, byId, new Map());
  assert.deepEqual(nodes[0].evolutions, ["rank"]);
  assert.deepEqual(nodes[2].peers, ["alternative"]);
  assert.deepEqual(JSON.parse(nodes[2].connections).map(edge => [edge.met, edge.replace]), [[true,true],[true,false]]);
  decorateTalentTree(tiers, byId, new Map([["rank", { replaces: "first" }]]));
  assert.equal(nodes[0].replacedBy, "rank");
  assert.deepEqual(nodes[0].evolutions, []);
  assert.equal(nodes[1].retired, false);
});

test("equipment overview avoids crossed prerequisites and preserves replacement priority", () => {
  const cards = new Map(["a","b","c","d"].map((id,i) => [id, { tier: Math.floor(i/2), left: (i%2)*130, width: 50 }]));
  const edges = [{ source:"a", target:"c", replace:true }, { source:"b", target:"c" },
    { source:"b", target:"d" }, { source:"a", target:"d" }];
  const overview = planTalentRoutes(cards, edges);
  assert.deepEqual(overview.routes.flatMap(r => r.edges), [edges[0],edges[2]]);
  assert.deepEqual(overview.badges, new Set(["c","d"]));
  const focused = planTalentRoutes(cards, edges, "c");
  assert.equal(focused.badges.size, 0);
  assert.deepEqual(focused.routes.map(r => r.kind), ["single","single"]);
  assert.deepEqual(focused.routes.flatMap(r => r.edges), edges.slice(0,2));
  assert.equal(planTalentRoutes(cards, edges, "d").routes[0].kind, "merge");
});

test("equipment inspection merges inputs, splits outputs and marks remote endpoints", () => {
  const cards = new Map(["a","b","c","d","e","f","g"].map((id,i) =>
    [id,{ tier:[0,0,0,1,2,2,3][i], left:i*100, width:50 }]));
  const edges = ["a","b","c"].map(source => ({source, target:"d"}))
    .concat(["e","f","g"].map(target => ({source:"d", target})), [{source:"a",target:"c",adjacent:false}]);
  const plan = planTalentRoutes(cards,edges,"d");
  assert.deepEqual(plan.routes.map(r => [r.kind,r.edges.length]), [["merge",3],["split",2]]);
  assert.deepEqual(plan.badges,new Set(["d","g"]));
  assert.deepEqual(planTalentRoutes(cards,edges).badges, new Set(["g","c","f"]));
  assert.ok(planTalentRoutes(cards,edges,"c").routes.some(r => r.kind === "horizontal"));
});

test("actor payments survive mode changes and old links stay free", () => {
  const history = { grants: { points: 12, quantity: 0 }, acquisitions: [
    { nodeId: "voice", itemId: "old", points: 2 },
    { nodeId: "presence", points: 3, payment: { budget: "points", amount: 3 } },
    { nodeId: "order", waived: true, points: 0 }
  ] };
  const plan = evaluateTalentDraft({ ...tree, mode: "quantity" }, history, []);
  assert.equal(plan.balance, 0);
  assert.equal(plan.status.get("voice").budget, "points");
  assert.equal(plan.status.get("presence").cost, 3);
  assert.equal(evaluateTalentDraft(tree, history, []).balance, 7);
  assert.equal(history.acquisitions[0].payment, undefined);
});

test("managed items require revocation and a refused deletion or flag write cannot refund them", async t => {
  const definition = { uuid: "Item.t", type: "talent_tree", system: tree };
  globalThis.game = { user: { isGM: true } };
  globalThis.fromUuid = async () => definition;
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => "paid" } };
  t.after(() => { for (const key of ["foundry","game","fromUuid"]) delete globalThis[key]; });
  let records = [{ uuid: definition.uuid, grants: { points: 10, quantity: 0 }, acquisitions: [] }];
  let vetoDelete = false, vetoWrite = false;
  const actor = {
    uuid: "Actor.test", documentName: "Actor", isOwner: true, items: Object.assign(new Map(), { find: () => null }),
    getFlag: () => records,
    async setFlag(ns,key,next) { if (!vetoWrite) records = structuredClone(next); },
    async createEmbeddedDocuments(type, docs) {
      return docs.map(data => {
        const item = { ...data, id: data._id, parent: actor, toObject: () => data };
        actor.items.set(item.id,item);
        return item;
      });
    },
    async deleteEmbeddedDocuments(type, ids, options) {
      assert.equal(options.gumTalentRevocation, true);
      if (!vetoDelete) ids.forEach(id => actor.items.delete(id));
    }
  };
  const buy = id => purchaseTalents(actor, definition.uuid, [id],
    talentPurchaseSignature(tree.mode, evaluateTalentDraft(tree, records[0], [id]).pending));
  const undo = () => revokeTalent(actor, definition.uuid, "voice");
  assert.equal(await buy("voice"), undefined);
  assert.deepEqual(records[0].acquisitions[0].payment, { budget: "points", amount: 2 });
  const item = actor.items.get("paid");
  assert.equal(isManagedTalentItem(item), true);
  assert.equal(isManagedTalentItem({ id: "unrelated", parent: actor }), false);
  vetoDelete = true;
  assert.equal(await undo(), "TalentRemovalFailed");
  assert.equal(evaluateTalentDraft(tree, records[0], []).spent, 2);
  vetoDelete = false;
  vetoWrite = true;
  assert.equal(await undo(), "TalentRemovalFailed");
  assert.equal(actor.items.has("paid"), true);
  assert.equal(records[0].acquisitions.length, 1);
  vetoWrite = false;
  actor.items.clear();
  assert.equal(await buy("presence"), "MissingTalentItem");
  assert.equal(await undo(), undefined);
  assert.equal(isManagedTalentItem(item), false);
});

test("actor snapshots survive lost sources, reject incompatible changes and recover legacy purchases", async t => {
  const source = { uuid: "Item.origin", type: "talent_tree", name: "Leadership", system: structuredClone(tree) };
  let live = source;
  globalThis.fromUuid = async () => live;
  globalThis.foundry = { utils: { deepClone: structuredClone, randomID: () => "voice-id" } };
  globalThis.game = { user: { isGM: true } };
  globalThis.CONST = { DOCUMENT_OWNERSHIP_LEVELS: { OBSERVER: 2 } };
  t.after(() => { for (const key of ["foundry", "fromUuid", "game", "CONST"]) delete globalThis[key]; });
  let records = [];
  const actor = {
    uuid: "Actor.saved", isOwner: true, getFlag: () => records,
    setFlag: async (_, key, value) => { records = structuredClone(value); },
    items: Object.assign(new Map(), { find: () => null }),
    async createEmbeddedDocuments(_, docs) {
      return docs.map(doc => {
        const item = { ...doc, id: doc._id, toObject: () => doc };
        this.items.set(item.id, item);
        return item;
      });
    },
    async deleteEmbeddedDocuments(_, ids) { for (const id of ids) this.items.delete(id); }
  };
  const uuid = source.uuid;
  const state = () => talentVersionState(actor, records[0]);
  const sync = s => syncTalentDefinition(actor, uuid, versionReview(s.tree, records[0]), s.target);
  await enrollInTalentTree(actor, uuid);
  await adjustTalentBudget(actor, uuid, 20);
  const draft = evaluateTalentDraft(source.system, records[0], ["voice"]);
  assert.equal(await purchaseTalents(actor, uuid, ["voice"], talentPurchaseSignature("points", draft.pending)), undefined);
  const original = structuredClone(records);
  source.system.mode = "quantity";
  assert.equal((await state()).tree.system.mode, "points");
  assert.equal(await sync(await state()), "VersionBudgetConflict");
  source.system.mode = "points";
  source.name = "Leadership II";
  const stale = await state();
  source.name = "Leadership III";
  assert.equal(await sync(stale), "DraftChanged");
  assert.deepEqual(records, original);
  game.user.isGM = false;
  source.testUserPermission = () => true;
  assert.equal(await sync(await state()), "NoPermission");
  game.user.isGM = true;
  assert.equal(await sync(await state()), undefined);
  assert.equal(records[0].definitionVersion, 2);
  assert.deepEqual(records[0].acquisitions, original[0].acquisitions);
  live = null;
  assert.equal((await state()).tree.name, "Leadership III");
  const saved = structuredClone(records);
  const item = actor.items.get("voice-id");
  assert.equal(await revokeTalent(actor, uuid, "voice"), undefined);
  assert.equal(actor.items.size, 0);
  records = saved;
  delete records[0].definition;
  delete records[0].definitionVersion;
  actor.items.set(item.id, item);
  assert.equal((await state()).tree.recovery, true);
  assert.equal(await adjustTalentBudget(actor, uuid, 1), "TreeUnavailable");
  assert.equal(await revokeTalent(actor, uuid, "voice"), undefined);
  assert.equal(records[0].definition, undefined);
  assert.equal(actor.items.size, 0);
});
