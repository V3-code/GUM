import test from "node:test";
import assert from "node:assert/strict";

import { buildCompactBodyMap, COMPACT_BODY_PROFILE_IDS } from "../module/utils/compact-body-map.mjs";
import { BODY_PROFILES } from "../module/config/body-profiles.js";

test("humanoid compact body map groups mechanical locations into seven visual regions", () => {
  const definitions = {
    head: { label: "Crânio" }, eyes: { label: "Olhos" }, face: { label: "Rosto" }, neck: { label: "Pescoço" },
    torso: { label: "Tronco" }, vitals: { label: "Órgãos vitais" }, groin: { label: "Virilha" },
    arm_l: { label: "Braço E" }, hand_l: { label: "Mão E" }, arm_r: { label: "Braço D" }, hand_r: { label: "Mão D" },
    leg_l: { label: "Perna E" }, foot_l: { label: "Pé E" }, leg_r: { label: "Perna D" }, foot_r: { label: "Pé D" }
  };
  const order = Object.keys(definitions);
  const drLocations = Object.fromEntries(order.map(key => [key, { base: key === "eyes" ? 0 : 3 }]));
  drLocations.torso = { base: 6, cort: 2 };

  const map = buildCompactBodyMap({ profileId: "humanoid", order, definitions, drLocations });

  assert.equal(map.nodes.length, 7);
  assert.equal(map.nodes.find(node => node.id === "head").value, "0–3");
  assert.equal(map.nodes.find(node => node.id === "torso").value, "6");
  assert.equal(map.nodes.find(node => node.id === "torso").specialized, true);
  assert.match(map.nodes.find(node => node.id === "head").tooltip, /Olhos: RD 0/);
});

test("unmatched and manually added locations remain visible as additional nodes", () => {
  const map = buildCompactBodyMap({
    profileId: "humanoid",
    order: ["torso", "custom_horn"],
    definitions: { torso: { label: "Tronco" }, custom_horn: { label: "Chifre" } },
    drLocations: { torso: { base: 4 }, custom_horn: { base: 7 } }
  });

  assert.equal(map.nodes.length, 2);
  assert.equal(map.nodes.at(-1).value, "7");
  assert.match(map.nodes.at(-1).tooltip, /Chifre/);
});

test("every configured body profile produces nodes without dropping its locations", () => {
  assert.deepEqual([...COMPACT_BODY_PROFILE_IDS].sort(), Object.keys(BODY_PROFILES).sort());
  for (const profileId of COMPACT_BODY_PROFILE_IDS) {
    const profile = BODY_PROFILES[profileId];
    const drLocations = Object.fromEntries(profile.order.map((key, index) => [key, { base: index % 4 }]));
    const map = buildCompactBodyMap({ profileId, order: profile.order, definitions: profile.locations, drLocations });
    const retained = map.nodes.flatMap(node => node.keys).sort();
    assert.deepEqual(retained, [...profile.order].sort(), `${profileId} should retain every configured location`);
  }
});
