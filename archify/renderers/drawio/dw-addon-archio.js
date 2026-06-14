window.DWAddon = window.DWAddon || {};
// dw-addon-archio.js — .arch import/export add-on for the draw.io freeform editor.
//
// Capability: window.DWAddon.archio = { toArch(model), fromArch(text), available }.
//
// This is a PURE library (no DOM, no runtime model/sel/render, no window.__dw).
// It ports the real archify engines INLINE (copied verbatim from the ESM sources,
// with export/import stripped) so it can run in a plain <script> with no build:
//   - parse / serialize          from renderers/architecture/arch-dsl.mjs
//   - autoLayout (+ all deps)    from renderers/architecture/auto-layout.mjs
//   - orthogonalRoute/routeConnections + helpers (same source)
//   - anchor / rectsOverlap / asArray   from renderers/shared/geometry.mjs
//   - textUnits                  from renderers/shared/utils.mjs
//
// FREEFORM MODEL <-> ARCH IR MAPPING (canonical bidirectional map):
//   Freeform shape: {id,type,x,y,w,h,label,...,archType?,sublabel?,_arch?}
//   Arch IR component: {id,type,label,sublabel?,bullets?,tag?,icon?,hidden?,pos:[x,y],size:[w,h]}
//   Arch IR connection: {from,to,label?,variant?,...}
//
// LOSSY EDGES (documented):
//   - A plain (non-typed) freeform shape has no arch type, so it is exported as
//     its COERCEd arch type (cylinder->database, cloud->cloud, actor->external,
//     hexagon->messagebus, note->external, everything else->backend). Re-import
//     therefore yields a typed 'comp:<type>' shape — the original primitive type
//     is NOT recovered.
//   - 'cards' are NOT produced on export (the freeform model has no card concept).
//   - Round-trip rule: size is ALWAYS written on export and read on import, so a
//     re-import is pixel-exact; IR fields with no freeform home (bullets, tag,
//     icon, hidden, perm) are stashed in shape._arch so they survive a round-trip.
//     (Note: the .arch TEXT format carries pos via `@x,y` but not size — same as
//     the real arch-dsl serialize — so a shape whose w/h differ from DEFSIZE will
//     re-import at DEFSIZE. size lives on the IR object that serialize consumes.)
//
// INTEGRATOR NOTE: add two toolbar buttons:
//   'Import .arch'  -> a file <input accept=".arch,.txt"> whose FileReader text is
//                      passed to DWAddon.archio.fromArch(text); replace the runtime
//                      model with the returned {shapes,edges,seq} and re-render.
//   'Export .arch'  -> DWAddon.archio.toArch(model), wrap in a Blob and download as
//                      'diagram.arch'.

(function () {
  'use strict';

  // ====================================================================
  // Ported shared helpers (geometry.mjs lines 8-50, utils.mjs textUnits)
  // ====================================================================

  function asArray(value) {
    return Array.isArray(value) ? value : [];
  }

  function rectsOverlap(a, b, gap) {
    gap = gap || 0;
    return !(
      a.x + a.width + gap <= b.x ||
      b.x + b.width + gap <= a.x ||
      a.y + a.height + gap <= b.y ||
      b.y + b.height + gap <= a.y
    );
  }

  function anchor(rect, side) {
    switch (side) {
      case 'left': return [rect.x, rect.cy];
      case 'right': return [rect.x + rect.width, rect.cy];
      case 'top': return [rect.cx, rect.y];
      case 'bottom': return [rect.cx, rect.y + rect.height];
      default:
        return [rect.x + rect.width, rect.cy];
    }
  }

  // CJK and other fullwidth glyphs render ~2x ASCII advance width.
  var FULLWIDTH_RE = /[ᄀ-ᅟ⺀-㓏가-힣豈-﷿︰-﹏＀-￦　-〿]/;
  function textUnits(text) {
    var units = 0;
    var s = String(text == null ? '' : text);
    for (var i = 0; i < s.length; i += 1) units += FULLWIDTH_RE.test(s[i]) ? 2 : 1;
    return units;
  }

  // ====================================================================
  // Ported .arch DSL (arch-dsl.mjs): parse + serialize + private helpers
  // ====================================================================

  var TYPES = new Set(['external', 'frontend', 'backend', 'database', 'cloud', 'security', 'messagebus']);
  var ARROWS = [
    ['==>', 'emphasis'],
    ['-.->', 'dashed'],
    ['~~>', 'security'],
    ['-->', 'default'],
  ];

  function stripComment(line) {
    var out = '';
    var inStr = false;
    for (var i = 0; i < line.length; i += 1) {
      var ch = line[i];
      if (ch === '"') inStr = !inStr;
      if (ch === '#' && !inStr) break;
      out += ch;
    }
    return out.trim();
  }

  // Component lines parse right-to-left: position pin, then attribute braces,
  // bullets, sublabel, head.
  function parseComponent(line) {
    var rest = line;
    var c = {};
    var m = rest.match(/\s+@\s*(-?\d+)\s*,\s*(-?\d+)$/);
    if (m) { c.pos = [Number(m[1]), Number(m[2])]; rest = rest.slice(0, m.index); }
    for (;;) {
      m = rest.match(/\s+\{hide\}$/);
      if (m) { c.hidden = true; rest = rest.slice(0, m.index); continue; }
      m = rest.match(/\s+\{(perm|icon):\s*([^}]*)\}$/);
      if (!m) break;
      if (m[1] === 'perm') c.tag = 'perm: ' + m[2].trim();
      else c.icon = m[2].trim();
      rest = rest.slice(0, m.index);
    }
    m = rest.match(/\s+\[([^\]]*)\]$/);
    if (m) { c.bullets = m[1].split('|').map(function (x) { return x.trim(); }).filter(Boolean); rest = rest.slice(0, m.index); }
    m = rest.match(/\s+\("([^"]*)"\)$/) || rest.match(/\s+\(([^()]*)\)$/);
    if (m) { c.sublabel = m[1]; rest = rest.slice(0, m.index); }
    m = rest.match(/^(\w+)\s+([A-Za-z0-9_-]+)\s+"([^"]+)"$/);
    if (!m) return null;
    c.type = m[1];
    c.id = m[2];
    c.label = m[3];
    return c;
  }

  function parse(text, opts) {
    var output = opts && opts.output;
    var arch = {
      schema_version: 1,
      diagram_type: 'architecture',
      meta: { title: 'Architecture', layout: 'auto' },
      components: [],
      boundaries: [],
      connections: [],
      cards: [],
    };
    if (output) arch.meta.output = output;
    var currentGroup = null;
    var errors = [];

    var lines = text.split('\n');
    for (var n = 0; n < lines.length; n += 1) {
      var line = stripComment(lines[n]);
      if (!line) continue;
      var fail = (function (lineRef, nRef) {
        return function (msg) { errors.push('line ' + (nRef + 1) + ': ' + msg + ' — "' + lineRef + '"'); };
      })(line, n);

      // arch "Title" "subtitle"?
      var m = line.match(/^arch\s+"([^"]+)"(?:\s+"([^"]*)")?$/);
      if (m) {
        arch.meta.title = m[1];
        if (m[2]) arch.meta.subtitle = m[2];
        continue;
      }

      // set <knob> <value>
      m = line.match(/^set\s+(aspect|spacing|edgeStyle|theme|font|stroke|animate|icon|border)\s+(\S+)$/);
      if (m) {
        arch.meta[m[1]] = m[1] === 'animate' ? m[2] === 'on'
          : (m[1] === 'edgeStyle' || m[1] === 'theme') ? m[2] : Number(m[2]);
        if (m[1] !== 'edgeStyle' && m[1] !== 'theme' && m[1] !== 'animate' && !(arch.meta[m[1]] > 0)) { fail(m[1] + ' must be a positive number'); }
        continue;
      }

      // group / secgroup
      m = line.match(/^(group|secgroup)\s+"([^"]+)"\s*\{$/);
      if (m) {
        if (currentGroup) { fail('nested groups are not supported'); continue; }
        currentGroup = { kind: m[1] === 'secgroup' ? 'security-group' : 'region', label: m[2], wraps: [] };
        arch.boundaries.push(currentGroup);
        continue;
      }
      if (line === '}') {
        if (!currentGroup) { fail('unmatched "}"'); continue; }
        currentGroup = null;
        continue;
      }

      // card
      m = line.match(/^card\s+(?:(\w+)\s+)?"([^"]+)"\s+\[([^\]]*)\]$/);
      if (m) {
        arch.cards.push({
          title: m[2],
          dot: m[1] || 'emerald',
          items: m[3].split('|').map(function (s) { return s.trim(); }).filter(Boolean),
        });
        continue;
      }

      // connection: a ARROW b (: label)? ([perm: ...])?
      var arrow = null;
      for (var ai = 0; ai < ARROWS.length; ai += 1) {
        if (line.indexOf(' ' + ARROWS[ai][0] + ' ') !== -1) { arrow = ARROWS[ai]; break; }
      }
      if (arrow) {
        var sym = arrow[0];
        var variant = arrow[1];
        m = line.match(new RegExp(
          '^([A-Za-z0-9_-]+)\\s+' + sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+([A-Za-z0-9_-]+)' +
          '(?:\\s*:\\s*([^\\[@]+?))?' +
          '(?:\\s*\\[perm:\\s*([^\\]]*)\\])?' +
          '(?:\\s*(\\{hide\\}))?' +
          '(?:\\s*@\\s*((?:-?\\d+,-?\\d+\\s*)+))?$'
        ));
        if (!m) { fail('bad connection syntax'); continue; }
        var conn = { from: m[1], to: m[2] };
        if (variant !== 'default') conn.variant = variant;
        if (m[3]) conn.label = m[3].trim();
        if (m[4]) conn.perm = m[4].trim();
        if (m[5]) conn.hidden = true;
        if (m[6]) {
          conn.points = m[6].trim().split(/\s+/).map(function (pair) { return pair.split(',').map(Number); });
          if (conn.points.length < 2) { fail('route pin needs at least 2 points'); continue; }
        }
        arch.connections.push(conn);
        continue;
      }

      // component
      var c = parseComponent(line);
      if (c && TYPES.has(c.type)) {
        var ordered = { id: c.id, type: c.type, label: c.label };
        if (c.sublabel !== undefined) ordered.sublabel = c.sublabel;
        if (c.bullets) ordered.bullets = c.bullets;
        if (c.tag) ordered.tag = c.tag;
        if (c.icon) ordered.icon = c.icon;
        if (c.hidden) ordered.hidden = true;
        if (c.pos) ordered.pos = c.pos;
        arch.components.push(ordered);
        if (currentGroup) currentGroup.wraps.push(c.id);
        continue;
      }
      if (c) { fail('unknown component type "' + c.type + '" (use ' + Array.from(TYPES).join('/') + ')'); continue; }
      fail('unrecognized syntax');
    }

    if (currentGroup) errors.push('group "' + currentGroup.label + '" is never closed — add "}"');
    if (errors.length) {
      throw new Error('.arch parse failed:\n- ' + errors.join('\n- '));
    }
    if (arch.components.length && arch.components.every(function (c2) { return Array.isArray(c2.pos); })) {
      arch.meta.layout = 'manual';
    }
    return arch;
  }

  var VARIANT_ARROW = { emphasis: '==>', dashed: '-.->', security: '~~>', default: '-->' };

  // .arch quoted-string slots use [^"]+ in the parser, so a literal " in a label
  // would break re-import. Sanitize to a typographic quote (round-trips safely).
  function q(t) { return String(t == null ? '' : t).replace(/"/g, '”'); }
  function componentLine(c, indent) {
    var s = indent + c.type + ' ' + c.id + ' "' + q(c.label) + '"';
    if (c.sublabel) s += ' ("' + q(c.sublabel) + '")';
    if (Array.isArray(c.bullets) && c.bullets.length) s += ' [' + c.bullets.join(' | ') + ']';
    if (c.tag && c.tag.indexOf('perm: ') === 0) s += ' {perm: ' + c.tag.slice(6) + '}';
    if (c.icon) s += ' {icon: ' + c.icon + '}';
    if (c.hidden) s += ' {hide}';
    if (Array.isArray(c.pos)) s += ' @ ' + Math.round(c.pos[0]) + ',' + Math.round(c.pos[1]);
    return s;
  }

  function serialize(arch) {
    var out = [];
    out.push(arch.meta.subtitle
      ? 'arch "' + q(arch.meta.title) + '" "' + q(arch.meta.subtitle) + '"'
      : 'arch "' + q(arch.meta.title) + '"');
    var knobs = ['aspect', 'spacing', 'edgeStyle', 'theme', 'font', 'stroke', 'icon', 'border'];
    for (var ki = 0; ki < knobs.length; ki += 1) {
      var k = knobs[ki];
      if (arch.meta[k] !== undefined) out.push('set ' + k + ' ' + arch.meta[k]);
    }
    if (arch.meta.animate !== undefined) out.push('set animate ' + (arch.meta.animate ? 'on' : 'off'));
    out.push('');
    var grouped = new Set();
    var boundaries = arch.boundaries || [];
    for (var bi = 0; bi < boundaries.length; bi += 1) {
      var b = boundaries[bi];
      out.push((b.kind === 'security-group' ? 'secgroup' : 'group') + ' "' + q(b.label) + '" {');
      for (var wi = 0; wi < b.wraps.length; wi += 1) {
        var id = b.wraps[wi];
        var c = (arch.components || []).find(function (x) { return x.id === id; });
        if (!c) continue;
        grouped.add(id);
        out.push(componentLine(c, '  '));
      }
      out.push('}');
      out.push('');
    }
    var comps = arch.components || [];
    for (var cci = 0; cci < comps.length; cci += 1) {
      if (!grouped.has(comps[cci].id)) out.push(componentLine(comps[cci], ''));
    }
    out.push('');
    var conns = arch.connections || [];
    for (var coi = 0; coi < conns.length; coi += 1) {
      var conn = conns[coi];
      var s = conn.from + ' ' + VARIANT_ARROW[conn.variant || 'default'] + ' ' + conn.to;
      if (conn.label) s += ' : ' + conn.label;
      if (conn.perm) s += ' [perm: ' + conn.perm + ']';
      if (conn.hidden) s += ' {hide}';
      if (Array.isArray(conn.points)) {
        s += ' @ ' + conn.points.map(function (p) { return Math.round(p[0]) + ',' + Math.round(p[1]); }).join(' ');
      }
      out.push(s);
    }
    if ((arch.cards || []).length) out.push('');
    var cards = arch.cards || [];
    for (var cdi = 0; cdi < cards.length; cdi += 1) {
      var card = cards[cdi];
      out.push('card ' + (card.dot || 'emerald') + ' "' + card.title + '" [' + (card.items || []).join(' | ') + ']');
    }
    return out.join('\n') + '\n';
  }

  // ====================================================================
  // Ported auto-layout (auto-layout.mjs): autoLayout + all dependencies
  // ====================================================================

  var L = {
    minW: 130,
    minH: 60,
    gapX: 50,
    gapY: 44,
    groupGap: 100,
    margin: 40,
    topHighwayBase: 26,
    laneStep: 12,
  };

  function autoSize(c, fontScale) {
    if (fontScale == null) fontScale = 1;
    var bullets = asArray(c.bullets);
    var f = fontScale;
    var w = Math.max.apply(null, [
      L.minW,
      Math.ceil(textUnits(c.label) * 6.6 * f + 48),
      Math.ceil(textUnits(c.sublabel || '') * 5.2 * f + 42),
    ].concat(bullets.map(function (b) { return Math.ceil(textUnits(b) * 4.8 * f + 36); })));
    var h = Math.round(bullets.length ? (50 + bullets.length * 14) * f + (c.tag ? 14 : 6) : L.minH * f);
    return [w, h];
  }

  function sum(xs) { return xs.reduce(function (a, b) { return a + b; }, 0); }

  function segmentHitsRect(p1, p2, r, pad) {
    if (pad == null) pad = 6;
    var x1 = p1[0], y1 = p1[1], x2 = p2[0], y2 = p2[1];
    var bx1 = r.x - pad;
    var by1 = r.y - pad;
    var bx2 = r.x + r.width + pad;
    var by2 = r.y + r.height + pad;
    if (x1 === x2) {
      if (x1 <= bx1 || x1 >= bx2) return false;
      var lo = y1 < y2 ? y1 : y2;
      var hi = y1 < y2 ? y2 : y1;
      return lo < by2 && hi > by1;
    }
    if (y1 === y2) {
      if (y1 <= by1 || y1 >= by2) return false;
      var loh = x1 < x2 ? x1 : x2;
      var hih = x1 < x2 ? x2 : x1;
      return loh < bx2 && hih > bx1;
    }
    var lox = x1 < x2 ? x1 : x2;
    var hix = x1 < x2 ? x2 : x1;
    var loy = y1 < y2 ? y1 : y2;
    var hiy = y1 < y2 ? y2 : y1;
    return lox < bx2 && hix > bx1 && loy < by2 && hiy > by1;
  }

  function routeCollides(points, rects, skip) {
    for (var i = 0; i < points.length - 1; i += 1) {
      for (var ri = 0; ri < rects.length; ri += 1) {
        var r = rects[ri];
        if (skip.has(r.id)) continue;
        if (segmentHitsRect(points[i], points[i + 1], r)) return r.id;
      }
    }
    return null;
  }

  function MinHeap() { this.a = []; }
  MinHeap.prototype.size = function () { return this.a.length; };
  MinHeap.prototype.push = function (e) {
    var a = this.a; a.push(e); var i = a.length - 1;
    while (i > 0) { var p = (i - 1) >> 1; if (a[p].f <= a[i].f) break; var t = a[p]; a[p] = a[i]; a[i] = t; i = p; }
  };
  MinHeap.prototype.pop = function () {
    var a = this.a; var top = a[0]; var last = a.pop();
    if (a.length) {
      a[0] = last; var i = 0; var n = a.length;
      for (;;) {
        var l = 2 * i + 1; var r = l + 1; var s = i;
        if (l < n && a[l].f < a[s].f) s = l;
        if (r < n && a[r].f < a[s].f) s = r;
        if (s === i) break; var t = a[s]; a[s] = a[i]; a[i] = t; i = s;
      }
    }
    return top;
  };

  function sideOf(p, r) {
    if (Math.abs(p[0] - r.x) < 0.6) return 'left';
    if (Math.abs(p[0] - (r.x + r.width)) < 0.6) return 'right';
    if (Math.abs(p[1] - r.y) < 0.6) return 'top';
    return 'bottom';
  }

  function orthogonalRoute(from, to, rects, opts) {
    opts = opts || {};
    var m = opts.margin != null ? opts.margin : 10;
    var bend = opts.bend != null ? opts.bend : 14;
    var skip = new Set([from.id, to.id]);
    var obstacles = [];
    var xsSet = new Set();
    var ysSet = new Set();
    for (var ri = 0; ri < rects.length; ri += 1) {
      var r = rects[ri];
      var ox1 = r.x - m, oy1 = r.y - m, ox2 = r.x + r.width + m, oy2 = r.y + r.height + m;
      if (!skip.has(r.id)) obstacles.push({ x1: ox1, y1: oy1, x2: ox2, y2: oy2 });
      xsSet.add(ox1); xsSet.add(ox2); xsSet.add(r.x + r.width / 2);
      ysSet.add(oy1); ysSet.add(oy2); ysSet.add(r.y + r.height / 2);
    }
    var xs = Array.from(xsSet).sort(function (a, b) { return a - b; });
    var ys = Array.from(ysSet).sort(function (a, b) { return a - b; });
    var nx = xs.length;
    var ny = ys.length;
    var xPos = new Map(xs.map(function (v, i) { return [v, i]; }));
    var yPos = new Map(ys.map(function (v, i) { return [v, i]; }));

    var segBlocked = function (ax, ay, bx, by) {
      for (var k = 0; k < obstacles.length; k += 1) {
        var o = obstacles[k];
        if (ax === bx) {
          if (ax <= o.x1 || ax >= o.x2) continue;
          var lo = ay < by ? ay : by; var hi = ay < by ? by : ay;
          if (lo < o.y2 && hi > o.y1) return true;
        } else {
          if (ay <= o.y1 || ay >= o.y2) continue;
          var lo2 = ax < bx ? ax : bx; var hi2 = ax < bx ? bx : ax;
          if (lo2 < o.x2 && hi2 > o.x1) return true;
        }
      }
      return false;
    };
    var ptInside = function (x, y) {
      for (var k = 0; k < obstacles.length; k += 1) {
        var o = obstacles[k];
        if (x > o.x1 && x < o.x2 && y > o.y1 && y < o.y2) return true;
      }
      return false;
    };

    var fcx = from.x + from.width / 2; var fcy = from.y + from.height / 2;
    var tcx = to.x + to.width / 2; var tcy = to.y + to.height / 2;
    var onGrid = function (s) { return xPos.has(s[0]) && yPos.has(s[1]) && !ptInside(s[0], s[1]); };
    var starts = [
      [from.x + from.width + m, fcy, from.x + from.width, fcy, 0],
      [from.x - m, fcy, from.x, fcy, 0],
      [fcx, from.y - m, fcx, from.y, 1],
      [fcx, from.y + from.height + m, fcx, from.y + from.height, 1],
    ].filter(onGrid);
    var goals = [
      [to.x + to.width + m, tcy, to.x + to.width, tcy, 0],
      [to.x - m, tcy, to.x, tcy, 0],
      [tcx, to.y - m, tcx, to.y, 1],
      [tcx, to.y + to.height + m, tcx, to.y + to.height, 1],
    ].filter(onGrid);
    if (!starts.length || !goals.length) return null;

    var goalAnchor = new Map();
    for (var gi = 0; gi < goals.length; gi += 1) {
      var g = goals[gi];
      goalAnchor.set(xPos.get(g[0]) + ',' + yPos.get(g[1]), [g[2], g[3]]);
    }
    var goalPts = goals.map(function (g2) { return [g2[0], g2[1]]; });
    var h = function (x, y) {
      var best = Infinity;
      for (var gp = 0; gp < goalPts.length; gp += 1) {
        var d = Math.abs(x - goalPts[gp][0]) + Math.abs(y - goalPts[gp][1]);
        if (d < best) best = d;
      }
      return best;
    };

    var sid = function (ix, iy, d) { return (iy * nx + ix) * 2 + d; };
    var gScore = new Map();
    var came = new Map();
    var heap = new MinHeap();
    for (var si = 0; si < starts.length; si += 1) {
      var s0 = starts[si];
      var ix0 = xPos.get(s0[0]); var iy0 = yPos.get(s0[1]); var d0 = s0[4];
      var id0 = sid(ix0, iy0, d0);
      gScore.set(id0, 0);
      came.set(id0, { px: -1, anchor: [s0[2], s0[3]] });
      heap.push({ id: id0, f: h(s0[0], s0[1]), g: 0, ix: ix0, iy: iy0, d: d0 });
    }

    var end = null;
    while (heap.size()) {
      var cur = heap.pop();
      var idc = sid(cur.ix, cur.iy, cur.d);
      if (cur.g > (gScore.has(idc) ? gScore.get(idc) : Infinity)) continue;
      if (goalAnchor.has(cur.ix + ',' + cur.iy)) { end = cur; break; }
      var x0 = xs[cur.ix]; var y0 = ys[cur.iy];
      var tryMove = (function (curRef) {
        return function (nix, niy, nd) {
          if (nix < 0 || nix >= nx || niy < 0 || niy >= ny) return;
          var x1 = xs[nix]; var y1 = ys[niy];
          if (segBlocked(x0, y0, x1, y1)) return;
          var step = Math.abs(x1 - x0) + Math.abs(y1 - y0);
          if (step === 0) return;
          var ng = curRef.g + step + (nd !== curRef.d ? bend : 0);
          var nid = sid(nix, niy, nd);
          if (ng < (gScore.has(nid) ? gScore.get(nid) : Infinity)) {
            gScore.set(nid, ng);
            came.set(nid, { px: curRef.ix, py: curRef.iy, pd: curRef.d });
            heap.push({ id: nid, f: ng + h(x1, y1), g: ng, ix: nix, iy: niy, d: nd });
          }
        };
      })(cur);
      tryMove(cur.ix + 1, cur.iy, 0);
      tryMove(cur.ix - 1, cur.iy, 0);
      tryMove(cur.ix, cur.iy + 1, 1);
      tryMove(cur.ix, cur.iy - 1, 1);
    }
    if (!end) return null;

    var grid = [];
    var c2 = { ix: end.ix, iy: end.iy, d: end.d };
    var startAnchor = null;
    for (;;) {
      grid.push([xs[c2.ix], ys[c2.iy]]);
      var came2 = came.get(sid(c2.ix, c2.iy, c2.d));
      if (!came2 || came2.px === -1) { if (came2) startAnchor = came2.anchor; break; }
      c2 = { ix: came2.px, iy: came2.py, d: came2.pd };
    }
    grid.reverse();
    var endAnchor = goalAnchor.get(end.ix + ',' + end.iy);
    var poly = [];
    if (startAnchor) poly.push(startAnchor);
    for (var pi = 0; pi < grid.length; pi += 1) poly.push(grid[pi]);
    poly.push(endAnchor);
    return dedupe(poly);
  }

  function dedupe(points) {
    var out = [points[0]];
    for (var i = 1; i < points.length; i += 1) {
      var p = points[i];
      var last = out[out.length - 1];
      if (Math.abs(p[0] - last[0]) > 0.01 || Math.abs(p[1] - last[1]) > 0.01) out.push(p);
    }
    var clean = [out[0]];
    for (var j = 1; j < out.length - 1; j += 1) {
      var a = clean[clean.length - 1];
      var b = out[j];
      var c = out[j + 1];
      var collinear = (a[0] === b[0] && b[0] === c[0]) || (a[1] === b[1] && b[1] === c[1]);
      if (!collinear) clean.push(b);
    }
    clean.push(out[out.length - 1]);
    return clean;
  }

  function buildGroups(arch, sized) {
    var groups = [];
    var memberOf = new Map();
    var boundaries = asArray(arch.boundaries);
    for (var bi = 0; bi < boundaries.length; bi += 1) {
      var b = boundaries[bi];
      var ids = asArray(b.wraps).filter(function (id) { return sized.has(id) && !memberOf.has(id); });
      if (!ids.length) continue;
      var g = { id: 'b' + groups.length, ids: ids, boundary: b };
      for (var ii = 0; ii < ids.length; ii += 1) memberOf.set(ids[ii], g);
      groups.push(g);
    }
    var values = Array.from(sized.values());
    for (var vi = 0; vi < values.length; vi += 1) {
      var c = values[vi];
      if (memberOf.has(c.id)) continue;
      var gs = { id: 's' + groups.length, ids: [c.id], boundary: null };
      memberOf.set(c.id, gs);
      groups.push(gs);
    }
    for (var gi = 0; gi < groups.length; gi += 1) {
      var grp = groups[gi];
      var types = grp.ids.map(function (id) { return sized.get(id).type; });
      var dataish = types.filter(function (t) { return t === 'database' || t === 'messagebus'; }).length;
      if (types.every(function (t) { return t === 'external'; })) grp.band = 'rail';
      else if (dataish >= Math.ceil(types.length / 2)) grp.band = 'data';
      else grp.band = 'flow';
    }
    return { groups: groups, memberOf: memberOf };
  }

  function layerFlowGroups(flowGroups, connections, memberOf) {
    var index = new Map(flowGroups.map(function (g, i) { return [g.id, i]; }));
    var adj = flowGroups.map(function () { return new Set(); });
    for (var ci = 0; ci < connections.length; ci += 1) {
      var conn = connections[ci];
      var a = memberOf.get(conn.from);
      var b = memberOf.get(conn.to);
      if (!a || !b || a === b) continue;
      if (!index.has(a.id) || !index.has(b.id)) continue;
      adj[index.get(a.id)].add(index.get(b.id));
    }
    var state = new Array(flowGroups.length).fill(0);
    var dropBackEdges = function (u) {
      state[u] = 1;
      var neighbors = Array.from(adj[u]);
      for (var ni = 0; ni < neighbors.length; ni += 1) {
        var v = neighbors[ni];
        if (state[v] === 1) adj[u].delete(v);
        else if (state[v] === 0) dropBackEdges(v);
      }
      state[u] = 2;
    };
    for (var i = 0; i < flowGroups.length; i += 1) if (state[i] === 0) dropBackEdges(i);

    var layer = new Array(flowGroups.length).fill(0);
    var indeg = new Array(flowGroups.length).fill(0);
    adj.forEach(function (s) { s.forEach(function (v) { indeg[v] += 1; }); });
    var queue = [];
    indeg.forEach(function (d, i2) { if (d === 0) queue.push(i2); });
    while (queue.length) {
      var u = queue.shift();
      var nbrs = Array.from(adj[u]);
      for (var nj = 0; nj < nbrs.length; nj += 1) {
        var v2 = nbrs[nj];
        layer[v2] = Math.max(layer[v2], layer[u] + 1);
        indeg[v2] -= 1;
        if (indeg[v2] === 0) queue.push(v2);
      }
    }
    flowGroups.forEach(function (g, i3) { g.layer = layer[i3]; });
  }

  function packGroup(g, sized, shape) {
    var members = g.ids.map(function (id) { return sized.get(id); });
    var n = members.length;
    var cols = shape === 'row' ? n : shape === 'column' ? 1 : Math.ceil(Math.sqrt(n));
    var rows = Math.ceil(n / cols);
    var colW = [];
    var rowH = [];
    members.forEach(function (m, i) {
      var cI = i % cols;
      var rI = Math.floor(i / cols);
      colW[cI] = Math.max(colW[cI] || 0, m.width);
      rowH[rI] = Math.max(rowH[rI] || 0, m.height);
    });
    members.forEach(function (m, i) {
      var cI = i % cols;
      var rI = Math.floor(i / cols);
      m.gx = sum(colW.slice(0, cI)) + cI * L.gapX + (colW[cI] - m.width) / 2;
      m.gy = sum(rowH.slice(0, rI)) + rI * L.gapY;
    });
    g.width = sum(colW) + (cols - 1) * L.gapX;
    g.height = sum(rowH) + (rows - 1) * L.gapY;
    g.cols = cols;
    g.rows = rows;
  }

  function placeLabel(conn, pts, rects) {
    var w = Math.max(30, textUnits(conn.label) * 4.8 + 10);
    var bestSeg = 0;
    var bestLen = -1;
    for (var i = 0; i < pts.length - 1; i += 1) {
      var len = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      if (len > bestLen) { bestLen = len; bestSeg = i; }
    }
    var rest = pts.slice(0, -1).map(function (_, i2) { return i2; }).filter(function (i2) { return i2 !== bestSeg; });
    var order = [bestSeg].concat(rest);
    var dys = [-8, -24, 12, -40, 28, -64, 48, -80, 68];
    for (var di = 0; di < dys.length; di += 1) {
      var dy = dys[di];
      for (var oi = 0; oi < order.length; oi += 1) {
        var ix = order[oi];
        var ts = [0.5, 0.35, 0.65, 0.2, 0.8];
        for (var ti = 0; ti < ts.length; ti += 1) {
          var t = ts[ti];
          var lx = pts[ix][0] + (pts[ix + 1][0] - pts[ix][0]) * t;
          var ly = pts[ix][1] + (pts[ix + 1][1] - pts[ix][1]) * t + dy;
          var rect = { x: lx - w / 2, y: ly - 10, width: w, height: 14 };
          var hit = rects.some(function (r) { return rectsOverlap(rect, r, -2); });
          if (!hit) {
            conn.labelAt = [Math.round(lx), Math.round(ly)];
            return;
          }
        }
      }
    }
  }

  function autoLayout(arch) {
    var sized = new Map(
      asArray(arch.components).map(function (c) {
        var sz = Array.isArray(c.size) ? c.size : autoSize(c, Number(arch.meta && arch.meta.font) > 0 ? Number(arch.meta.font) : 1);
        var copy = {};
        for (var key in c) if (Object.prototype.hasOwnProperty.call(c, key)) copy[key] = c[key];
        copy.width = sz[0];
        copy.height = sz[1];
        return [c.id, copy];
      })
    );
    var connections = asArray(arch.connections);
    var built = buildGroups(arch, sized);
    var groups = built.groups;
    var memberOf = built.memberOf;

    var flowGroups = groups.filter(function (g) { return g.band === 'flow'; });
    var dataGroups = groups.filter(function (g) { return g.band === 'data'; });
    var isSourceOnly = function (g) {
      var out = 0;
      var inn = 0;
      for (var ci = 0; ci < connections.length; ci += 1) {
        var conn = connections[ci];
        var a = memberOf.get(conn.from);
        var b = memberOf.get(conn.to);
        if (a === g && b !== g) out += 1;
        if (b === g && a !== g) inn += 1;
      }
      return out > 0 && inn === 0;
    };
    var leftRail = groups.filter(function (g) { return g.band === 'rail' && isSourceOnly(g); });
    var railGroups = groups.filter(function (g) { return g.band === 'rail' && leftRail.indexOf(g) === -1; });
    layerFlowGroups(flowGroups, connections, memberOf);

    for (var fi = 0; fi < flowGroups.length; fi += 1) packGroup(flowGroups[fi], sized, 'grid');
    for (var dgi = 0; dgi < dataGroups.length; dgi += 1) packGroup(dataGroups[dgi], sized, 'row');
    for (var rgi = 0; rgi < railGroups.length; rgi += 1) packGroup(railGroups[rgi], sized, 'column');
    for (var lri = 0; lri < leftRail.length; lri += 1) packGroup(leftRail[lri], sized, 'column');

    var crossEdges = connections.filter(function (c) { return memberOf.get(c.from) !== memberOf.get(c.to); }).length;
    var topPad = L.topHighwayBase + Math.min(8, Math.ceil(crossEdges / 3)) * L.laneStep + 30;
    var layers = Array.from(new Set(flowGroups.map(function (g) { return g.layer; }))).sort(function (a, b) { return a - b; });
    var x = L.margin + 20;
    if (leftRail.length) {
      var lry = topPad;
      for (var lri2 = 0; lri2 < leftRail.length; lri2 += 1) {
        var lg = leftRail[lri2];
        lg.x = x;
        lg.y = lry;
        lry += lg.height + L.groupGap;
      }
      x += Math.max.apply(null, leftRail.map(function (g) { return g.width; })) + L.groupGap;
    }
    var leftRailRight = x - L.groupGap / 2;
    var flowStartX = x;

    var aspect = Number(arch.meta && arch.meta.aspect) > 0 ? Number(arch.meta.aspect) : 1.6;
    var colsMeta = layers.map(function (ly) {
      var col = flowGroups.filter(function (g) { return g.layer === ly; });
      return {
        ly: ly,
        col: col,
        w: Math.max.apply(null, col.map(function (g) { return g.width; })),
        h: col.reduce(function (a, g) { return a + g.height + L.groupGap; }, -L.groupGap),
      };
    });
    var totalArea = colsMeta.reduce(function (a, c) { return a + c.w * c.h; }, 0);
    var naturalW = colsMeta.reduce(function (a, c) { return a + c.w + L.groupGap; }, 0);
    var targetW = Math.max(
      colsMeta.length ? Math.max.apply(null, colsMeta.map(function (c) { return c.w; })) : 0,
      Math.sqrt(totalArea * aspect) * 1.15
    );
    var wrap = naturalW > targetW * 1.3;

    var colRight = new Map();
    var rowGapYs = [];
    var rowY = topPad;
    var rowMaxH = 0;
    for (var cmi = 0; cmi < colsMeta.length; cmi += 1) {
      var cm = colsMeta[cmi];
      if (wrap && x > flowStartX && x + cm.w > flowStartX + targetW) {
        rowGapYs.push(rowY + rowMaxH + L.groupGap * 0.7);
        rowY += rowMaxH + L.groupGap * 1.4;
        rowMaxH = 0;
        x = flowStartX;
      }
      var y = rowY;
      for (var coli = 0; coli < cm.col.length; coli += 1) {
        var g3 = cm.col[coli];
        g3.x = x;
        g3.y = y;
        y += g3.height + L.groupGap;
      }
      rowMaxH = Math.max(rowMaxH, cm.h);
      colRight.set(cm.ly, x + cm.w);
      x = x + cm.w + L.groupGap;
    }
    var flowRight = Math.max.apply(null, [L.margin].concat(flowGroups.map(function (g) { return g.x + g.width; })));
    var flowBottom = Math.max.apply(null, [topPad].concat(flowGroups.map(function (g) { return g.y + g.height; })));

    var dx = L.margin + 20;
    var dataTop = flowBottom + L.groupGap + 20;
    for (var dgi2 = 0; dgi2 < dataGroups.length; dgi2 += 1) {
      var dgg = dataGroups[dgi2];
      dgg.x = dx;
      dgg.y = dataTop;
      dx += dgg.width + L.groupGap;
    }

    var railX = Math.max.apply(null, [flowRight].concat(dataGroups.map(function (g) { return g.x + g.width; }))) + L.groupGap + 10;
    var ry = topPad;
    for (var rgi2 = 0; rgi2 < railGroups.length; rgi2 += 1) {
      var rgg = railGroups[rgi2];
      rgg.x = railX;
      rgg.y = ry;
      ry += rgg.height + L.groupGap;
    }

    for (var gi2 = 0; gi2 < groups.length; gi2 += 1) {
      var grp = groups[gi2];
      for (var idi = 0; idi < grp.ids.length; idi += 1) {
        var mm = sized.get(grp.ids[idi]);
        mm.x = grp.x + mm.gx;
        mm.y = grp.y + mm.gy;
        mm.cx = mm.x + mm.width / 2;
        mm.cy = mm.y + mm.height / 2;
      }
    }
    var rects = Array.from(sized.values());

    var vChannels = [L.margin / 2 + 10];
    if (leftRail.length) vChannels.push(leftRailRight);
    for (var lyi = 0; lyi < layers.length; lyi += 1) vChannels.push(colRight.get(layers[lyi]) + L.groupGap / 2);
    if (railGroups.length) vChannels.push(railX - L.groupGap / 2);
    var hChannels = [L.topHighwayBase, dataTop - L.groupGap / 2 - 10].concat(rowGapYs);
    for (var lyj = 0; lyj < layers.length; lyj += 1) {
      var col = flowGroups.filter(function (g) { return g.layer === layers[lyj]; }).sort(function (a, b) { return a.y - b.y; });
      for (var ci2 = 0; ci2 < col.length - 1; ci2 += 1) {
        hChannels.push((col[ci2].y + col[ci2].height + col[ci2 + 1].y) / 2);
      }
    }
    var laneUse = new Map();
    var lane = function (base) {
      var n = laneUse.get(base) || 0;
      laneUse.set(base, n + 1);
      return base + (n % 2 ? -1 : 1) * Math.ceil(n / 2) * L.laneStep;
    };
    var near = function (channels, value) {
      return channels.slice().sort(function (a, b) { return Math.abs(a - value) - Math.abs(b - value); });
    };

    function routeConnection(conn) {
      var from = sized.get(conn.from);
      var to = sized.get(conn.to);
      if (!from || !to) return;
      var skip = new Set([from.id, to.id]);
      var sides = { left: 'left', right: 'right', top: 'top', bottom: 'bottom' };
      var candidates = [];

      var push = function (fromSide, toSide, mids) { candidates.push({ fromSide: fromSide, toSide: toSide, mids: mids }); };

      if (Math.abs(from.cy - to.cy) < 1) push(to.cx > from.cx ? 'right' : 'left', to.cx > from.cx ? 'left' : 'right', []);
      if (Math.abs(from.cx - to.cx) < 1) push(to.cy > from.cy ? 'bottom' : 'top', to.cy > from.cy ? 'top' : 'bottom', []);

      var vxNear = near(vChannels, (from.cx + to.cx) / 2).slice(0, 4);
      for (var vi = 0; vi < vxNear.length; vi += 1) {
        (function (vx) {
          var fs = vx > from.cx ? 'right' : 'left';
          var tsd = vx > to.cx ? 'right' : 'left';
          push(fs, tsd, function (s, e) { return [[vx, s[1]], [vx, e[1]]]; });
        })(vxNear[vi]);
      }
      var hyNear = near(hChannels, (from.cy + to.cy) / 2).slice(0, 4);
      for (var hi = 0; hi < hyNear.length; hi += 1) {
        (function (hy) {
          var fs = hy > from.cy ? 'bottom' : 'top';
          var tsd = hy > to.cy ? 'bottom' : 'top';
          push(fs, tsd, function (s, e) { return [[s[0], hy], [e[0], hy]]; });
        })(hyNear[hi]);
      }
      var hyF = near(hChannels, from.cy).slice(0, 3);
      var vxT = near(vChannels, to.cx).slice(0, 3);
      for (var hfi = 0; hfi < hyF.length; hfi += 1) {
        for (var vti = 0; vti < vxT.length; vti += 1) {
          (function (hy, vx) {
            var fs = hy > from.cy ? 'bottom' : 'top';
            var tsd = vx > to.cx ? 'right' : 'left';
            push(fs, tsd, function (s, e) { return [[s[0], hy], [vx, hy], [vx, e[1]]]; });
          })(hyF[hfi], vxT[vti]);
        }
      }
      var vxF = near(vChannels, from.cx).slice(0, 3);
      var hyT = near(hChannels, to.cy).slice(0, 3);
      for (var vfi = 0; vfi < vxF.length; vfi += 1) {
        for (var hti = 0; hti < hyT.length; hti += 1) {
          (function (vx, hy) {
            var fs = vx > from.cx ? 'right' : 'left';
            var tsd = hy > to.cy ? 'bottom' : 'top';
            push(fs, tsd, function (s, e) { return [[vx, s[1]], [vx, hy], [e[0], hy]]; });
          })(vxF[vfi], hyT[hti]);
        }
      }

      var measured = [];
      for (var candi = 0; candi < candidates.length; candi += 1) {
        var cand = candidates[candi];
        var s = anchor(from, sides[cand.fromSide]);
        var e = anchor(to, sides[cand.toSide]);
        var mids = typeof cand.mids === 'function' ? cand.mids(s, e) : cand.mids;
        var points = dedupe([s].concat(mids, [e]));
        if (points.length === 2 && Math.hypot(e[0] - s[0], e[1] - s[1]) < 24) continue;
        var len = 0;
        for (var li = 0; li < points.length - 1; li += 1) {
          len += Math.abs(points[li + 1][0] - points[li][0]) + Math.abs(points[li + 1][1] - points[li][1]);
        }
        measured.push({ fromSide: cand.fromSide, toSide: cand.toSide, mids: cand.mids, points: points, len: len + (points.length - 2) * 24 });
      }
      measured.sort(function (a, b) { return a.len - b.len; });
      var chosen = null;
      for (var mi = 0; mi < measured.length; mi += 1) {
        if (!routeCollides(measured[mi].points, rects, skip)) {
          chosen = measured[mi];
          break;
        }
      }
      if (!chosen) {
        var ortho = orthogonalRoute(from, to, rects, { margin: 10 });
        if (ortho && ortho.length >= 2) {
          conn.fromSide = sideOf(ortho[0], from);
          conn.toSide = sideOf(ortho[ortho.length - 1], to);
          conn.via = ortho.slice(1, -1);
          conn.points = ortho;
          if (conn.label) placeLabel(conn, ortho, rects);
          return;
        }
        conn.route = 'auto';
        return;
      }

      var adjusted = chosen.points.map(function (p) { return p.slice(); });
      for (var ai = 1; ai < adjusted.length - 1; ai += 1) {
        var p = adjusted[ai];
        var q = adjusted[ai + 1] || p;
        if (ai < adjusted.length - 2 || adjusted.length === 4) {
          if (p[0] === q[0] && vChannels.indexOf(p[0]) !== -1) {
            var shiftedV = lane(p[0]);
            p[0] = shiftedV;
            q[0] = shiftedV;
          } else if (p[1] === q[1] && hChannels.indexOf(p[1]) !== -1) {
            var shiftedH = lane(p[1]);
            p[1] = shiftedH;
            q[1] = shiftedH;
          }
        }
      }
      var finalPts = dedupe(adjusted);
      if (routeCollides(finalPts, rects, skip)) {
        conn.fromSide = chosen.fromSide;
        conn.toSide = chosen.toSide;
        conn.via = chosen.points.slice(1, -1);
      } else {
        conn.fromSide = chosen.fromSide;
        conn.toSide = chosen.toSide;
        conn.via = finalPts.slice(1, -1);
      }

      if (conn.label) {
        var pts = [anchor(from, sides[conn.fromSide])].concat(conn.via, [anchor(to, sides[conn.toSide])]);
        placeLabel(conn, pts, rects);
      }
    }

    for (var conni = 0; conni < connections.length; conni += 1) routeConnection(connections[conni]);

    var compsArr = asArray(arch.components);
    for (var coi = 0; coi < compsArr.length; coi += 1) {
      var cc = compsArr[coi];
      var msz = sized.get(cc.id);
      cc.pos = [Math.round(msz.x), Math.round(msz.y)];
      cc.size = [msz.width, msz.height];
    }
    return arch;
  }

  // ====================================================================
  // FREEFORM MODEL <-> ARCH IR mapping
  // ====================================================================

  // Default w,h per arch type for import fallback (slightly wider than the
  // 130/60 layout minimums to fit the 29px icon inset + label).
  var DEFSIZE = {
    frontend: [150, 60],
    backend: [150, 60],
    database: [120, 70],
    cloud: [140, 70],
    security: [150, 60],
    messagebus: [150, 60],
    external: [140, 60],
  };

  var ARCH_TYPES = ['frontend', 'backend', 'database', 'cloud', 'security', 'messagebus', 'external'];

  // Coerce a freeform primitive type to the nearest arch type.
  function coerceType(t) {
    t = String(t || '');
    if (t === 'cylinder') return 'database';
    if (t === 'cloud') return 'cloud';
    if (t === 'actor') return 'external';
    if (t === 'hexagon') return 'messagebus';
    if (t === 'note') return 'external';
    return 'backend';
  }

  // archType-of: the canonical arch type for a freeform shape.
  function archTypeOf(s) {
    if (s.archType && ARCH_TYPES.indexOf(s.archType) !== -1) return s.archType;
    if (typeof s.type === 'string' && s.type.indexOf('comp:') === 0) {
      var sub = s.type.slice(5);
      if (ARCH_TYPES.indexOf(sub) !== -1) return sub;
    }
    return coerceType(s.type);
  }

  // ---- shape -> component (export) ----
  function shapeToComponent(s) {
    var c = {
      id: s.id,
      type: archTypeOf(s),
      label: s.label || s.id,
    };
    if (s.sublabel !== undefined && s.sublabel !== null && s.sublabel !== '') c.sublabel = s.sublabel;
    // Restore stashed IR fields that have no freeform home.
    var stash = s._arch || {};
    if (Array.isArray(stash.bullets) && stash.bullets.length) c.bullets = stash.bullets.slice();
    if (stash.tag) c.tag = stash.tag;
    if (stash.icon) c.icon = stash.icon;
    if (stash.hidden) c.hidden = true;
    // ALWAYS write pos + size so a re-render / re-import is pixel-exact.
    c.pos = [Math.round(s.x || 0), Math.round(s.y || 0)];
    c.size = [Math.round(s.w || (DEFSIZE[c.type] || [150, 60])[0]), Math.round(s.h || (DEFSIZE[c.type] || [150, 60])[1])];
    return c;
  }

  // ---- component -> shape (import) ----
  function componentToShape(c) {
    var type = c.type;
    var def = DEFSIZE[type] || [150, 60];
    var pos = Array.isArray(c.pos) ? c.pos : [0, 0];
    var size = Array.isArray(c.size) ? c.size : def;
    var s = {
      id: c.id,
      type: 'comp:' + type,
      archType: type,
      x: pos[0] != null ? pos[0] : 0,
      y: pos[1] != null ? pos[1] : 0,
      w: size[0] != null ? size[0] : def[0],
      h: size[1] != null ? size[1] : def[1],
      label: c.label != null ? c.label : c.id,
    };
    if (c.sublabel !== undefined) s.sublabel = c.sublabel;
    // Stash unmapped IR fields so a round-trip preserves them.
    var stash = {};
    if (Array.isArray(c.bullets) && c.bullets.length) stash.bullets = c.bullets.slice();
    if (c.tag) stash.tag = c.tag;
    if (c.icon) stash.icon = c.icon;
    if (c.hidden) stash.hidden = true;
    if (c.perm) stash.perm = c.perm;
    if (Object.keys(stash).length) s._arch = stash;
    return s;
  }

  // ====================================================================
  // Public API: DWAddon.archio
  // ====================================================================

  function toArch(model) {
    var shapes = (model && asArray(model.shapes)) || [];
    var edges = (model && asArray(model.edges)) || [];

    var arch = {
      schema_version: 1,
      diagram_type: 'architecture',
      meta: { title: 'Diagram', layout: 'manual' },
      components: [],
      boundaries: [],
      connections: [],
      cards: [],
    };

    // Components.
    for (var si = 0; si < shapes.length; si += 1) {
      arch.components.push(shapeToComponent(shapes[si]));
    }

    // Boundaries: shapes sharing a groupId become a region boundary.
    var byGroup = {};
    var groupOrder = [];
    for (var sj = 0; sj < shapes.length; sj += 1) {
      var gid = shapes[sj].groupId;
      if (gid == null || gid === '') continue;
      var key = String(gid);
      if (!byGroup[key]) { byGroup[key] = []; groupOrder.push(key); }
      byGroup[key].push(shapes[sj].id);
    }
    for (var gki = 0; gki < groupOrder.length; gki += 1) {
      var gk = groupOrder[gki];
      arch.boundaries.push({ kind: 'region', label: 'Group ' + gk, wraps: byGroup[gk].slice() });
    }

    // Connections.
    for (var ei = 0; ei < edges.length; ei += 1) {
      var e = edges[ei];
      var conn = { from: e.from, to: e.to };
      if (e.label) conn.label = e.label;
      if (e.variant) conn.variant = e.variant;
      arch.connections.push(conn);
    }

    return serialize(arch);
  }

  function fromArch(text) {
    // parse() throws on syntax errors; let it propagate to the integrator.
    var ir = parse(String(text == null ? '' : text));

    // If not a fully-pinned manual layout, run the band engine so imported
    // text without @pins still lands laid out. autoLayout mutates ir, writing
    // pos+size on every component and routing connections.
    var needsLayout = (ir.meta && ir.meta.layout !== 'manual')
      || asArray(ir.components).some(function (c) { return !Array.isArray(c.pos); });
    if (needsLayout) {
      autoLayout(ir);
    }

    // Components -> shapes.
    var shapes = [];
    var have = {};
    var comps = asArray(ir.components);
    for (var ci = 0; ci < comps.length; ci += 1) {
      var sh = componentToShape(comps[ci]);
      shapes.push(sh);
      have[sh.id] = 1;
    }

    // Boundaries -> groupId on member shapes (one gid per boundary).
    var byId = {};
    for (var bi = 0; bi < shapes.length; bi += 1) byId[shapes[bi].id] = shapes[bi];
    var boundaries = asArray(ir.boundaries);
    for (var ndi = 0; ndi < boundaries.length; ndi += 1) {
      var gid = 'g' + (ndi + 1);
      var wraps = asArray(boundaries[ndi].wraps);
      for (var wi = 0; wi < wraps.length; wi += 1) {
        var mem = byId[wraps[wi]];
        if (mem) mem.groupId = gid;
      }
    }

    // Connections -> edges. Filter edges whose endpoints are missing
    // (mirrors runtime fromDrawioXml edge filtering).
    var seq = 1000;
    var edges = [];
    var conns = asArray(ir.connections);
    for (var coni = 0; coni < conns.length; coni += 1) {
      var conn = conns[coni];
      if (!have[conn.from] || !have[conn.to]) continue;
      var edge = { id: 'e' + (seq++), from: conn.from, to: conn.to };
      if (conn.label) edge.label = conn.label;
      if (conn.variant) edge.variant = conn.variant;
      edges.push(edge);
    }

    // seq: one past the max numeric suffix across shape + edge ids (or 1000).
    var maxNum = -1;
    function trackNum(id) {
      if (id == null) return;
      var m = String(id).match(/(\d+)$/);
      if (m) { var v = Number(m[1]); if (v > maxNum) maxNum = v; }
    }
    for (var ti = 0; ti < shapes.length; ti += 1) trackNum(shapes[ti].id);
    for (var tj = 0; tj < edges.length; tj += 1) trackNum(edges[tj].id);
    var finalSeq = maxNum >= 0 ? maxNum + 1 : 1000;

    return { shapes: shapes, edges: edges, seq: finalSeq };
  }

  window.DWAddon.archio = {
    toArch: toArch,
    fromArch: fromArch,
    available: true,
  };
})();
