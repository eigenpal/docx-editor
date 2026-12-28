// A clean lint run cannot detect a missing rule. Run Bun on a fixture for each
// banned pattern and check the exact findings against the repository configuration.

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';

const root = join(import.meta.dir, '..', '..');
let workspace = '';

const SINKS = [
  "el.innerHTML = '<b>x</b>';",
  "el.outerHTML = '<b>x</b>';",
  "el.insertAdjacentHTML('beforeend', '<b>x</b>');",
  "document.write('<b>x</b>');",
  "popup.document.write('<b>x</b>');",
  'export const slide = `@keyframes slideIn { from { opacity: 0 } }`;',
  "export const fade = '@keyframes fadeOut { }';",
].join('\n');
const ALLOWED = [
  'export const ok = `@keyframes docx-fade { }`;',
  "export const ok2 = '@-webkit-keyframes hf-pulse { }';",
  'el.textContent = "x";',
].join('\n');
const SPREADS = [
  'f(...items);',
  'export const s = new Set(...items);',
  'out.push(...items);',
  'out.splice(0, 0, ...items);',
  'Math.max(...items);',
].join('\n');
// Lines 1-4 declare; lines 5-10 are banned; lines 11-14 are allowed.
const COMPAT_MODE = [
  'declare const deps: { compatibilityMode?: number };',
  'declare const compatibilityMode: number | undefined;',
  'declare const mode: number;',
  'declare const legacy: number[];',
  'export const a = compatibilityMode !== undefined && compatibilityMode >= 15;',
  'export const b = (deps.compatibilityMode ?? 0) >= 15;',
  'export const c = 14 === mode;',
  'export const d = [11, 12, 14].includes(mode);',
  'export const e = deps.compatibilityMode !== 14;',
  'switch (compatibilityMode) { default: }',
  'export const ok = compatibilityMode === undefined;',
  'export const ok2 = deps.compatibilityMode;',
  'export const ok3 = mode === undefined || legacy.length > 0;',
].join('\n');
// Lines 1-3 declare; lines 4-9 are banned; lines 10-12 are allowed.
const HOST_REALM = [
  'declare const node: Node;',
  'declare const ev: Event;',
  'declare const view: Window & typeof globalThis;',
  'export const a = document.activeElement;',
  'export const b = window.innerWidth;',
  'setTimeout(() => {}, 0);',
  'export const c = node instanceof HTMLElement;',
  'export const d = ev instanceof KeyboardEvent;',
  'export const e = node instanceof view.Element;',
  'export const ok = globalThis.setTimeout;',
  'export const ok2 = node.ownerDocument?.defaultView;',
  'export const ok3 = node instanceof Map;',
].join('\n');
const PRELUDE = [
  'declare const el: HTMLElement;',
  'declare const popup: Window;',
  'declare const items: number[];',
  'declare const out: number[];',
  'declare function f(...a: number[]): void;',
].join('\n');

const BODY_ORDER = [
  "import { documentOrder as body } from '../layout/document-order.ts';",
  "import { documentOrder } from '@docx-editor.dev/core/layout';",
  'const ids = body(layout);',
  'export const a = ids.indexOf(id);',
  'export const b = () => ids.includes(id);',
  'export const c = documentOrder(layout).indexOf(id);',
  'export const offset = ids.indexOf(id, 1);',
  'export const sliced = ids.slice(1).includes(id);',
  'export const local = (ids: string[]) => ids.indexOf(id);',
  'export const other = (body: Function) => body(layout).includes(id);',
  'export const indexed = indexPositions(ids).has(id);',
  "import * as layoutAPI from '../layout/index.js';",
  "export const member = layoutAPI.documentOrder(layout)['indexOf'](id);",
  'export const dynamic = ids[method](id);',
  'export const unrelated = layoutAPI.everyStoryOrder(layout).includes(id);',
  'export const sameName = (layoutAPI: object) => layoutAPI.documentOrder(layout).includes(id);',
  'export const spread = ids.indexOf(...args);',
  'export const nonNull = ids!.indexOf(id);',
  'export const asserted = (body(layout) as readonly string[]).includes(id);',
  'const checked = body(layout) satisfies readonly string[];',
  'export const match = checked.indexOf(id);',
  'export const cast = (<readonly string[]>layoutAPI!.documentOrder!(layout)).includes!(id);',
  'export const shifted = checked!.indexOf(id, 1);',
  'export const otherOrder = (ids.slice(1) as string[]).includes(id);',
].join('\n');

// Lines 4-12 fail with a ReferenceError in a Next.js 16.5.3 Turbopack build; lines 13-22 work.
const RETURNING_LOOPS = [
  "import { up, STEP, type N } from './tree.ts';",
  "import * as tree from './tree.ts';",
  'const local = (n: any) => up(n);',
  'export function a(n: any) { for (; n; n = up(n)) { if (!n.p) continue; return n; } }',
  'export function b(n: any) { for (; n; n = tree.up(n)) { if (!n.p) continue; return n; } }',
  'export function c(l: any) { for (let i = 0; i < 9; i += STEP) { if (!l[i]) continue; return i; } }',
  'export function d(n: any) { for (; n; n = [n].map((x) => up(x))[0]) { if (!n.p) continue; return n; } }',
  'export function e(n: any) { do { if (!n.p) { n = n.n; continue; } return n; } while (up(n)); }',
  'export function f(n: any) { for (; n; n = up(n)) { if (!n.p) continue; if (n.q) return 1; else return n; } }',
  'export function g(n: any) { for (; n; n = up(n)) { if (!n.p) continue; if (n.q) break; return n; } }',
  'export function h(n: any) { for (; n; n = up(n)) { try { if (!n.p) continue; } catch {} return n; } }',
  'export function i(n: any) { for (; n; n = up(n)) { if (!n.p) continue; try { up(n); } finally { return n; } } }',
  'export function j(n: any) { for (; n; n = up(n)) { if (n.p) { return n; } } }',
  'export function k(n: any) { for (; n; n = up(n)) { if (!n.p) continue; else return n; } }',
  'export function l(n: any) { for (; n; n = up(n)) { if (!n.p) continue; throw n; } }',
  'export function m(n: any) { let r; for (; n; n = up(n)) { if (!n.p) continue; r = n; break; } return r; }',
  'export function o(n: any) { for (; n; n = local(n)) { if (!n.p) continue; return n; } }',
  'export function p(n: any) { while (n) { if (!n.p) { n = up(n); continue; } return n; } }',
  'export function q(n: any) { for (; n; n = up(n)) { if (!n.p) continue; try { return n; } catch { return 1; } } }',
  'export function r(n: any, up: any) { for (; n; n = up(n)) { if (!n.p) continue; return n; } }',
  'export function s(n: any) { for (; n; n = local(n) as N) { if (!n.p) continue; return n; } }',
  'export function t(n: any) { for (; n; n = local(n) as tree.N) { if (!n.p) continue; return n; } }',
].join('\n');

// Generate consumers from the public declarations independently of the lint
// rule. A new list query must get the same warning as the existing lists.
function listQueryCalls() {
  const report = readFileSync(
    join(root, 'docs/api/docx-editor-core/contracts-editor.api.md'),
    'utf8'
  );
  const declarations = report.split('```ts\n')[1]?.split('```')[0];
  if (!declarations) throw new Error('Missing editor API declarations');
  const source = ts.createSourceFile('editor.d.ts', declarations, ts.ScriptTarget.Latest);
  const calls: string[] = [];
  for (const def of source.statements) {
    if (!ts.isInterfaceDeclaration(def) || !def.name.text.endsWith('QueryResults')) continue;
    for (const member of def.members) {
      if (!ts.isPropertySignature(member) || !member.type || !ts.isIdentifier(member.name))
        continue;
      const type = ts.isTypeOperatorNode(member.type) ? member.type.type : member.type;
      if (ts.isArrayTypeNode(type))
        calls.push(
          `editor.on('selectionChange', () => editor.query({type: '${member.name.text}'}));`
        );
    }
  }
  if (!calls.length) throw new Error('Missing editor list queries in the API report');
  return calls;
}

const LIST_QUERIES = listQueryCalls();
const SELECTION_READS = [
  "editor.on('selectionChange', () => editor.query({type: 'bookmarks'}));",
  "useEditorEvent('selectionChange', function () { return session.paragraphIdsIn(scope); });",
  "const sync = () => editor?.query({type: 'paragraphs'});",
  "editor.on('selectionChange', sync);",
  "editor.on('selectionChange', refresh);",
  'function refresh() { surface.bookmarkEditing.list(); }',
  "editor.on('selectionChange', () => editor.query({type: 'selection'}));",
  "editor.on('change', () => editor.query({type: 'bookmarks'}));",
  "editor.on('selectionChange', () => onClick(() => session.paragraphIds()));",
  "editor.on('selectionChange', () => menu.list());",
  'function unrelated() { const sync = () => session.storyParts(); return sync; }',
  "editor.on('selectionChange', () => editor.query(opts));",
  "editor.on('selectionChange', () => service[query]({type: 'bookmarks'}));",
  "editor[on]('selectionChange', () => session.paragraphIds());",
  "editor.on('selectionChange', () => editor.query({[type]: 'bookmarks'}));",
  "editor.on('selectionChange', () => session.paragraphIds());",
  "editor['on']('selectionChange', () => session['storyParts']());",
  "useEditorState(() => editorRef.value?.query({type:'bookmarks'}));",
  'const select = useCallback(() => editor?.getParagraphs(), [editor]);',
  'useEditorState(select, equal);',
  'useEditorState(React.useCallback(() => editor.findMatches(query), [query]));',
  'function rows() { return editor.getReviewItems(); }',
  "editor.on('selectionChange', () => rows());",
  'useEditorState(s => s.page, () => editor.getComments());',
  'const handleClick = useCallback(() => editor.getOutline(), [editor]);',
  'onClick(handleClick);',
  'useEditorState(() => editor.getParagraphText(id));',
  'useEditorState(() => editor.getAvailableFonts());',
  'function delayed() { return editor.getTrackedChanges(); }',
  'useEditorState(() => onClick(() => delayed()));',
  'function recurse() { return recurse() || editor.getComments(); }',
  'function panel() { const rows = () => editor.getDocumentFonts(); return rows(); }',
  'useEditorState(() => editor.getPageGeometry());',
  "editor.on('selectionChange', () => editor['getComments']());",
  'function inspectRows() { return editor.getParagraphs(); }',
  'const selectRows = useCallback(inspectRows, [editor]);',
  'useEditorState(selectRows);',
  'const inspectPages = () => editor.getPageGeometry();',
  'const update = React.useCallback(inspectPages, [editor]);',
  "useEditorEvent('selectionChange', update);",
  'function inspectOutline() { return editor.getOutline(); }',
  'useEditorState(useCallback(inspectOutline, [editor]));',
  'function unused() { return editor.getReviewItems(); }',
  'const button = useCallback(unused, [editor]); onClick(button);',
  'const cycle = useCallback(cycle, [editor]);',
].join('\n');

const FILES: Record<string, string> = {
  'packages/core/src/editor/lists.ts': LIST_QUERIES.join('\n'),
  'packages/core/src/editor/consumer.ts': SELECTION_READS,
  'packages/react/src/consumer.tsx': SELECTION_READS,
  'packages/vue/src/consumer.ts': SELECTION_READS,
  'packages/vue/src/__tests__/consumer.test.ts': SELECTION_READS,
  'packages/core/src/editor/order.ts': BODY_ORDER,
  'packages/core/src/layout/__tests__/order.test.ts': BODY_ORDER,
  'packages/core/src/editor/unrelated.ts': BODY_ORDER.replace(
    /from '[^']+';/g,
    "from './other.ts';"
  ),
  // An engine lane: every sink, every spread except the grandfathered ones.
  'packages/core/src/store/sample.ts': `${PRELUDE}\n${SINKS}\n${ALLOWED}\n${SPREADS}\n`,
  // Tests in the engine are exempt from the sink, keyframes, and spread rules.
  'packages/core/src/store/__tests__/sample.test.ts': `${PRELUDE}\n${SINKS}\n${SPREADS}\n`,
  // Outside the engine lanes, spreads are allowed.
  'packages/core/src/editor/sample.ts': `${PRELUDE}\n${SPREADS}\n`,
  // Adapters check their tests for sinks too (parity with the ESLint configuration).
  'packages/react/src/__tests__/sample.test.ts': `${PRELUDE}\n${SINKS}\n`,
  'packages/react/src/sample.ts': [
    "import { ref } from 'vue';",
    "export const load = () => import('@docx-editor.dev/vue');",
    'export { ref };',
    "export * from 'vue/server-renderer';",
    '',
  ].join('\n'),
  'packages/vue/src/sample.ts': [
    "import { useState } from 'react';",
    "import { createRoot } from 'react-dom/client';",
    "export const load = () => import('react-dom/client');",
    'export { useState, createRoot };',
    "export { jsx } from 'react/jsx-runtime';",
    "import { useId as id } from 'vue';",
    "import { ref } from 'vue';",
    '',
  ].join('\n'),
  'packages/pro/src/vue/sample.ts': [
    "import { useState } from '@docx-editor.dev/react';",
    'export { useState };',
    "export { jsx } from 'react/jsx-runtime';",
    "import { useId } from 'vue';",
    '',
  ].join('\n'),
  'packages/editor-api/src/sample.ts': [
    "import { ref } from 'vue';",
    "import { useState } from 'react';",
    "export const load = () => import('vue');",
    'export { ref, useState };',
    "export { renderToString } from 'vue/server-renderer';",
    "export { jsx } from 'react/jsx-runtime';",
    '',
  ].join('\n'),
  // Vue adapter tests are checked for sinks too.
  'packages/vue/src/__tests__/sample.test.ts': `${PRELUDE}\n${SINKS}\n`,
  // A single-file component: the JavaScript plugin runs on its script block.
  'packages/vue/src/Sample.vue': [
    '<template><div /></template>',
    '<script setup lang="ts">',
    "document.body.innerHTML = '<b>x</b>';",
    '</script>',
    '',
  ].join('\n'),
  // In the engine lanes only `__tests__` is exempt, so a test beside the source is checked.
  'packages/core/src/store/beside.test.ts': `${PRELUDE}\n${SINKS}\n`,
  // Only root-level `*.config.ts` files are ignored.
  'packages/core/src/editor/tailwind.config.ts': `${PRELUDE}\nel.innerHTML = '<b>x</b>';\n`,
  // Library code branches on the compatibility mode only through named rules; the
  // compatibility module and tests may compare numbers.
  'packages/core/src/layout/compat-sample.ts': `${COMPAT_MODE}\n`,
  'packages/core/src/layout/compatibility/sample.ts': `${COMPAT_MODE}\n`,
  'packages/core/src/layout/__tests__/compat-sample.test.ts': `${COMPAT_MODE}\n`,
  'packages/react/src/compat-sample.ts': `${COMPAT_MODE}\n`,
  // Vue chrome passes component children as function slots. Lines 4 and 5 are banned; the
  // rest are allowed: a function slot, an intrinsic element, a raw-children built-in, and a
  // self-closing component.
  'packages/vue/src/slots-sample.tsx': [
    'declare const Row: unknown;',
    'declare const parts: { Item: unknown };',
    'declare const Teleport: unknown;',
    'export const a = <Row>text</Row>;',
    'export const b = <parts.Item>{[1, 2]}</parts.Item>;',
    'export const ok = <Row>{{ default: () => "text" }}</Row>;',
    'export const ok2 = <div>text</div>;',
    'export const ok3 = <Teleport to="body"><div /></Teleport>;',
    'export const ok4 = <Row />;',
    '',
  ].join('\n'),
  // The rule is scoped to Vue sources; React passes children as props.
  'packages/react/src/slots-sample.tsx': [
    'declare const Row: unknown;',
    'export const a = <Row>text</Row>;',
    '',
  ].join('\n'),
  // Editor DOM code reads the window it is mounted in, never the script's globals; tests may.
  'packages/core/src/editor/realm-sample.ts': `${HOST_REALM}\n`,
  'packages/vue/src/realm-sample.ts': `${HOST_REALM}\n`,
  'packages/react/src/__tests__/realm-sample.test.ts': `${HOST_REALM}\n`,
  // The engine lanes are DOM-free and out of the rule's scope.
  'packages/core/src/layout/realm-sample.ts': `${HOST_REALM}\n`,
  // Published code avoids a loop shape that Turbopack breaks; tests are not published.
  'packages/core/src/editor/loops.ts': RETURNING_LOOPS,
  'packages/pro/src/loops.ts': RETURNING_LOOPS,
  'packages/core/src/editor/__tests__/loops.test.ts': RETURNING_LOOPS,
  // The global cap.
  'packages/core/src/layout/long.ts': Array.from(
    { length: 1001 },
    (_, i) => `export const x${i} = ${i};`
  )
    .join('\n')
    .concat('\n'),
};

/** The rules under test; everything else in the fixture is noise. */
const CHECKED =
  /^(docx\(|eslint\(no-restricted-imports\)|eslint\(no-restricted-globals\)|eslint\(max-lines\))/;

/** `file:line rule` for every finding of a checked rule, sorted. */
function reports(): string[] {
  const result = spawnSync(
    process.execPath,
    ['lint', '--no-script', '-f', 'json', '-c', join(workspace, '.oxlintrc.json'), 'packages'],
    { cwd: workspace, encoding: 'utf8' }
  );
  if (result.error) throw result.error;
  // Exit 1 is expected: the fixture has errors. Anything on stderr (a plugin that failed to
  // load, an invalid config) is the real failure, so report it rather than a diff.
  if (result.stderr.trim()) throw new Error(`bun lint failed:\n${result.stderr}`);
  expect(result.status).toBe(1);
  const { diagnostics } = JSON.parse(result.stdout) as {
    diagnostics: {
      code: string;
      severity: string;
      filename: string;
      labels: { span: { line: number } }[];
    }[];
  };
  for (const diagnostic of diagnostics) {
    if (
      ['docx(prefer-document-order-index)', 'docx(review-selection-read)'].includes(diagnostic.code)
    )
      expect(diagnostic.severity).toBe('warning');
  }
  // Bun reports a restricted import again where the binding is re-exported; compare
  // unique findings.
  const found = diagnostics
    .filter((d) => CHECKED.test(d.code ?? ''))
    .map((d) => `${d.filename}:${d.labels[0]?.span.line} ${d.code}`);
  return [...new Set(found)].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

beforeAll(() => {
  // Real path: override globs match paths relative to the config, and on macOS the temporary
  // directory is a symlink that Bun resolves, which would put every file outside them.
  workspace = realpathSync(mkdtempSync(join(tmpdir(), 'docx-oxlint-rules-')));
  // The real config, with its plugin path made absolute so it loads from the workspace.
  const parsed = ts.parseConfigFileTextToJson(
    '.oxlintrc.json',
    readFileSync(join(root, '.oxlintrc.json'), 'utf8')
  );
  if (parsed.error) {
    throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, '\n'));
  }
  const config = parsed.config as {
    jsPlugins: string[];
  };
  config.jsPlugins = config.jsPlugins.map((path) => join(root, path));
  writeFileSync(join(workspace, '.oxlintrc.json'), JSON.stringify(config));
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(join(workspace, dirname(path)), { recursive: true });
    writeFileSync(join(workspace, path), text);
  }
});

afterAll(() => rmSync(workspace, { recursive: true, force: true }));

test('every banned shape is reported where the configuration applies it, and nowhere else', () => {
  const sink = 'docx(no-html-sinks)';
  const keyframes = 'docx(no-global-keyframes)';
  const spread = 'docx(no-varargs-spread)';
  const restrictedImport = 'eslint(no-restricted-imports)';
  const rawMode = 'docx(no-raw-compatibility-mode)';
  const vueSlots = 'docx(vue-function-slots)';
  const realmLines = (file: string) => [
    `${file}:4 eslint(no-restricted-globals)`,
    `${file}:5 eslint(no-restricted-globals)`,
    `${file}:6 eslint(no-restricted-globals)`,
    `${file}:7 docx(no-cross-realm-instanceof)`,
    `${file}:8 docx(no-cross-realm-instanceof)`,
    `${file}:9 docx(no-cross-realm-instanceof)`,
  ];
  const rawModeLines = (file: string) =>
    [5, 6, 7, 8, 9, 10].map((line) => `${file}:${line} ${rawMode}`);
  const sinkLines = (file: string, first: number) => [
    `${file}:${first} ${sink}`,
    `${file}:${first + 1} ${sink}`,
    `${file}:${first + 2} ${sink}`,
    `${file}:${first + 3} ${sink}`,
    `${file}:${first + 4} ${sink}`,
    `${file}:${first + 5} ${keyframes}`,
    `${file}:${first + 6} ${keyframes}`,
  ];
  const store = 'packages/core/src/store/sample.ts';
  expect(reports()).toEqual(
    [
      ...LIST_QUERIES.map(
        (_, i) => `packages/core/src/editor/lists.ts:${i + 1} docx(review-selection-read)`
      ),
      ...['core/src/editor/consumer.ts', 'react/src/consumer.tsx', 'vue/src/consumer.ts'].flatMap(
        (file) =>
          [1, 2, 3, 6, 16, 17, 18, 19, 21, 22, 33, 34, 35, 38, 41].map(
            (line) => `packages/${file}:${line} docx(review-selection-read)`
          )
      ),
      ...[4, 5, 6, 13, 18, 19, 21, 22].map(
        (line) => `packages/core/src/editor/order.ts:${line} docx(prefer-document-order-index)`
      ),
      ...['core/src/editor/loops.ts', 'pro/src/loops.ts'].flatMap((file) =>
        [4, 5, 6, 7, 8, 9, 10, 11, 12].map(
          (line) => `packages/${file}:${line} docx(no-import-after-returning-loop)`
        )
      ),
      'packages/core/src/layout/long.ts:1001 eslint(max-lines)',
      ...realmLines('packages/core/src/editor/realm-sample.ts'),
      ...realmLines('packages/vue/src/realm-sample.ts'),
      `packages/vue/src/slots-sample.tsx:4 ${vueSlots}`,
      `packages/vue/src/slots-sample.tsx:5 ${vueSlots}`,
      ...rawModeLines('packages/core/src/layout/compat-sample.ts'),
      ...rawModeLines('packages/react/src/compat-sample.ts'),
      `packages/core/src/editor/tailwind.config.ts:6 ${sink}`,
      ...sinkLines('packages/core/src/store/beside.test.ts', 6),
      ...sinkLines('packages/vue/src/__tests__/sample.test.ts', 6),
      `packages/vue/src/Sample.vue:3 ${sink}`,
      ...sinkLines(store, 6),
      `${store}:16 ${spread}`,
      `${store}:17 ${spread}`,
      'packages/editor-api/src/sample.ts:1 ' + restrictedImport,
      'packages/editor-api/src/sample.ts:2 ' + restrictedImport,
      'packages/editor-api/src/sample.ts:3 ' + restrictedImport,
      'packages/pro/src/vue/sample.ts:1 ' + restrictedImport,
      'packages/pro/src/vue/sample.ts:3 ' + restrictedImport,
      'packages/pro/src/vue/sample.ts:4 ' + restrictedImport,
      'packages/editor-api/src/sample.ts:5 ' + restrictedImport,
      'packages/editor-api/src/sample.ts:6 ' + restrictedImport,
      'packages/react/src/sample.ts:4 ' + restrictedImport,
      'packages/vue/src/sample.ts:5 ' + restrictedImport,
      'packages/vue/src/sample.ts:6 ' + restrictedImport,
      ...sinkLines('packages/react/src/__tests__/sample.test.ts', 6),
      'packages/react/src/sample.ts:1 ' + restrictedImport,
      'packages/react/src/sample.ts:2 ' + restrictedImport,
      'packages/vue/src/sample.ts:1 ' + restrictedImport,
      'packages/vue/src/sample.ts:2 ' + restrictedImport,
      'packages/vue/src/sample.ts:3 ' + restrictedImport,
    ].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  );
});
