// ELK (Eclipse Layout Kernel) backend for architecture auto-layout.
//
// ELK's layered algorithm gives what the home-grown heuristic cannot:
// global crossing minimization and true orthogonal edge routing, so arrows
// come out short and readable instead of detouring around bands. Boundaries
// map to ELK compound nodes; cross-boundary edges use INCLUDE_CHILDREN.
//
// This module is OPTIONAL: callers try elkLayout() and fall back to the
// heuristic engine when elkjs is not installed.

import { asArray } from '../shared/geometry.mjs';
import { textUnits } from '../shared/utils.mjs';
import { autoLayout, autoSize } from './auto-layout.mjs';

// Print target: A4 landscape is sqrt(2) ~ 1.41 wide; allow a little slack.
// ELK's layer wrapping cuts overly long layouts into rows to meet the ratio.
const DEFAULT_ASPECT = 1.6;
const ROOT_OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
  'elk.layered.spacing.nodeNodeBetweenLayers': '70',
  'elk.spacing.nodeNode': '46',
  'elk.spacing.edgeNode': '24',
  'elk.spacing.edgeEdge': '14',
  'elk.layered.spacing.edgeNodeBetweenLayers': '24',
  'elk.layered.spacing.edgeEdgeBetweenLayers': '14',
  'elk.spacing.edgeLabel': '6',
  'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
  'elk.layered.considerModelOrder.strategy': 'PREFER_EDGES',
  // Post-compaction targeting total edge length (per ELK layered reference).
  'elk.layered.compaction.postCompaction.strategy': 'EDGE_LENGTH',
  'elk.layered.compaction.connectedComponents': 'true',
};
// Room for the boundary label above the members (matches the renderer's
// boundary padding aesthetics).
const COMPOUND_OPTIONS = {
  'elk.padding': '[top=56,left=34,bottom=30,right=34]',
  'elk.spacing.nodeNode': '46',
  'elk.layered.spacing.nodeNodeBetweenLayers': '60',
};
const MARGIN = 48;

function sideOf(point, rect) {
  const dl = Math.abs(point.x - rect.x);
  const dr = Math.abs(point.x - (rect.x + rect.width));
  const dt = Math.abs(point.y - rect.y);
  const db = Math.abs(point.y - (rect.y + rect.height));
  const min = Math.min(dl, dr, dt, db);
  if (min === dl) return 'left';
  if (min === dr) return 'right';
  if (min === dt) return 'top';
  return 'bottom';
}

export async function elkLayout(arch) {
  let ELK;
  try {
    ELK = (await import('elkjs/lib/elk.bundled.js')).default;
  } catch {
    return null; // caller falls back to the heuristic engine
  }
  const elk = new ELK();

  const sizes = new Map(
    asArray(arch.components).map((c) => [c.id, Array.isArray(c.size) ? c.size : autoSize(c, Number(arch.meta?.font) > 0 ? Number(arch.meta.font) : 1)]),
  );

  // Boundary membership -> compound children; first boundary wins.
  const owner = new Map();
  const compounds = asArray(arch.boundaries).map((b, i) => {
    const ids = asArray(b.wraps).filter((id) => sizes.has(id) && !owner.has(id));
    for (const id of ids) owner.set(id, i);
    return { boundary: b, ids };
  });

  const nodeFor = (id) => {
    const [width, height] = sizes.get(id);
    return { id, width, height };
  };

  // INCLUDE_CHILDREN requires `layered` on every level, and layered stacks a
  // group's edge-less members into one tall layer. Shape those groups into a
  // grid instead by chaining members with invisible ordering edges: each chain
  // becomes one horizontal row. `groupAspect` controls how wide those grids
  // come out — the aspect-tuning loop below narrows groups instead of
  // wrapping layers, because layer wrapping makes edges snake around rows.
  const buildGraph = (groupAspect) => {
  const dummyEdges = [];
  const children = compounds
    .filter((g) => g.ids.length)
    .map((g, i) => {
      const node = {
        id: `__group${i}`,
        layoutOptions: COMPOUND_OPTIONS,
        children: g.ids.map(nodeFor),
      };
      // Members with no internal edges get chained; members already connected
      // inside the group keep their real-edge placement.
      const set = new Set(g.ids);
      const connected = new Set();
      for (const c of asArray(arch.connections)) {
        if (set.has(c.from) && set.has(c.to)) { connected.add(c.from); connected.add(c.to); }
      }
      const loose = g.ids.filter((id) => !connected.has(id));
      if (loose.length > 2) {
        const cols = Math.max(1, Math.ceil(Math.sqrt(g.ids.length * groupAspect)));
        for (let k = 0; k < loose.length - 1; k += 1) {
          if ((k + 1) % cols !== 0) {
            dummyEdges.push({ id: `__dummy${i}_${k}`, sources: [loose[k]], targets: [loose[k + 1]] });
          }
        }
      }
      return node;
    });
  for (const c of asArray(arch.components)) {
    if (!owner.has(c.id)) children.push(nodeFor(c.id));
  }
  return { children, dummyEdges };
  };

  // Band partitions for the partitioned-attempt family: longest-path layer
  // per top-level group/singleton, with data-plane-ish groups pushed to the
  // last band and pure-infra (cloud) groups after them — the classic
  // edge -> services -> data-plane poster layout.
  const topIds = [];
  const groupOfComp = new Map();
  compounds.forEach((g, i) => { if (g.ids.length) { topIds.push(`__group${i}`); g.ids.forEach((id) => groupOfComp.set(id, `__group${i}`)); } });
  for (const c of asArray(arch.components)) if (!owner.has(c.id)) topIds.push(c.id);
  const topOf = (id) => groupOfComp.get(id) || id;
  const adj = new Map(topIds.map((t) => [t, new Set()]));
  for (const conn of asArray(arch.connections)) {
    const a = topOf(conn.from);
    const b = topOf(conn.to);
    if (a !== b && adj.has(a) && adj.has(b)) adj.get(a).add(b);
  }
  const layerOf = new Map(topIds.map((t) => [t, 0]));
  const state = new Map(topIds.map((t) => [t, 0]));
  const dropBack = (u) => {
    state.set(u, 1);
    for (const v of [...adj.get(u)]) {
      if (state.get(v) === 1) adj.get(u).delete(v);
      else if (state.get(v) === 0) dropBack(v);
    }
    state.set(u, 2);
  };
  topIds.forEach((t) => { if (state.get(t) === 0) dropBack(t); });
  const indeg = new Map(topIds.map((t) => [t, 0]));
  adj.forEach((set) => set.forEach((v) => indeg.set(v, indeg.get(v) + 1)));
  const queue = topIds.filter((t) => indeg.get(t) === 0);
  while (queue.length) {
    const u = queue.shift();
    for (const v of adj.get(u)) {
      layerOf.set(v, Math.max(layerOf.get(v), layerOf.get(u) + 1));
      indeg.set(v, indeg.get(v) - 1);
      if (indeg.get(v) === 0) queue.push(v);
    }
  }
  const maxLayer = Math.max(...layerOf.values());
  const typeOfTop = (t) => {
    if (t.startsWith('__group')) {
      const g = compounds[Number(t.slice(7))];
      const types = g.ids.map((id) => asArray(arch.components).find((c) => c.id === id).type);
      if (types.filter((x) => x === 'database' || x === 'messagebus').length >= Math.ceil(types.length / 2)) return 'data';
      if (types.every((x) => x === 'cloud')) return 'infra';
    }
    return 'flow';
  };
  // Coarse poster bands: entry sources / edge plane / all service planes
  // (+ sink externals) / data plane / pure infra. Fine-grained longest-path
  // bands stack far too tall.
  const partitionOf = (t) => {
    const kind = typeOfTop(t);
    if (kind === 'data') return 3;
    if (kind === 'infra') return 4;
    if (t.startsWith('__group')) {
      const g = compounds[Number(t.slice(7))];
      const types = g.ids.map((id) => asArray(arch.components).find((c) => c.id === id).type);
      return types.filter((x) => x === 'frontend').length >= Math.ceil(types.length / 2) ? 1 : 2;
    }
    return layerOf.get(t) === 0 ? 0 : 2;
  };

  const edges = asArray(arch.connections).map((conn, i) => {
    const edge = { id: `__e${i}`, sources: [conn.from], targets: [conn.to] };
    if (conn.label) {
      edge.labels = [{
        text: conn.label,
        width: Math.ceil(textUnits(conn.label) * 4.8 + 8),
        height: 12,
      }];
    }
    return edge;
  });

  const aspect = Number(arch.meta?.aspect) > 0 ? Number(arch.meta.aspect) : DEFAULT_ASPECT;
  // Spacing multiplier (DHTMLX-style graphPadding knob): scales every node/
  // edge gap. edgeStyle "direct" switches to diagonal polyline connectors
  // (DHTMLX "direct mode"); default stays orthogonal.
  const spacing = Number(arch.meta?.spacing) > 0 ? Number(arch.meta.spacing) : 1;
  const styleOptions = { ...ROOT_OPTIONS };
  for (const key of Object.keys(styleOptions)) {
    if (/spacing/i.test(key)) styleOptions[key] = String(Math.round(Number(styleOptions[key]) * spacing));
  }
  if (arch.meta?.edgeStyle === 'direct') styleOptions['elk.edgeRouting'] = 'POLYLINE';
  // Aspect tuning: run plain layered layouts (edges stay shortest) with
  // progressively narrower group grids; keep the result whose width:height
  // ratio lands closest to the print target. JSON-clone the graph per attempt
  // because elk.layout mutates its input.
  const attempt = async (groupAspect, extra, partitioned) => {
    const { children, dummyEdges } = buildGraph(groupAspect);
    if (partitioned) {
      for (const child of children) {
        child.layoutOptions = { ...(child.layoutOptions || {}), 'elk.partitioning.partition': String(partitionOf(child.id)) };
      }
    }
    const g = JSON.parse(JSON.stringify({
      id: 'root',
      layoutOptions: { ...styleOptions, ...extra, ...(partitioned ? { 'elk.partitioning.activate': 'true' } : {}) },
      children,
      edges: [...edges, ...dummyEdges],
    }));
    const out = await elk.layout(g);
    let len = 0;
    for (const e of out.edges || []) {
      for (const sec of e.sections || []) {
        const pts = [sec.startPoint, ...(sec.bendPoints || []), sec.endPoint];
        for (let i = 0; i < pts.length - 1; i += 1) {
          len += Math.abs(pts[i + 1].x - pts[i].x) + Math.abs(pts[i + 1].y - pts[i].y);
        }
      }
    }
    return { out, ratio: out.width / out.height, len, area: out.width * out.height };
  };
  // Candidate matrix: plain RIGHT (shortest edges), top-down, and layer
  // wrapping as a scored last resort. Score trades aspect distance against
  // total edge length so neither rule silently wins.
  const attempts = [];
  for (const groupAspect of [2.4, 1.6, 1.1, 0.7]) {
    attempts.push(await attempt(groupAspect, { 'elk.direction': 'RIGHT' }));
    if (attempts[attempts.length - 1].ratio <= aspect) break;
  }
  if (attempts[attempts.length - 1].ratio > aspect * 1.25) {
    for (const groupAspect of [4.5, 3.2, 2.4]) {
      attempts.push(await attempt(groupAspect, { 'elk.direction': 'DOWN' }, true));
    }
    for (const groupAspect of [2.4, 1.4]) {
      attempts.push(await attempt(groupAspect, { 'elk.direction': 'DOWN' }));
      attempts.push(await attempt(groupAspect, {
        'elk.direction': 'RIGHT',
        'elk.layered.wrapping.strategy': 'MULTI_EDGE',
        'elk.layered.wrapping.correctionFactor': '1.0',
        // EDGE_LENGTH post-compaction crashes elkjs when combined with layer
        // wrapping — disable it for wrapped attempts only.
        'elk.layered.compaction.postCompaction.strategy': 'NONE',
      }));
    }
  }
  // The home-grown band engine (edge plane / services / data plane bands,
  // collision-free ladder routing) competes as a candidate too — for plane-
  // heavy diagrams it often beats every ELK attempt on aspect at a modest
  // edge-length cost.
  const heuristic = (() => {
    try {
      const clone = JSON.parse(JSON.stringify({ ...arch }));
      autoLayout(clone);
      let maxX = 0;
      let maxY = 0;
      const rect = new Map();
      for (const c of clone.components) {
        rect.set(c.id, c);
        maxX = Math.max(maxX, c.pos[0] + c.size[0]);
        maxY = Math.max(maxY, c.pos[1] + c.size[1]);
      }
      let len = 0;
      for (const conn of clone.connections) {
        const a = rect.get(conn.from);
        const b = rect.get(conn.to);
        if (!a || !b) continue;
        const pts = conn.points
          || [[a.pos[0] + a.size[0] / 2, a.pos[1] + a.size[1] / 2], ...(conn.via || []), [b.pos[0] + b.size[0] / 2, b.pos[1] + b.size[1] / 2]];
        for (let i = 0; i < pts.length - 1; i += 1) {
          len += Math.abs(pts[i + 1][0] - pts[i][0]) + Math.abs(pts[i + 1][1] - pts[i][1]);
        }
      }
      return { clone, ratio: maxX / maxY, len, area: maxX * maxY, out: null };
    } catch {
      return null;
    }
  })();
  if (heuristic) attempts.push(heuristic);

  const lenMin = Math.min(...attempts.map((a) => a.len));
  const areaMin = Math.min(...attempts.map((a) => a.area));
  // Shortest edges weigh more than the print ratio, and wasted canvas
  // (sparse wrapped layouts) costs too.
  const score = (a) => 0.7 * Math.abs(Math.log(a.ratio / aspect))
    + 1.0 * Math.log(a.len / lenMin)
    + 0.5 * Math.log(a.area / areaMin);
  if (process.env.ARCHIFY_DEBUG) {
    attempts.forEach((a, i) => console.error(`attempt ${i}${a.out ? '' : ' (heuristic)'}: ratio=${a.ratio.toFixed(2)} len=${Math.round(a.len)} area=${Math.round(a.area / 1e6)}M score=${score(a).toFixed(3)}`));
  }
  const best = attempts.reduce((acc, a) => (score(a) < score(acc) ? a : acc));
  if (!best.out) {
    // Heuristic band layout won — copy its geometry onto the live arch.
    const byId = new Map(best.clone.components.map((c) => [c.id, c]));
    for (const c of asArray(arch.components)) {
      const d = byId.get(c.id);
      c.pos = d.pos;
      c.size = d.size;
    }
    asArray(arch.connections).forEach((conn, i) => {
      const d = best.clone.connections[i];
      for (const k of ['via', 'points', 'fromSide', 'toSide', 'labelAt', 'route']) {
        if (d[k] !== undefined) conn[k] = d[k];
      }
    });
    return arch;
  }
  const res = best.out;

  // Flatten node coordinates to absolute (compound children are relative);
  // keep group offsets too — edge sections are relative to their `container`.
  const abs = new Map();
  const walk = (node, ox, oy) => {
    for (const child of node.children || []) {
      const x = ox + child.x;
      const y = oy + child.y;
      abs.set(child.id, { x, y, width: child.width, height: child.height });
      walk(child, x, y);
    }
  };
  abs.set('root', { x: MARGIN, y: MARGIN, width: 0, height: 0 });
  walk(res, MARGIN, MARGIN);

  for (const c of asArray(arch.components)) {
    const r = abs.get(c.id);
    const [w, h] = sizes.get(c.id);
    c.pos = [Math.round(r.x), Math.round(r.y)];
    c.size = [w, h];
  }

  // Edge sections -> via points + entry/exit sides + ELK-placed labels.
  // With INCLUDE_CHILDREN, elkjs reports cross-hierarchy edge coordinates
  // relative to the root, matching our absolute frame after the margin shift.
  asArray(arch.connections).forEach((conn, i) => {
    const edge = (res.edges || []).find((e) => e.id === `__e${i}`);
    const section = edge?.sections?.[0];
    if (!section) return;
    const frame = abs.get(edge.container) || abs.get('root');
    const shift = (p) => [Math.round(p.x + frame.x), Math.round(p.y + frame.y)];
    const start = shift(section.startPoint);
    const end = shift(section.endPoint);
    // Exact ELK endpoints (ports may sit off-center on the node side), so the
    // renderer must draw these verbatim instead of re-anchoring at side centers.
    conn.points = [start, ...(section.bendPoints || []).map(shift), end];
    const fromRect = abs.get(conn.from);
    const toRect = abs.get(conn.to);
    conn.fromSide = sideOf({ x: start[0], y: start[1] }, fromRect);
    conn.toSide = sideOf({ x: end[0], y: end[1] }, toRect);
    const label = edge.labels?.[0];
    if (label && Number.isFinite(label.x)) {
      conn.labelAt = [
        Math.round(label.x + frame.x + (label.width || 0) / 2),
        Math.round(label.y + frame.y + (label.height || 0) / 2 + 2),
      ];
    }
  });

  return arch;
}
