const PROFILE_SLOTS = Object.freeze({
  humanoid: [
    { id: "head", x: 50, y: 8, keys: ["head", "eyes", "face", "neck"] },
    { id: "right-arm", x: 17, y: 36, keys: ["arm_r", "hand_r"] },
    { id: "torso", x: 50, y: 43, keys: ["torso"], core: true },
    { id: "left-arm", x: 83, y: 36, keys: ["arm_l", "hand_l"] },
    { id: "right-leg", x: 25, y: 72, keys: ["leg_r", "foot_r"] },
    { id: "left-leg", x: 75, y: 72, keys: ["leg_l", "foot_l"] },
    { id: "vitals", x: 50, y: 91, keys: ["vitals", "groin"] }
  ],
  quadruped: [
    { id: "head", x: 12, y: 30, keys: ["head", "eyes", "face", "neck"] },
    { id: "torso", x: 50, y: 42, keys: ["torso", "vitals", "groin"], core: true },
    { id: "front-right", x: 29, y: 76, keys: ["leg_r_1", "foot_r_1"] },
    { id: "front-left", x: 43, y: 76, keys: ["leg_l_1", "foot_l_1"] },
    { id: "hind-right", x: 61, y: 76, keys: ["leg_r_2", "foot_r_2"] },
    { id: "hind-left", x: 75, y: 76, keys: ["leg_l_2", "foot_l_2"] },
    { id: "tail", x: 90, y: 37, prefixes: ["tail_"] }
  ],
  hexapod: [
    { id: "head", x: 50, y: 8, keys: ["head", "eyes", "face", "neck"] },
    { id: "torso", x: 50, y: 45, keys: ["torso", "vitals", "groin"], core: true },
    { id: "right-1", x: 16, y: 27, keys: ["leg_r_1", "foot_r_1"] },
    { id: "left-1", x: 84, y: 27, keys: ["leg_l_1", "foot_l_1"] },
    { id: "right-2", x: 13, y: 55, keys: ["leg_r_2", "foot_r_2"] },
    { id: "left-2", x: 87, y: 55, keys: ["leg_l_2", "foot_l_2"] },
    { id: "right-3", x: 25, y: 84, keys: ["leg_r_3", "foot_r_3"] },
    { id: "left-3", x: 75, y: 84, keys: ["leg_l_3", "foot_l_3"] }
  ],
  centauroid: [
    { id: "head", x: 50, y: 5, keys: ["head", "eyes", "face", "neck"] },
    { id: "right-arm", x: 20, y: 28, keys: ["arm_r", "hand_r"] },
    { id: "upper-torso", x: 50, y: 30, keys: ["torso_1"], core: true },
    { id: "left-arm", x: 80, y: 28, keys: ["arm_l", "hand_l"] },
    { id: "lower-torso", x: 50, y: 58, keys: ["torso_2", "vitals", "groin"], core: true },
    { id: "front-right", x: 28, y: 84, keys: ["leg_r_1", "foot_r_1"] },
    { id: "front-left", x: 43, y: 84, keys: ["leg_l_1", "foot_l_1"] },
    { id: "hind-right", x: 59, y: 84, keys: ["leg_r_2", "foot_r_2"] },
    { id: "hind-left", x: 74, y: 84, keys: ["leg_l_2", "foot_l_2"] },
    { id: "tail", x: 90, y: 60, prefixes: ["tail_"] }
  ],
  avian: [
    { id: "head", x: 50, y: 8, keys: ["head", "eyes", "face", "neck"] },
    { id: "right-wing", x: 16, y: 38, prefixes: ["wing_r"] },
    { id: "torso", x: 50, y: 43, keys: ["torso", "vitals", "groin"], core: true },
    { id: "left-wing", x: 84, y: 38, prefixes: ["wing_l"] },
    { id: "right-leg", x: 34, y: 79, keys: ["leg_r", "foot_r"] },
    { id: "left-leg", x: 66, y: 79, keys: ["leg_l", "foot_l"] },
    { id: "tail", x: 50, y: 94, prefixes: ["tail_"] }
  ],
  vermiform: [
    { id: "head", x: 18, y: 48, keys: ["head", "eyes", "face", "neck"] },
    { id: "torso", x: 57, y: 48, keys: ["torso", "vitals"], core: true }
  ],
  octopod: [
    { id: "head", x: 50, y: 34, keys: ["head", "eyes", "face", "neck", "torso", "vitals"], core: true },
    { id: "tentacle-r-1", x: 17, y: 18, keys: ["tentacle_r_1"] },
    { id: "tentacle-l-1", x: 83, y: 18, keys: ["tentacle_l_1"] },
    { id: "tentacle-r-2", x: 8, y: 46, keys: ["tentacle_r_2"] },
    { id: "tentacle-l-2", x: 92, y: 46, keys: ["tentacle_l_2"] },
    { id: "tentacle-r-3", x: 18, y: 76, keys: ["tentacle_r_3"] },
    { id: "tentacle-l-3", x: 82, y: 76, keys: ["tentacle_l_3"] },
    { id: "tentacle-r-4", x: 38, y: 94, keys: ["tentacle_r_4"] },
    { id: "tentacle-l-4", x: 62, y: 94, keys: ["tentacle_l_4"] }
  ],
  cancroid: [
    { id: "head", x: 50, y: 8, keys: ["head", "eyes", "face"] },
    { id: "right-pincer", x: 13, y: 30, keys: ["arm_r", "pincer_r_1"] },
    { id: "torso", x: 50, y: 43, keys: ["torso", "vitals"], core: true },
    { id: "left-pincer", x: 87, y: 30, keys: ["arm_l", "pincer_l_1"] },
    { id: "right-leg-1", x: 22, y: 72, keys: ["leg_r_1"] },
    { id: "left-leg-1", x: 78, y: 72, keys: ["leg_l_1"] },
    { id: "right-leg-2", x: 36, y: 91, keys: ["leg_r_2"] },
    { id: "left-leg-2", x: 64, y: 91, keys: ["leg_l_2"] }
  ],
  ichthyoid: [
    { id: "head", x: 15, y: 46, keys: ["head", "eyes", "face"] },
    { id: "torso", x: 50, y: 46, keys: ["torso", "vitals"], core: true },
    { id: "right-fin", x: 48, y: 82, keys: ["fin_r_1"] },
    { id: "left-fin", x: 62, y: 18, keys: ["fin_l_1"] },
    { id: "tail", x: 88, y: 46, prefixes: ["tail_"] }
  ],
  arachnid: [
    { id: "head", x: 50, y: 17, keys: ["head", "eyes", "face", "neck"] },
    { id: "torso", x: 50, y: 51, keys: ["torso", "vitals", "groin"], core: true },
    { id: "right-1", x: 15, y: 18, keys: ["paw_r_1"] },
    { id: "left-1", x: 85, y: 18, keys: ["paw_l_1"] },
    { id: "right-2", x: 7, y: 43, keys: ["paw_r_2"] },
    { id: "left-2", x: 93, y: 43, keys: ["paw_l_2"] },
    { id: "right-3", x: 12, y: 70, keys: ["paw_r_3"] },
    { id: "left-3", x: 88, y: 70, keys: ["paw_l_3"] },
    { id: "right-4", x: 28, y: 92, keys: ["paw_r_4"] },
    { id: "left-4", x: 72, y: 92, keys: ["paw_l_4"] }
  ],
  amorphous: [
    { id: "body", x: 50, y: 50, keys: ["body"], core: true }
  ]
});

function number(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

function matchesSlot(key, location, slot) {
  if (slot.keys?.includes(key)) return true;
  if (slot.prefixes?.some(prefix => key.startsWith(prefix))) return true;
  if (slot.groups?.includes(location?.groupKey)) return true;
  return false;
}

function formatResistance(dr = {}) {
  const normalized = dr && typeof dr === "object" ? dr : { base: number(dr) };
  const base = number(normalized.base);
  const details = [String(base)];
  for (const [type, modifier] of Object.entries(normalized)) {
    if (type === "base") continue;
    const final = Math.max(0, base + number(modifier));
    if (final !== base) details.push(`${type} ${final}`);
  }
  return details.join(" · ");
}

function buildNode(slot, keys, definitions, drLocations) {
  const rows = keys.map(key => ({
    key,
    label: definitions[key]?.label || definitions[key]?.name || key,
    dr: drLocations?.[key] ?? { base: 0 }
  }));
  const bases = rows.map(row => number(row.dr?.base ?? row.dr));
  const uniqueBases = [...new Set(bases)].sort((a, b) => a - b);
  const value = uniqueBases.length <= 1 ? String(uniqueBases[0] ?? 0) : `${uniqueBases[0]}–${uniqueBases.at(-1)}`;
  const specialized = rows.some(row => row.dr && typeof row.dr === "object"
    && Object.entries(row.dr).some(([key, modifier]) => key !== "base" && number(modifier) !== 0));
  return {
    id: slot.id,
    x: slot.x,
    y: slot.y,
    style: `--compact-rd-x:${slot.x}%;--compact-rd-y:${slot.y}%;`,
    core: slot.core === true,
    variable: uniqueBases.length > 1,
    specialized,
    value,
    keys,
    label: rows.map(row => row.label).join(" / "),
    tooltip: rows.map(row => `${row.label}: RD ${formatResistance(row.dr)}`).join("\n")
  };
}

function additionalSlot(index, total) {
  const columns = Math.min(6, Math.max(1, total));
  const row = Math.floor(index / columns);
  const column = index % columns;
  const width = columns === 1 ? 0 : 76 / (columns - 1);
  return {
    id: `additional-${index}`,
    x: columns === 1 ? 50 : 12 + (column * width),
    y: Math.min(96, 88 + (row * 9))
  };
}

export function buildCompactBodyMap({ profileId = "humanoid", order = [], definitions = {}, drLocations = {} } = {}) {
  const slots = PROFILE_SLOTS[profileId] || PROFILE_SLOTS.humanoid;
  const available = new Set(order.filter(key => definitions[key]));
  const nodes = [];

  for (const slot of slots) {
    const keys = order.filter(key => available.has(key) && matchesSlot(key, definitions[key], slot));
    if (!keys.length) continue;
    keys.forEach(key => available.delete(key));
    nodes.push(buildNode(slot, keys, definitions, drLocations));
  }

  const extras = order.filter(key => available.has(key));
  extras.forEach((key, index) => nodes.push(buildNode(additionalSlot(index, extras.length), [key], definitions, drLocations)));

  return {
    profileId,
    nodes,
    dense: nodes.length > 8,
    hasSpecialized: nodes.some(node => node.specialized),
    hasVariable: nodes.some(node => node.variable)
  };
}

export const COMPACT_BODY_PROFILE_IDS = Object.freeze(Object.keys(PROFILE_SLOTS));
