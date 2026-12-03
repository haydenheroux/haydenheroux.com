#!/usr/bin/env node
/**
 * Re-highlight Hugo's chroma-generated code blocks with tree-sitter.
 *
 * Usage: node tools/treesitter-highlight.mjs [public-dir]   (default: public)
 *
 * Runs after `hugo` and rewrites every
 *   <div class="highlight"><pre class="chroma"><code class="language-LANG">…</code></pre></div>
 * into the same markup with tree-sitter captures, wrapped in
 * <span class="ts-…"> spans. Blocks whose language has no grammar here are
 * left alone, so chroma remains the fallback.
 *
 * Adding a language: drop its `highlights.scm` into tools/queries/<lang>/
 * (lang = the tree-sitter-wasms file name, e.g. `java`, `cpp`, `c_sharp`).
 * Nothing else needs editing: grammars are resolved from
 * node_modules/tree-sitter-wasms/out/tree-sitter-<lang>.wasm.
 *
 * web-tree-sitter is pinned to 0.24.x because tree-sitter-wasms ships ABI 14
 * parsers, which 0.25+ refuses to load.
 */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Parser from 'web-tree-sitter';

const require = createRequire(import.meta.url);

const publicDir = path.resolve(process.argv[2] ?? 'public');
const queryDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'queries');
const wasmDir = path.join(
  path.dirname(require.resolve('tree-sitter-wasms/package.json')),
  'out',
);

/** Fence names that differ from the tree-sitter grammar name. */
const ALIASES = {
  'c#': 'c_sharp',
  'c++': 'cpp',
  cs: 'c_sharp',
  console: 'bash',
  h: 'c',
  js: 'javascript',
  shell: 'bash',
  sh: 'bash',
  ts: 'typescript',
  yml: 'yaml',
};

/**
 * Capture name -> CSS class suffix, per catppuccin/nvim's treesitter mapping.
 * Looked up most-specific first, so `function.method` falls back to `function`.
 */
const STYLES = {
  attribute: 'attribute',
  boolean: 'number',
  character: 'string',
  comment: 'comment',
  constant: 'constant',
  constructor: 'constructor',
  error: 'error',
  escape: 'escape',
  field: 'member',
  function: 'function',
  'function.builtin': 'builtin',
  'function.macro': 'macro',
  keyword: 'keyword',
  label: 'label',
  module: 'module',
  namespace: 'module',
  number: 'number',
  operator: 'operator',
  parameter: 'parameter',
  preproc: 'preproc',
  property: 'member',
  punctuation: 'punctuation',
  special: 'escape',
  string: 'string',
  'string.escape': 'escape',
  'string.special': 'escape',
  tag: 'tag',
  'tag.attribute': 'attribute',
  'tag.delimiter': 'punctuation',
  type: 'type',
  'type.builtin': 'type',
  variable: 'variable',
  'variable.builtin': 'variable-builtin',
  'variable.member': 'member',
  'variable.parameter': 'parameter',
};

const UNKNOWN = null;
const cssClassCache = new Map();

function cssClass(capture) {
  if (!cssClassCache.has(capture)) {
    const parts = capture.split('.');
    let found = UNKNOWN;
    for (let n = parts.length; n > 0 && found === UNKNOWN; n -= 1) {
      const style = STYLES[parts.slice(0, n).join('.')];
      if (style) found = `ts-${style}`;
    }
    cssClassCache.set(capture, found);
  }
  return cssClassCache.get(capture);
}

/** lang -> Query, or null when this build has no grammar/query for it. */
const queries = new Map();
let parser;

async function loadQuery(lang) {
  try {
    const wasm = path.join(wasmDir, `tree-sitter-${lang}.wasm`);
    const language = await Parser.Language.load(wasm);
    const source = readFileSync(path.join(queryDir, lang, 'highlights.scm'), 'utf8');
    return { language, query: language.query(source) };
  } catch {
    return null;
  }
}

const ENTITIES = { amp: '&', apos: "'", gt: '>', lt: '<', nbsp: '\u00a0', quot: '"' };

function unescapeHtml(html) {
  return html.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (entity, body) => {
    if (body[0] === '#') {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
    }
    return ENTITIES[body.toLowerCase()] ?? entity;
  });
}

function escapeHtml(text) {
  return text.replace(/[&<>]/g, (char) => `&#${char.charCodeAt(0)};`);
}

/**
 * Flatten tree-sitter's captures into a nested span list: for identical ranges
 * the pattern listed later in the query file wins (tree-sitter's own rule), and
 * partial overlaps are trimmed so that the result nests cleanly.
 */
function collectCaptures(root, query) {
  const byRange = new Map();
  for (const match of query.matches(root)) {
    for (const capture of match.captures) {
      const { startIndex: start, endIndex: end } = capture.node;
      if (start === end) continue;
      const previous = byRange.get(`${start}:${end}`);
      if (!previous || match.pattern >= previous.pattern) {
        byRange.set(`${start}:${end}`, {
          start,
          end,
          name: capture.name,
          pattern: match.pattern,
        });
      }
    }
  }

  const ordered = [...byRange.values()].sort(
    (a, b) => a.start - b.start || b.end - a.end,
  );

  const spans = [];
  const open = [];
  for (const span of ordered) {
    while (open.length > 0 && open[open.length - 1].end <= span.start) open.pop();
    const parent = open[open.length - 1];
    if (parent) {
      if (span.end > parent.end) span.end = parent.end;
      if (span.end <= span.start) continue;
    }
    open.push(span);
    spans.push(span);
  }
  return spans;
}

function render(text, spans) {
  let index = 0;
  let cursor = 0;

  const build = (output, limit) => {
    while (index < spans.length && spans[index].start < limit) {
      const span = spans[index];
      index += 1;
      output.push(escapeHtml(text.slice(cursor, span.start)));
      cursor = span.start;
      const cls = cssClass(span.name);
      if (cls === UNKNOWN) {
        build(output, span.end);
      } else {
        const inner = [];
        build(inner, span.end);
        output.push(`<span class="${cls}">`, ...inner, '</span>');
      }
      cursor = span.end;
    }
    output.push(escapeHtml(text.slice(cursor, limit)));
  };

  const parts = [];
  build(parts, text.length);
  return parts.join('');
}

function highlight(source, lang) {
  const grammar = queries.get(lang);
  if (!grammar) return null;
  parser.setLanguage(grammar.language);
  const root = parser.parse(source).rootNode;
  return render(source, collectCaptures(root, grammar.query));
}

const BLOCK =
  /<div class="?highlight"?><pre\b([^>]*)>(?:<code\b([^>]*)>)?([\s\S]*?)<\/code><\/pre><\/div>/g;
const LANGUAGE = /class=["']?language-([\w+#.-]+)/;
const CHROMA = /class=("|')?chroma/;

/** Blocks are rewritten only once, so a second run is a no-op. */
const stats = { rewritten: 0, left: 0 };

function rewrite(html) {
  return html.replace(BLOCK, (match, preAttrs, attrs = '', body) => {
    if (!CHROMA.test(preAttrs)) return match; // already highlighted
    const lang = LANGUAGE.exec(attrs)?.[1];
    const treeLang = lang && (ALIASES[lang] ?? lang);
    const source = unescapeHtml(body.replace(/<[^>]*>/g, '')).replace(/\n$/, '');
    const highlighted = queries.get(treeLang) && highlight(source, treeLang);
    if (!highlighted) {
      stats.left += 1;
      return match; // leave chroma's output alone
    }
    stats.rewritten += 1;
    return (
      `<div class="highlight"><pre tabindex="0" class="ts">` +
      `<code class="language-${lang}" data-lang="${lang}">${highlighted}</code></pre></div>`
    );
  });
}

function* pages(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* pages(file);
    else if (entry.name.endsWith('.html')) yield file;
  }
}

await Parser.init();
parser = new Parser();

const files = [...pages(publicDir)];
const contents = new Map(files.map((file) => [file, readFileSync(file, 'utf8')]));

const langs = new Set();
for (const html of contents.values()) {
  for (const match of html.matchAll(BLOCK)) {
    if (!CHROMA.test(match[1] ?? '')) continue;
    const lang = LANGUAGE.exec(match[2] ?? '')?.[1];
    if (lang) langs.add(ALIASES[lang] ?? lang);
  }
}
await Promise.all(
  [...langs].map(async (lang) => queries.set(lang, await loadQuery(lang))),
);

for (const [file, before] of contents) {
  const after = rewrite(before);
  if (after !== before) writeFileSync(file, after);
}

const unsupported = [...langs].filter((lang) => !queries.get(lang));
console.log(
  `tree-sitter: highlighted ${stats.rewritten} code block(s) across ${files.length} page(s)` +
    (stats.left > 0 ? `, ${stats.left} left to chroma` : '') +
    (unsupported.length > 0 ? ` (no grammar for: ${unsupported.join(', ')})` : ''),
);
// A block that Hugo saw but we could not rewrite means the markup changed.
if (stats.rewritten === 0 && stats.left > 0) process.exitCode = 1;
