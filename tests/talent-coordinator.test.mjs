import test from "node:test";
import assert from "node:assert/strict";
import { createTalentCoordinator } from "../module/services/talent-coordinator.mjs";

function network(withGM = true) {
  const users = [{ id: "a", active: true }, { id: "b", active: true, isGM: withGM }];
  const sockets = [];
  let sequence = 0, time = 0;
  const clients = users.map(user => {
    const socket = {
      connected: true,
      on(channel, handler) { this.receive = handler; },
      emit(channel, msg) {
        for (const peer of sockets) if (peer !== this && peer.connected) {
          peer.receive(structuredClone(msg));
          peer.receive(structuredClone(msg)); // duplicate delivery
        }
      }
    };
    sockets.push(socket);
    const run = createTalentCoordinator({ users, userId: user.id, socket,
      randomID: () => String(++sequence), now: () => time });
    const actor = { documentName: "Actor", uuid: "Actor.X", records: [{}], getFlag() { return this.records; } };
    return { run, actor, socket };
  });
  return { clients, users, expire: () => { time += 31000; } };
}

for (const withGM of [true, false]) {
  test("one writer per actor, including its items, and stale replicas rejected, GM=" + withGM, async () => {
    const { clients: [player, other] } = network(withGM);
    const item = { parent: other.actor, uuid: "Actor.X.Item.Y", getFlag: () => [] };
    const pending = player.run(player.actor, async (check, id) => {
      assert.equal(await other.run(item, assert.fail), "TalentBusy");
      assert.equal(check(), null);
      player.actor.records[0].revision = id;
    });
    assert.equal(await other.run(other.actor, assert.fail), "TalentBusy");
    await pending;
    assert.equal(await other.run(other.actor, assert.fail), "DraftChanged");
    other.actor.records = structuredClone(player.actor.records);
    assert.equal(await other.run(other.actor, () => "saved"), "saved");
  });
}

test("disconnection, change of leader and expiry invalidate outstanding writes", async () => {
  const { clients: [player, gm], expire, users } = network();
  player.socket.connected = false;
  assert.equal(await player.run(player.actor, assert.fail), "TalentOffline");
  player.socket.connected = true;
  await player.run(player.actor, check => {
    users[1].active = false;
    assert.equal(check(), "TalentOffline");
    users[1].active = true;
    expire();
    assert.equal(check(), "TalentOffline");
  });
  await assert.rejects(gm.run(gm.actor, () => { throw Error("failed"); }), /failed/);
  assert.equal(await player.run(player.actor, () => "recovered"), "recovered");
});

test("linked items retain a distinct origin without changing the ledger", async () => {
  const { talentOriginLabels } = await import("../module/services/talent-tree-service.mjs");
  const records = [{ name: "Leadership", acquisitions: [{ itemId: "voice", waived: true }] }];
  const before = structuredClone(records);
  globalThis.game = { i18n: { format: (key, { name }) => [key, name] } };
  try {
    const labels = talentOriginLabels({ documentName: "Actor", getFlag: () => records });
    assert.deepEqual(labels.voice, ["GUM.Talents.LinkedOrigin", "Leadership"]);
    assert.deepEqual(records, before);
  } finally { delete globalThis.game; }
});

test("tree editors serialize saves and reject a replica until its definition revision arrives", async () => {
  const { clients: [a,b], users } = network();
  users[0].isGM = true;
  const tree = () => ({ type: "talent_tree", uuid: "Item.tree", getFlag(ns, key) {
    assert.equal(key, "talentDefinitionRevision");
    return this.revision;
  } });
  const first = tree(), second = tree();
  await a.run(first, async (check, id) => {
    assert.equal(await b.run(second, assert.fail), "TalentBusy");
    assert.equal(check(), null);
    first.revision = id;
  });
  assert.equal(await b.run(second, assert.fail), "DraftChanged");
  second.revision = first.revision;
  assert.equal(await b.run(second, () => "saved"), "saved");
});
