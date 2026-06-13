// Brand-logo resolution for architecture components.
//
// Components may name a logo explicitly (`icon: postgresql` — any
// simple-icons slug) or get one auto-guessed from their label; components
// without a match keep the per-type glyph. Logos come from the `simple-icons`
// npm package (3400+ single-path SVGs) and are inlined as <symbol> defs, so
// the generated HTML stays self-contained — no icon CDN at view time.

import { asArray } from '../shared/geometry.mjs';

let cache = null;
async function simpleIcons() {
  if (cache !== null) return cache;
  try {
    cache = await import('simple-icons');
  } catch {
    cache = false; // not installed — type glyphs only
  }
  return cache;
}

// simple-icons slug rules: lowercase, '.' -> 'dot', '+' -> 'plus', '&' -> 'and'.
function slugify(text) {
  return String(text).toLowerCase()
    .replace(/\./g, 'dot')
    .replace(/\+/g, 'plus')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]/g, '');
}
function keyFor(slug) {
  return `si${slug.charAt(0).toUpperCase()}${slug.slice(1)}`;
}

// Product names whose simple-icons slug is not the obvious word.
const ALIASES = {
  kafka: 'apachekafka',
  nextjs: 'nextdotjs',
  avro: 'apacheavro',
  cassandra: 'apachecassandra',
  airflow: 'apacheairflow',
  golang: 'go',
  k8s: 'kubernetes',
  postgres: 'postgresql',
};

function lookup(si, slug) {
  if (!slug) return null;
  const aliased = ALIASES[slug] || slug;
  const icon = si[keyFor(aliased)];
  return icon ? { slug: aliased, path: icon.path } : null;
}

// Guess candidates from the label: the full label, then each word —
// "PostgreSQL 17" -> postgresql17, postgresql, 17.
function guesses(label) {
  const out = [slugify(label)];
  for (const word of String(label).split(/[\s/·+-]+/)) {
    const s = slugify(word);
    if (s.length >= 2) out.push(s);
  }
  return out;
}

// Returns { defs, hrefById } — symbol definitions to inject once, and a map
// of component id -> symbol href for every component that resolved a logo.
export async function resolveLogos(components) {
  const si = await simpleIcons();
  const hrefById = new Map();
  if (!si) return { defs: '', hrefById };
  const used = new Map(); // slug -> path
  for (const c of asArray(components)) {
    let hit = null;
    if (c.icon) {
      hit = lookup(si, slugify(c.icon));
      if (!hit) console.warn(`archify: icon "${c.icon}" not found in simple-icons — falling back to the ${c.type} glyph.`);
    } else {
      for (const g of guesses(c.label)) {
        hit = lookup(si, g);
        if (hit) break;
      }
    }
    if (!hit) continue;
    used.set(hit.slug, hit.path);
    hrefById.set(c.id, `#li-${hit.slug}`);
  }
  const defs = [...used.entries()].map(([slug, path]) =>
    `        <symbol id="li-${slug}" viewBox="0 0 24 24"><path d="${path}"/></symbol>`).join('\n');
  return { defs, hrefById };
}
