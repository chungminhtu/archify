/* dw-addon-types.js — TYPED SYSTEM-COMPONENT shapes add-on for the draw.io-style
 * freeform editor. Browser JS only (var/function, no import/export, no frameworks).
 *
 * CONTRACT
 * --------
 * Registers exactly one capability: window.DWAddon.types. It is a PURE library —
 * it does NOT touch the DOM, the runtime's model/sel/render, or window.__dw. The
 * integrator (drawio-runtime.js / drawio.mjs) reads DWAddon.types.* and wires the
 * features in. Self-contained: the icon symbol markup, the two theme color maps,
 * and the COERCE table are COPIED inline here (ported verbatim from arch-render.mjs
 * ICON_DEFS lines 16-22 and geometry.mjs lines 103-121); nothing is imported.
 *
 * The 7 arch types (canonical order):
 *   frontend, backend, database, cloud, security, messagebus, external
 * Each typed freeform shape has s.type === 'comp:<archType>' and mirrors the bare
 * type onto s.archType so it round-trips even if s.type is later edited.
 *
 * INTEGRATOR WIRING (what the runtime must do with this add-on):
 *   1. Inject DWAddon.types.iconDefs once into the runtime's <svg> <defs> so the
 *      #ai-* symbols resolve for <use> references.
 *   2. Merge DWAddon.types.list into the palette SHAPES array (each entry already
 *      has {type,name,glyph,...}) and merge DWAddon.types.defForType into the DEF
 *      size table.
 *   3. Palette buttons for typed shapes use DWAddon.types.paletteIconSvg(type)
 *      (inline <svg><use/></svg>) instead of the .g unicode-char span, because the
 *      glyphs are SVG symbols, not font characters.
 *   4. In shapeSvg(): when DWAddon.types.isType(s.type), delegate the BODY to
 *      DWAddon.types.svgBody(s, selected, esc) and SKIP the runtime's generic
 *      centered-label append — svgBody draws its own left-aligned chip+label. The
 *      runtime still adds the wrapping <g data-shape>/rotation/handles itself.
 *
 * API (window.DWAddon.types):
 *   .list          Array<{type,name,archType,glyph,def:[w,h]}> in canonical order
 *   .iconDefs      String: the 7 verbatim <symbol id="ai-..">..</symbol> markup
 *   .defForType    Object map {'comp:frontend':[150,60], ...} (derived from list)
 *   .isType(type)  -> true if type is one of the 7 'comp:*' types
 *   .archTypeOf(s) -> bare arch type for a shape (archType || slice / COERCE)
 *   .componentFill Object map {frontend:'c-frontend', ...} (theme fill classes)
 *   .componentText Object map {frontend:'t-frontend', ...} (theme accent classes)
 *   .svgBody(s, selected, esc) -> SVG body string (rect + icon chip + label[s])
 *   .paletteIconSvg(type)      -> inline <svg><use/></svg> string for palette button
 */
window.DWAddon = window.DWAddon || {};

(function () {
  'use strict';

  // --- icon symbol markup -----------------------------------------------------
  // Copied VERBATIM from renderers/architecture/arch-render.mjs ICON_DEFS
  // (lines 16-22). A single string the integrator injects into the runtime <defs>.
  var ICON_DEFS = '        <symbol id="ai-frontend" viewBox="0 0 12 12"><path d="M1 1.5h10v6.5H1z M4.5 9.5h3V11h-3z"/></symbol>\n'
    + '        <symbol id="ai-backend" viewBox="0 0 12 12"><path fill-rule="evenodd" d="M5 1h2l.3 1.4 1.2.5 1.2-.8 1.4 1.4-.8 1.2.5 1.2L12 6.2V7l-1.4.3-.5 1.2.8 1.2-1.4 1.4-1.2-.8-1.2.5L7 12H5l-.3-1.4-1.2-.5-1.2.8L.9 9.5l.8-1.2-.5-1.2L0 6.8V6l1.4-.3.5-1.2-.8-1.2L2.5 1.9l1.2.8 1.2-.5L5 1zm1 3.4A1.6 1.6 0 1 0 6 7.6 1.6 1.6 0 0 0 6 4.4z"/></symbol>\n'
    + '        <symbol id="ai-database" viewBox="0 0 12 12"><path d="M6 .8c2.6 0 4.6.8 4.6 1.9v6.6c0 1.1-2 1.9-4.6 1.9s-4.6-.8-4.6-1.9V2.7C1.4 1.6 3.4.8 6 .8zm4.6 4c-.8.7-2.6 1.1-4.6 1.1S2.2 5.5 1.4 4.8"/></symbol>\n'
    + '        <symbol id="ai-security" viewBox="0 0 12 12"><path d="M6 .6 10.8 2.5v3.8c0 2.7-2.6 4.5-4.8 5.1C3.8 10.8 1.2 9 1.2 6.3V2.5z"/></symbol>\n'
    + '        <symbol id="ai-messagebus" viewBox="0 0 12 12"><path d="M.8 3.4h5.4V1.2L10.8 5 6.2 8.8V6.6H.8z M2 9.6h7v1.2H2z"/></symbol>\n'
    + '        <symbol id="ai-cloud" viewBox="0 0 12 12"><path d="M3.4 9.8a2.6 2.6 0 0 1-.3-5.2 3.2 3.2 0 0 1 6.2-.6 2.4 2.4 0 0 1-.4 4.8z"/></symbol>\n'
    + '        <symbol id="ai-external" viewBox="0 0 12 12"><path d="M6 1.2a2.3 2.3 0 1 1 0 4.6 2.3 2.3 0 0 1 0-4.6zM1.4 11c0-2.5 2.1-4 4.6-4s4.6 1.5 4.6 4z"/></symbol>';

  // --- theme color maps -------------------------------------------------------
  // Copied VERBATIM from renderers/shared/geometry.mjs lines 103-121.
  // Keys are bare arch types; values are theme-aware CSS classes defined in
  // assets/template.html (the shell drawio.mjs renders into).
  var componentFill = {
    frontend: 'c-frontend',
    backend: 'c-backend',
    database: 'c-database',
    cloud: 'c-cloud',
    security: 'c-security',
    messagebus: 'c-messagebus',
    external: 'c-external'
  };

  var componentText = {
    frontend: 't-frontend',
    backend: 't-backend',
    database: 't-database',
    cloud: 't-cloud',
    security: 't-security',
    messagebus: 't-messagebus',
    external: 't-external'
  };

  // --- DEFSIZE per arch type (from the contract) ------------------------------
  // Slightly wider than auto-layout's minW/minH (130/60) to fit the 29px icon
  // inset + label.
  var DEFSIZE = {
    frontend: [150, 60],
    backend: [150, 60],
    database: [120, 70],
    cloud: [140, 70],
    security: [150, 60],
    messagebus: [150, 60],
    external: [140, 60]
  };

  // --- palette labels per arch type -------------------------------------------
  var TYPE_NAMES = {
    frontend: 'Frontend',
    backend: 'Backend',
    database: 'Database',
    cloud: 'Cloud',
    security: 'Security',
    messagebus: 'Message Bus',
    external: 'External'
  };

  // canonical order
  var ORDER = ['frontend', 'backend', 'database', 'cloud', 'security', 'messagebus', 'external'];

  // --- COERCE: freeform primitive type -> nearest arch type -------------------
  // Per the contract: cylinder->database, cloud->cloud, actor->external,
  // hexagon->messagebus, note->external, everything else->backend.
  var COERCE = {
    cylinder: 'database',
    cloud: 'cloud',
    actor: 'external',
    hexagon: 'messagebus',
    note: 'external'
  };
  function coerce(freeformType) {
    if (Object.prototype.hasOwnProperty.call(COERCE, freeformType)) return COERCE[freeformType];
    return 'backend';
  }

  // --- list: palette/registry entries in canonical order ----------------------
  var list = ORDER.map(function (at) {
    return {
      type: 'comp:' + at,
      name: TYPE_NAMES[at],
      archType: at,
      glyph: 'ai-' + at,
      def: [DEFSIZE[at][0], DEFSIZE[at][1]]
    };
  });

  // --- isType: is this one of the 7 'comp:*' typed shapes? --------------------
  function isType(type) {
    if (typeof type !== 'string' || type.indexOf('comp:') !== 0) return false;
    var at = type.slice(5);
    return ORDER.indexOf(at) !== -1;
  }

  // --- archTypeOf: bare arch type for a shape ---------------------------------
  // s.archType wins; else strip 'comp:' if it is a typed shape; else COERCE the
  // freeform primitive type to its nearest arch type.
  function archTypeOf(s) {
    if (!s) return 'backend';
    if (s.archType && ORDER.indexOf(s.archType) !== -1) return s.archType;
    if (isType(s.type)) return s.type.slice(5);
    return coerce(s.type);
  }

  // --- defForType: size map keyed by 'comp:*' (derived from list) -------------
  var defForType = {};
  list.forEach(function (e) { defForType[e.type] = [e.def[0], e.def[1]]; });

  // --- inline-style fallback (mirrors drawio-runtime.js styleAttr, 198-205) ---
  // When a typed shape carries an explicit user override (fill/stroke set via the
  // style panel) we emit inline style and drop the c-* fill class so the user's
  // color wins. lineWidth/dashed are always honored.
  function styleAttr(s) {
    var p = [];
    if (s.fill) p.push('fill:' + s.fill);
    if (s.stroke) p.push('stroke:' + s.stroke);
    if (s.lineWidth) p.push('stroke-width:' + s.lineWidth);
    if (s.dashed) p.push('stroke-dasharray:6,4');
    return p.length ? ' style="' + p.join(';') + '"' : '';
  }

  // --- svgBody: the BODY markup for a typed shape -----------------------------
  // Returns rect + icon chip + label[+sublabel]. NOT the wrapping <g> (the runtime
  // adds <g data-shape>/rotation/handles). Geometry mirrors arch-render.mjs rComp
  // (lines 135-143): left-aligned icon chip at x+11, label at x+30.
  // The integrator MUST skip the runtime's generic centered-label append for typed
  // shapes because this draws its own label.
  function svgBody(s, selected, esc) {
    var escFn = typeof esc === 'function' ? esc : function (t) {
      return String(t == null ? '' : t)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    };
    var x = s.x, y = s.y, w = s.w, h = s.h;
    var at = archTypeOf(s);
    var accent = componentText[at] || 't-muted';

    // Rect: user override (s.fill || s.stroke) -> inline style, drop c-* fill class.
    // Otherwise -> theme c-* fill class. Base class is always 'dw-shape' (+ ' sel').
    var overridden = !!(s.fill || s.stroke);
    var rectCls, rectStyle;
    if (overridden) {
      rectCls = 'dw-shape' + (selected ? ' sel' : '');
      rectStyle = styleAttr(s);
    } else {
      var fillCls = componentFill[at] || 'c-external';
      rectCls = fillCls + ' dw-shape' + (selected ? ' sel' : '');
      // Honor lineWidth (default 1.5) and dashed even without a color override.
      var lw = (s.lineWidth != null) ? s.lineWidth : 1.5;
      var sp = ['stroke-width:' + lw];
      if (s.dashed) sp.push('stroke-dasharray:6,4');
      rectStyle = ' style="' + sp.join(';') + '"';
    }

    var iconY = y + (h / 2 - 6);
    var labelY = (s.sublabel != null && s.sublabel !== '')
      ? y + h / 2 - 2
      : y + h / 2 + 4;

    var parts = [];
    parts.push('<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h
      + '" rx="8" class="' + rectCls + '"' + rectStyle + '/>');
    parts.push('<use href="#ai-' + at + '" x="' + (x + 11) + '" y="' + iconY
      + '" width="12" height="12" class="' + accent + '"/>');
    parts.push('<text x="' + (x + 30) + '" y="' + labelY
      + '" class="t-primary" font-size="12" font-weight="600">'
      + escFn(s.label != null ? s.label : '') + '</text>');
    if (s.sublabel != null && s.sublabel !== '') {
      parts.push('<text x="' + (x + 30) + '" y="' + (y + h / 2 + 12)
        + '" class="' + accent + '" font-size="9">' + escFn(s.sublabel) + '</text>');
    }
    return parts.join('');
  }

  // --- paletteIconSvg: tiny inline svg for palette buttons --------------------
  // The existing palette uses a .g span with a unicode char; typed buttons need
  // this inline svg because the glyphs are SVG <symbol>s, not font characters.
  function paletteIconSvg(type) {
    var at = isType(type) ? type.slice(5) : (ORDER.indexOf(type) !== -1 ? type : archTypeOf({ type: type }));
    return '<svg viewBox="0 0 12 12" width="15" height="15"><use href="#ai-' + at + '"/></svg>';
  }

  window.DWAddon.types = {
    list: list,
    iconDefs: ICON_DEFS,
    defForType: defForType,
    isType: isType,
    archTypeOf: archTypeOf,
    componentFill: componentFill,
    componentText: componentText,
    svgBody: svgBody,
    paletteIconSvg: paletteIconSvg
  };
})();
