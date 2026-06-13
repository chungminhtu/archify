// Live split-pane editor block for .seq diagrams (Phase 2 + drag-reorder).
//
// Emits a <script> that prepends the SHARED engine (seq-core.mjs, stripped of
// `export`) and the browser glue (seq-editor-runtime.js), so the live diagram
// uses the EXACT same parse/layout/render as the CLI. Both sources are passed in
// as raw text and INTERPOLATED — never written literally inside this template —
// so regex backslashes (\\s, \\b, …) survive intact.
//
// seqEditorBlock(text, coreSource, runtimeSource) -> string for the SVG slot.

export function seqEditorBlock(text, coreSource, runtimeSource) {
  const core = String(coreSource).replace(/^export\s+/gm, ''); // make exports plain decls
  const runtime = String(runtimeSource);
  const initial = JSON.stringify(text);
  return `
      <script>
      (function () {
${core}
        var initial = ${initial};
${runtime}
      })();
      </script>`;
}
