import { expect, test } from 'bun:test';
import { changedSites, sites } from './action-sites.ts';

const route = 'query:bookmarks';
const kinds = (text: string) =>
  changedSites('panel.tsx', '', text).consumers.map(({ kind, line, dynamic }) =>
    [kind, line, ...(dynamic ? ['dynamic'] : [])].join(':')
  );

test('destructured browser permissions stay excluded without hiding editor queries', () => {
  const panel = [
    "const {permissions:{query:lookup}} = navigator; lookup({name:'camera'});",
    "const {navigator:{permissions:{query}}} = window; query({name:'camera'});",
    "const {permissions} = navigator; permissions.query({name:'camera'});",
    "const {permissions: p} = navigator; const {query: ask} = p; ask({name:'camera'});",
    "navigator.permissions.query.call(navigator.permissions, {name:'camera'});",
    "const {permissions: {query: read}} = editor; read({type:'bookmarks'});",
    "function f(permissions: Editor) { permissions.query({type:'bookmarks'}); }",
    "function g({permissions: {query}}: Props) { query({type:'bookmarks'}); }",
    "const {[name]: {query: pick}} = editors; pick({type:'bookmarks'});",
  ].join('\n');
  expect(kinds(panel)).toEqual([route + ':6', route + ':7', route + ':8', route + ':9']);
});

test('local bindings named navigator can hold editor consumers', () => {
  const read = "const {permissions:{query}} = navigator; query({type:'bookmarks'});";
  for (const source of [
    `function g(navigator: Editor) { ${read} }`,
    `let navigator = editor; navigator = editor2; ${read}`,
    `try {} catch (navigator) { ${read} }`,
    "function g(navigator: Editor) { navigator.permissions.query({type:'bookmarks'}); }",
    "let p = navigator.permissions; p = editor; p.query({type:'bookmarks'});",
    "let {permissions:p} = navigator; p = editor; p.query({type:'bookmarks'});",
    "let {permissions} = navigator; permissions = editor; permissions.query({type:'bookmarks'});",
  ])
    expect(kinds(source)).toEqual([route + ':1']);
});

test('call and apply run the editor method with their own arguments', () => {
  const panel = [
    "editor.query.call(editor, {type:'bookmarks'});",
    "editor.on.call(editor, 'selectionChange', refresh);",
    "const read = editor.query; read.call(null, {type:'selection'});",
    "editor.query.bind(editor).call(null, {type:'selectedText'});",
    "editor.query.apply(editor, [{type:'bookmarks'}]);",
    "const args = {type:'bookmarks'}; editor.query.apply(editor, args);",
    "function query(value) {} query.call(null, {type:'bookmarks'});",
    "fetchJson().call(null, {type:'bookmarks'});",
  ].join('\n');
  expect(kinds(panel)).toEqual([
    route + ':1',
    'subscribe:selectionChange:2',
    'query:selection:3',
    'query:selectedText:4',
    route + ':5',
    'query:dynamic:6:dynamic',
  ]);
  const changed = changedSites('panel.tsx', panel, panel.replaceAll('call(editor', 'call(other'));
  expect(changed.consumers.map(({ line }) => line)).toEqual([1, 2]);
});

test('a let alias counts only while the file never writes it again', () => {
  const panel = [
    'let read = editor.query;',
    "read({type: 'bookmarks'});",
    "let type = 'selection';",
    'editor.query({type});',
    "let listen = editor.on; listen('selectionChange', refresh);",
  ].join('\n');
  expect(kinds(panel)).toEqual([route + ':2', 'query:selection:4', 'subscribe:selectionChange:5']);
  expect(
    changedSites('panel.tsx', panel, panel.replace('editor.query;', 'other.query;')).consumers
  ).toMatchObject([{ kind: route, line: 2 }]);
  for (const write of [
    'read = other.query;',
    '[read] = methods;',
    '[...read] = methods;',
    '++read;',
    'read--;',
    '({read} = methods);',
    '({value: read = other} = methods);',
    'for (read of methods);',
  ])
    expect(
      kinds(panel.replace("read({type: 'bookmarks'});", write + " read({type: 'x'});"))
    ).toEqual(['query:selection:4', 'subscribe:selectionChange:5']);
  expect(
    kinds(panel.replace('editor.query({type});', "type += 'x'; editor.query({type});"))
  ).toEqual([route + ':2', 'query:dynamic:4:dynamic', 'subscribe:selectionChange:5']);
});

test('inactive and computed adapter routes fall back to dynamic evidence', () => {
  const panel = [
    "editor.value?.on(active ? 'selectionChange' : 'change', refresh);",
    "editor.value?.query({type: active ? 'bookmarks' : 'selection'});",
    'editor.value?.[method]({type: "bookmarks"});',
    "props.editor?.['query']?.({type: 'bookmarks'});",
  ].join('\n');
  expect(kinds(panel)).toEqual([
    'subscribe:dynamic:1:dynamic',
    'query:dynamic:2:dynamic',
    route + ':4',
  ]);
});

test('a registration through call keeps its event and named callback as inputs', () => {
  const before = [
    'const add = target.addEventListener;',
    'const onKey = () => move(1);',
    "add.call(target, 'keydown', onKey);",
    'add.call(target, type, wrap(listener));',
  ].join('\n');
  expect(changedSites('keys.ts', '', before).inputs).toEqual([
    'registration:keydown',
    'callback:onKey',
    'registration:dynamic',
  ]);
  expect(changedSites('keys.ts', before, before.replace('move(1)', 'move(2)')).inputs).toEqual([
    'callback:onKey',
  ]);
});

test('repeated reads match through aliases, bound arguments and optional chaining', () => {
  const panel = [
    "function a() { const read = editor.query; read({type:'bookmarks'}); editor?.query({type:'bookmarks'}); }",
    "function b() { editor.query({type:'bookmarks'}); other.query({type:'bookmarks'}); }",
    "function c() { const run = editor.query.bind(editor, {type:'x'}); run(); editor.query({type:'x'}); }",
    'function d() { paragraphIds(store); const ids = paragraphIds; ids(store); ids(other); }',
    "function e() { editor.query({type:'bookmarks'}); } function f() { editor.query({type:'bookmarks'}); }",
  ].join('\n');
  const found = sites('panel.ts', panel, [], new Set(['paragraphIds'])).consumers;
  expect(found.filter((site) => site.duplicate).map(({ kind, line }) => kind + ':' + line)).toEqual(
    [
      route + ':1',
      route + ':1',
      'query:x:3',
      'query:x:3',
      'collection:paragraphIds:4',
      'collection:paragraphIds:4',
    ]
  );
  expect(found.filter((site) => site.duplicate)).toHaveLength(6);
  // The consumer inventory never marks duplicates without the preview mode.
  expect(sites('panel.ts', panel).consumers.some((site) => site.duplicate)).toBe(false);
});

test('each destructured alias has its own writes', () => {
  expect(
    kinds("let {query: read} = editor; read = other.fetch; read({type:'bookmarks'});")
  ).toEqual([]);
  expect(kinds("let {query: read, on} = editor; on = noop; read({type:'bookmarks'});")).toEqual([
    route + ':1',
  ]);
  expect(
    kinds("let {permissions:p, language} = navigator; language = 'en'; p.query({name:'camera'});")
  ).toEqual([]);
});

test('call, apply, and bind compare the actual receiver', () => {
  const panel = [
    "editor.query({type:'bookmarks'});",
    "editor.query.call(other, {type:'bookmarks'});",
    "editor.query.apply(another, [{type:'bookmarks'}]);",
    "const alias = editor.query.bind(third); alias.call(other, {type:'bookmarks'});",
    "editor.query.apply(editor, [{type:'bookmarks'}]);",
    "third.query({type:'bookmarks'});",
  ].join('\n');
  const found = sites('panel.ts', panel, [], new Set()).consumers;
  expect(found.filter((site) => site.duplicate).map((site) => site.line)).toEqual([1, 4, 5, 6]);
});
