import { talentPrerequisiteIds } from "../utils/talent-tree.mjs";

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
  const edges = nodes.flatMap(node => node.connections.map((edge, index) => ({
    ...edge, port: (index + 1) / (node.connections.length + 1),
    relation: edge.target === activeId ? "incoming" : edge.source === activeId ? "outgoing" : "neutral"
  })));
  edges.sort((a, b) => (a.relation !== "neutral") - (b.relation !== "neutral"));
  for (const edge of edges) {
    const source = cards.get(edge.source);
    const target = cards.get(edge.target);
    if (!source || !target) continue;
    const x1 = source.left + source.width / 2;
    const x2 = target.left + target.width * (.2 + .6 * edge.port);
    const y2 = target.top - 4;
    const arrowBase = y2 - 6;
    ctx.strokeStyle = ctx.fillStyle = colors.getPropertyValue(`--talent-edge-${edge.relation}`).trim();
    ctx.lineWidth = edge.relation === "neutral" ? 1.5 : 2;
    ctx.beginPath();
    if (edge.lane !== null) {
      const y1 = source.top - 3;
      const laneY = Math.min(y1, arrowBase) - 9 - edge.lane * 9;
      ctx.moveTo(x1, y1);
      ctx.bezierCurveTo(x1, laneY, x1 + (x2 - x1) * .12, laneY, x1 + (x2 - x1) * .25, laneY);
      ctx.lineTo(x1 + (x2 - x1) * .75, laneY);
      ctx.bezierCurveTo(x2 - (x2 - x1) * .12, laneY, x2, laneY, x2, arrowBase);
    } else {
      const y1 = source.bottom + 3;
      ctx.moveTo(x1, y1);
      if (target.tier - source.tier > 1) {
        const gutter = width - 9;
        ctx.lineTo(x1, y1 + 8);
        ctx.lineTo(gutter, y1 + 8);
        ctx.lineTo(gutter, arrowBase - 9);
        ctx.lineTo(x2, arrowBase - 9);
        ctx.lineTo(x2, arrowBase);
      } else {
        const midY = (y1 + arrowBase) / 2;
        ctx.bezierCurveTo(x1, midY, x2, midY, x2, arrowBase);
      }
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - 4, arrowBase - 1);
    ctx.lineTo(x2 + 4, arrowBase - 1);
    ctx.closePath();
    ctx.fill();
  }
}
