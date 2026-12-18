import { talentExclusiveGroup, talentPrerequisiteIds } from "../utils/talent-tree.mjs";

export function layoutTalentTier(nodes) {
  const positions = new Map(nodes.map((node, index) => [node.id, index]));
  const connections = new Map(nodes.map(node => [node.id,
    talentPrerequisiteIds(node).map(source => ({ source, target: node.id, lane: null }))]));
  const sameTier = [...connections.values()].flat().filter(edge => positions.has(edge.source)).map(edge => {
    const from = positions.get(edge.source);
    const to = positions.get(edge.target);
    return { edge, start: Math.min(from, to), end: Math.max(from, to) };
  });
  sameTier.sort((a, b) => (a.end - a.start) - (b.end - b.start));
  const lanes = [];
  for (const route of sameTier) {
    let lane = lanes.findIndex(routes => routes.every(other => route.end < other.start || route.start > other.end));
    if (lane === -1) lane = lanes.push([]) - 1;
    lanes[lane].push(route);
    route.edge.lane = lane;
  }
  return { connections, laneCount: lanes.length };
}

export function drawTalentConnections(canvas, nodes, activeId) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const scale = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width * scale);
  const pixelHeight = Math.round(height * scale);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const origin = canvas.getBoundingClientRect();
  const scaleX = width / origin.width;
  const scaleY = height / origin.height;
  const cards = new Map(nodes.map(node => {
    const rect = node.card.getBoundingClientRect();
    return [node.id, { left: (rect.left - origin.left) * scaleX, top: (rect.top - origin.top) * scaleY,
      bottom: (rect.bottom - origin.top) * scaleY, width: rect.width * scaleX, tier: node.tier }];
  }));
  const colors = getComputedStyle(canvas);
  drawTalentRoutes(ctx, cards, nodes, activeId, colors);
}

function roman(n) {
  let label = "";
  for (const [value, symbol] of [[100,"C"],[90,"XC"],[50,"L"],[40,"XL"],[10,"X"],[9,"IX"],[5,"V"],[4,"IV"],[1,"I"]]) {
    while (n >= value) { label += symbol; n -= value; }
  }
  return label;
}

export function decorateTalentTree(tiers, byId, pending) {
  const groups = new Map();
  const retired = new Map([...pending].map(([id, entry]) => [entry.replaces, id]).filter(([source]) => source));
  tiers.forEach((tier, row) => {
    tier.numeral = roman(row + 1);
    const positions = new Map(tier.nodes.map((node, i) => [node.id, i]));
    tier.laneSpace = 0;
    for (const node of tier.nodes) {
      node.numeral = tier.numeral;
      node.row = row;
      node.replacedBy ??= retired.get(node.id);
      node.retired = Boolean(node.replacedBy);
      node.satisfied = node.state === "acquired" || node.state === "selected";
      node.evolutions = [];
      const key = talentExclusiveGroup({ exclusiveGroup: node.group });
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, { label: roman(groups.size + 1), tone: groups.size % 4, ids: [] });
      const group = groups.get(key);
      group.ids.push(node.id);
      node.badge = group.label;
      node.tone = group.tone;
      node.groupIds = group.ids;
    }
    for (const node of tier.nodes) {
      const edges = JSON.parse(node.connections);
      for (const edge of edges) {
        edge.met = ["selected", "acquired"].includes(byId.get(edge.source)?.state);
        edge.replace = node.replacement === edge.source;
        edge.adjacent = Math.abs(positions.get(edge.source) - positions.get(node.id)) === 1;
        if (edge.lane !== null && !edge.adjacent) tier.laneSpace = Math.max(tier.laneSpace, 12 + edge.lane * 9);
      }
      node.connections = JSON.stringify(edges);
    }
  });
  // Ranks on the same replacement path are compatible even in one exclusive group.
  const ancestors = new Map();
  for (const node of byId.values()) {
    const chain = new Set();
    for (let id = node.replacement; id && !chain.has(id); id = byId.get(id)?.replacement) chain.add(id);
    ancestors.set(node.id, chain);
    const source = byId.get(node.replacement);
    if (source && !source.retired) source.evolutions.push(node.id);
  }
  for (const node of byId.values()) {
    node.peers = node.groupIds?.filter(id => id !== node.id && !ancestors.get(node.id).has(id) && !ancestors.get(id).has(node.id));
    node.distant = node.requirements.some(id => Math.abs(byId.get(id)?.row - node.row) > 1);
  }
}

// Keep each gap independent. Bundles share a junction only if every edge
// has the same destination (or the inspected card as a common source).
export function planTalentRoutes(cards, edges, activeId = null) {
  const inspecting = activeId != null;
  const routes = [], badges = new Set(), local = [], groups = new Map();
  const x = id => cards.get(id).left + cards.get(id).width / 2;
  for (const edge of edges) {
    const { source, target } = edge;
    if (!cards.has(source) || !cards.has(target)) continue;
    if (inspecting && source !== activeId && target !== activeId) continue;
    const distance = Math.abs(cards.get(target).tier - cards.get(source).tier);
    if (distance > 1) {
      badges.add(target);
      if (inspecting) badges.add(source);
    } else if (!distance) {
      if (edge.adjacent || inspecting) routes.push({ kind: "horizontal", edges: [edge] });
      else badges.add(target);
    } else {
      local.push(edge);
      if (edge.replace) continue;
      const key = source === activeId ? null : target;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(edge);
    }
  }
  const used = new Set(), spans = [];
  function route(batch, kind) {
    const row = cards.get(batch[0].target).tier;
    const xs = batch.flatMap(e => [x(e.source), x(e.target)]);
    const left = Math.min(...xs), right = Math.max(...xs);
    if (!inspecting && spans.some(s => s.row === row && left <= s.right && right >= s.left)) return;
    spans.push({ row, left, right });
    batch.forEach(e => used.add(e));
    routes.push({ kind, edges: batch });
  }
  const length = e => Math.abs(x(e.source) - x(e.target));
  local.sort((a,b) => length(a) - length(b));
  for (const e of local) if (e.replace) route([e], "single");
  for (const batch of [...groups.values()].sort((a,b) => b.length - a.length)) {
    if (batch.length > 1) route(batch, batch[0].source === activeId ? "split" : "merge");
  }
  for (const e of local) {
    if (!used.has(e) && !e.replace) route([e], "single");
    if (!used.has(e)) badges.add(e.target);
  }
  return { routes, badges };
}

function drawTalentRoutes(ctx, cards, nodes, activeId, colors) {
  const { routes, badges } = planTalentRoutes(cards, nodes.flatMap(n => n.connections), activeId);
  for (const node of nodes) {
    const badge = node.element?.querySelector(".upgrade-remote");
    if (badge) badge.hidden = !badges.has(node.id);
  }
  const x = id => cards.get(id).left + cards.get(id).width / 2;
  const ink = name => colors.getPropertyValue("--talent-edge-" + name).trim();
  const green = "#8cd2be", purple = "#c5a2fe";
  const normal = activeId == null ? ink("neutral") : ink("incoming");
  const color = e => e.replace ? purple : e.source === activeId ? ink("outgoing") : e.met ? green : normal;
  function line(c, ...points) {
    ctx.beginPath();
    ctx.strokeStyle = c;
    ctx.lineWidth = c === purple ? 2 : 1.6;
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.stroke();
  }
  function arrow(c, end, y, double = false, dir = 0) {
    for (const offset of double ? [0,6] : [0]) {
      if (dir) {
        const tip = end - dir * offset;
        line(c, [tip - 5 * dir,y - 4], [tip,y], [tip - 5 * dir,y + 4]);
      } else {
        const tip = y - offset;
        line(c, [end - 4,tip - 5], [end,tip], [end + 4,tip - 5]);
      }
    }
  }
  const ports = { source: new Map(), target: new Map() };
  for (const route of routes) {
    if (route.kind === "horizontal") continue;
    for (const edge of route.edges) for (const [side, map] of Object.entries(ports)) {
      map.set(edge[side], (map.get(edge[side]) ?? 0) | (edge.replace ? 2 : 1));
    }
  }
  // Give a replacement and a normal requirement separate ports on the same card.
  const port = (id, side, replace) => {
    const shared = ports[side].get(id) === 3;
    return x(id) + (shared ? replace ? -9 : 9 : 0);
  };
  for (const { kind, edges } of routes) {
    const e = edges[0], source = cards.get(e.source), target = cards.get(e.target);
    const c = color(e);
    if (kind === "horizontal") {
      const a = x(e.source), b = x(e.target), dir = Math.sign(b - a);
      if (e.adjacent) {
        const end = b - dir * (target.width / 2 + 6), y = (target.top + target.bottom) / 2;
        line(c, [a + dir * (source.width / 2 + 6),y], [end,y]);
        arrow(c,end,y,e.replace,dir);
      } else {
        const y = target.top - 6, lane = y - 16 - e.lane * 9;
        const end = b - dir * 13;
        line(c,[a - dir * 13,y],[a - dir * 13,lane],[end,lane],[end,y]);
        arrow(c,end,y,e.replace);
      }
      continue;
    }
    const start = source.bottom + 22, end = target.top - 6;
    const mid = start + 11;
    const a = port(e.source,"source",e.replace), b = port(e.target,"target",e.replace);
    if (kind === "single") {
      const bend = e.replace ? mid - 5 : mid;
      line(c,[a,start],[a,bend],[b,bend],[b,end]);
      arrow(c,b,end,e.replace);
      continue;
    }
    const split = kind === "split", hub = split ? a : b;
    const trunk = split ? ink("outgoing") : edges.every(edge => edge.met) ? green : normal;
    const arms = edges.map(edge => split ? port(edge.target,"target",false) : port(edge.source,"source",false));
    line(trunk,[Math.min(hub,...arms),mid],[Math.max(hub,...arms),mid]);
    line(trunk,[hub,mid],[hub,split ? start : end]);
    if (!split) arrow(trunk,hub,end);
    arms.forEach((arm,i) => {
      line(color(edges[i]), [arm,mid], [arm,split ? end : start]);
      if (split) arrow(trunk,arm,end);
    });
    ctx.beginPath();
    ctx.fillStyle = trunk;
    ctx.arc(hub,mid,2.6,0,2*Math.PI);
    ctx.fill();
  }
}
