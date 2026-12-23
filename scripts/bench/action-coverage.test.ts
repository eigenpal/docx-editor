import { expect, spyOn, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { callerSite } from './action-evidence.ts';
import manifestFile from './action-cases.json';
import handlers from './action-handlers.json';
import {
  compare,
  lostRegistrations,
  main,
  missingResults,
  pendingInputs,
  profileOptions,
  scenarioEnvironment,
  validateArgs,
} from './action-coverage.ts';
import { inventory, publicReads, shortcuts, toolbarRoutes } from './action-routes.ts';
import { changedSites, exercised, unverifiedConsumers } from './action-sites.ts';

test('collect direct read callers without changing timing or parent options', () => {
  const prior = process.env.BUN_JSC_useTailCalls;
  expect(scenarioEnvironment('reads', 'evidence')).toMatchObject({
    BUN_JSC_useTailCalls: '0',
    ACTION_EVIDENCE_DIR: 'evidence',
  });
  for (const runner of ['format', 'selection', 'typing']) {
    expect(scenarioEnvironment(runner, 'evidence').BUN_JSC_useTailCalls).toBe(prior);
  }
  expect(process.env.BUN_JSC_useTailCalls).toBe(prior);
});

const route = 'query:bookmarks';
const scenario = {
  runner: 'reads',
  fixture: 'one bookmark',
  expected: 'one result',
  limits: 'one list',
  routes: [route],
};
const manifest = { cases: { panel: scenario }, exclusions: {}, reviews: {} };
const empty = { ...manifest, cases: {} };
const passing = new Map([['reads', new Map([['panel', new Set([route])]])]]);

test('discover public reads, inherited queries, commands and input bindings independently', () => {
  const routes = inventory();
  for (const id of [
    'query:bookmarks',
    'read:getParagraphText',
    'command:goToBookmark',
    'menu:format:text.bold:toggleMark',
    'key:edit:Ctrl+Shift+F5:onRequestBookmark',
    'key:edit:Ctrl+g:onRequestGoTo',
    'key:edit:Meta+Alt+g:onRequestGoTo',
    'key:view:Ctrl+Shift+F5:onRequestBookmark',
  ])
    expect(routes).toContain(id);
  expect(
    publicReads(
      'interface Editor { getRows(): number[] } interface Extra { marks: {} } interface EditorQueries extends Extra {}'
    )
  ).toEqual(['read:getRows', 'query:marks']);
  const before = shortcuts();
  const added = shortcuts((surface) => (event) => {
    if (event.key === 'q' && event.ctrlKey) surface.selectAll();
  });
  const result = compare(
    [...before, 'command:selectAll'],
    [...before, ...added, 'command:selectAll'],
    empty,
    empty,
    new Map()
  );
  expect(result.errors).toContain('New gap: key:edit:Ctrl+q:selectAll');
  expect(
    compare(['command:toggleMark'], toolbarRoutes(['text.bold']), empty, empty, new Map()).errors
  ).toContain('New gap: toolbar:text.bold:toggleMark');
});

test('report old gaps, fail new gaps, stale cases, lost checks and unjustified exclusions', () => {
  const old = 'command:old',
    added = 'command:added';
  const report = compare([old], [old, added, route], empty, manifest, passing);
  expect(report.verified).toEqual([route]);
  expect(report.gaps).toEqual([old, added]);
  expect(report.errors).toEqual(['New gap: ' + added]);
  expect(compare([route], [], manifest, manifest, passing).errors).toContain(
    'Stale scenario: panel ' + route
  );
  expect(compare([route], [route], manifest, empty, passing).errors).toContain(
    'Lost coverage: panel ' + route
  );
  expect(
    compare([], [route], empty, { ...empty, exclusions: { [route]: ' ' } }, passing).errors
  ).toHaveLength(1);
  expect(
    compare(
      [],
      [route],
      empty,
      { ...empty, exclusions: { [route]: 'Only the host can supply this action.' } },
      passing
    ).errors
  ).toEqual([]);
  const skipped = compare([route], [route], manifest, manifest, new Map([['reads', new Map()]]));
  expect(skipped.verified).toEqual([]);
  expect(skipped.errors).toContain(
    'Missing result check: panel ' + route + '. No evidence from panel'
  );
  // Name each lost size, and only the lost sizes.
  const sizes = { ...manifest, cases: { panel: { ...scenario, checks: ['rows-8', 'rows-64'] } } };
  const one = new Map([['reads', new Map([['rows-8', new Set([route])]])]]);
  expect(compare([route], [route], sizes, sizes, one).errors).toEqual([
    'Missing result check: panel ' + route + '. No evidence from rows-64',
  ]);
  expect(compare([route], [route], manifest, manifest, new Map()).gaps).toContain(route);
});

// One row for each read check in the manifest, as checked() records it.
const readRows = Object.entries<{ runner: string; routes: string[]; checks?: string[] }>(
  manifestFile.cases
).flatMap(([id, { runner, routes, checks = [id] }]) =>
  runner === 'reads' ? checks.map((action) => ({ action, routes })) : []
);
const lostPicture =
  'Missing result check: pictureReplacement read:canExecuteImageCommand. No evidence from picture-1024';

test('name each lost check without a base, and skip runners that did not start', () => {
  const reads = new Map(readRows.map(({ action, routes }) => [action, new Set(routes)]));
  const results = new Map([['reads', reads]]);
  // The formatting, drag, and typing cases did not run here.
  expect(missingResults(manifestFile.cases, results)).toEqual([]);
  expect(missingResults(manifestFile.cases, new Map())).toEqual([]);

  // Remove one size. The other seven picture checks stay intact.
  reads.delete('picture-1024');
  expect(missingResults(manifestFile.cases, results)).toEqual([lostPicture]);
  // Remove a check that has only one size.
  reads.delete('clipboard-large');
  expect(missingResults(manifestFile.cases, results)).toEqual([
    lostPicture,
    'Missing result check: clipboardLarge handler:surface-input.ts:createClipboardHandlers. No evidence from clipboard-large',
  ]);

  // A started runner without evidence cannot pass. The base comparison gives the same error.
  const started = new Map([['reads', new Map()]]);
  expect(missingResults(manifest.cases, started)).toEqual(
    compare([route], [route], manifest, manifest, started).errors
  );
  // A check that ran but no longer names its route is also lost.
  const other = new Map([['reads', new Map([['panel', new Set(['command:old'])]])]]);
  expect(missingResults(manifest.cases, other)).toEqual([
    'Missing result check: panel ' + route + '. No evidence from panel',
  ]);
});

test('an empty check list and an unknown runner stay visible in the base comparison', () => {
  const change = (item: object) => ({ ...manifest, cases: { panel: { ...scenario, ...item } } });
  // No check can prove an empty list, so the read run reports it.
  const none = change({ checks: [] });
  expect(missingResults(none.cases, passing)).toEqual([
    'Missing result check: panel ' + route + '. No evidence from ',
  ]);
  expect(compare([route], [route], none, none, passing).errors).toContain(
    'Incomplete scenario: panel'
  );
  // An unknown runner never starts. Only the comparison reports it.
  const unknown = change({ runner: 'raeds' });
  expect(missingResults(unknown.cases, passing)).toEqual([]);
  expect(compare([route], [route], unknown, unknown, passing).errors).toEqual([
    'Incomplete scenario: panel',
  ]);
});

test('the consumer command finds a lost check in the evidence of its one read run', () => {
  const consumers = (skipped?: string) => {
    const started: string[] = [];
    const error = spyOn(console, 'error').mockImplementation(() => {});
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    const code = process.exitCode;
    try {
      main(['--consumers', '--base', 'HEAD'], (name, output) => {
        started.push(name);
        const rows = readRows.filter(({ action }) => action !== skipped);
        writeFileSync(join(output, 'results'), rows.map((row) => JSON.stringify(row)).join('\n'));
      });
      return { started, code: process.exitCode, errors: error.mock.calls.map(([line]) => line) };
    } finally {
      process.exitCode = code ?? 0;
      error.mockRestore();
      warn.mockRestore();
    }
  };
  // These rows carry no frames or callers. Each of those problems keeps its own error.
  const complete = consumers();
  expect(complete.errors.filter((line) => line.startsWith('Missing result check'))).toEqual([]);
  const lost = consumers('picture-1024');
  expect(lost.started).toEqual(['reads']);
  expect(lost.code).toBe(1);
  expect(lost.errors.filter((line) => !complete.errors.includes(line))).toEqual([lostPicture]);
  expect(lost.errors).toHaveLength(complete.errors.length + 1);
});

test('detect callback edits, registrations and keymap changes even with the same route name', () => {
  const before = "const move = () => select(0); pages.addEventListener('pointermove', move)";
  expect(changedSites('gesture.ts', before, before.replace('0', '1')).inputs).toEqual([
    'callback:move',
  ]);
  expect(
    changedSites('gesture.ts', before, before.replace('pointermove', 'pointerup')).inputs
  ).toContain('registration:pointerup');
  expect(
    changedSites('key.ts', 'function keys(){a()}', 'function keys(){b()}', ['keys']).inputs
  ).toEqual(['keys']);
});

test('a panel cannot borrow evidence from the same query or a dynamic subscription', () => {
  const path = 'packages/react/src/panel.tsx';
  const panel = "function Panel(){ return editor?.query({type:'bookmarks'}) }";
  const { consumers } = changedSites(
    path,
    panel,
    [
      panel,
      panel.replace('Panel', 'Second'),
      "useEditorEvent('selectionChange', refresh)",
      'editor.on(event, reload)',
      'editor.query({type:"bookmarks",...options})',
      "// editor.query({type:'ignored'})",
    ].join('\n')
  );
  expect(consumers.map((s) => s.kind)).toEqual([
    route,
    'subscribe:selectionChange',
    'subscribe:dynamic',
    'query:dynamic',
  ]);
  const evidence = new Set([path + ':1:' + route, path + ':4:subscribe:dynamic']);
  expect(exercised(path, consumers[0]!, evidence)).toBe(false);
  evidence.add(path + ':2:' + route);
  expect(exercised(path, consumers[0]!, evidence)).toBe(true);
  expect(exercised(path, consumers[2]!, evidence)).toBe(false);
  expect(changedSites(path, panel, '\n' + panel).consumers).toEqual([]);
  expect(changedSites(path, panel, panel + '\n' + panel).consumers).toHaveLength(2);
});

test('a change to a local callback needs a new check, even when the registration stays the same', () => {
  const panel = "const refresh = () => update(1); editor.on('selectionChange', refresh)";
  expect(
    changedSites('panel.ts', panel, panel.replace('update(1)', 'update(2)')).consumers[0]?.kind
  ).toBe('subscribe:selectionChange');
});

test('shortcut discovery restores the platform when dispatch throws', () => {
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'userAgentData');
  expect(() =>
    shortcuts(() => () => {
      throw new Error('test binding');
    })
  ).toThrow('test binding');
  expect(Object.getOwnPropertyDescriptor(navigator, 'userAgentData')).toEqual(descriptor);
});

test('a selector and a selection listener use their own local callbacks', () => {
  const a = 'function A(){ const refresh = () => first(); useEditorState(refresh); }';
  const b =
    "function B(){ const refresh = () => second(); editor.on('selectionChange', refresh); }";
  const before = a + '\n' + b;
  const changes = (from: string) =>
    changedSites('panels.tsx', before, before.replace(from, 'changed'));
  expect(changes('first').consumers.map((site) => site.kind)).toEqual(['selector:useEditorState']);
  expect(changes('second').consumers.map((site) => site.kind)).toEqual([
    'subscribe:selectionChange',
  ]);
});

test('recognize aliased hooks, bracket access and type annotations without guessing a dynamic query', () => {
  const panel = [
    "import {useEditorEvent as listen, useEditorState as select} from './hooks';",
    'select(s => s.selection);',
    "listen('selectionChange' as const, read);",
    "editor?.['query'](({ type: 'bookmarks' } as const));",
    "editor.query({ type: 'bookmarks', type });",
    "editor.query({ ...options, type: 'bookmarks' } satisfies Query);",
    "editor['on'](name, read);",
  ].join('\n');
  expect(changedSites('panels.tsx', '', panel).consumers.map((site) => site.kind)).toEqual([
    'selector:useEditorState',
    'subscribe:selectionChange',
    route,
    'query:dynamic',
    route,
    'subscribe:dynamic',
  ]);
});

test('local method aliases retain their own caller, arguments and callback', () => {
  const panel = [
    'const { query: read, on } = editor;',
    "const listen = editor.on.bind(editor, 'selectionChange');",
    'const refresh = () => update(1);',
    "read({type: 'bookmarks'});",
    "on('selectionChange', refresh);",
    'listen(refresh);',
    "const {query} = editor; query({type: 'selection'});",
    "const run = editor['query'].bind(editor);",
    "run({type: 'selectedText'});",
    "function render() { later({type: 'bookmarks'}); }",
    'const later = read;',
    'const pick = useEditorState; pick(s => s.selection);',
  ].join('\n');
  const sites = (before: string, after = panel) =>
    changedSites('panels.tsx', before, after).consumers.map(({ kind, line }) => [kind, line]);
  expect(sites('')).toEqual([
    [route, 4],
    ['subscribe:selectionChange', 5],
    ['subscribe:selectionChange', 6],
    ['query:selection', 7],
    ['query:selectedText', 9],
    [route, 10],
    ['selector:useEditorState', 12],
  ]);
  expect(sites(panel, panel.replace('update(1)', 'update(2)'))).toEqual([
    ['subscribe:selectionChange', 5],
    ['subscribe:selectionChange', 6],
  ]);
  expect(sites(panel, panel.replace("editor['query']", "other['query']"))).toEqual([
    ['query:selectedText', 9],
  ]);
});

test('method aliases respect shadowing, unrelated permissions and cycles', () => {
  const panel = [
    'const read = editor.query.bind(editor);',
    "function show(read) { read({type: 'selection'}); }",
    "function node() { read({type: 'selection'}); const read = fetchText; }",
    "const {query: permission} = navigator.permissions; permission({name: 'camera'});",
    "const allow = navigator.permissions.query.bind(navigator.permissions); allow({name: 'camera'});",
    "const a = b; const b = a; a({type: 'selection'});",
    "read({type: 'bookmarks'});",
  ].join('\n');
  expect(changedSites('panels.tsx', '', panel).consumers).toMatchObject([{ kind: route, line: 7 }]);
});

test('follow type-asserted callbacks, click handlers and dynamic input registrations', () => {
  const old =
    "const press = () => move(0); host.addEventListener('click', press as EventListener);";
  expect(changedSites('keys.ts', old, old.replace('0', '1')).inputs).toEqual(['callback:press']);
  const input = "host.onDocument(event, onKey); host.addEventListener('resize', layout);";
  expect(changedSites('keys.ts', '', input).inputs).toEqual(['registration:dynamic']);
});

test('detect changes to a named selector or event handler wrapped in useCallback', () => {
  const panel = [
    "import {useCallback as stable} from 'react';",
    'function refresh(){ return selected(1); }',
    'useEditorState(stable(refresh, []));',
    "useEditorEvent('selectionChange', React.useCallback(refresh, []));",
    "host.onWindow('scroll', refresh);",
  ].join('\n');
  const changes = changedSites('panels.tsx', panel, panel.replace('selected(1)', 'selected(2)'));
  expect(changes.consumers.map((site) => site.kind)).toEqual([
    'selector:useEditorState',
    'subscribe:selectionChange',
  ]);
  expect(changes.inputs).toEqual(['callback:refresh']);
});

test('the consumer list requires a declared caller and a matching observation in this run', () => {
  const panel = [
    'const enabled = on(flag);',
    "win.navigator.permissions?.query({name:'local-fonts'});",
    "navigator.permissions.query({name:'clipboard-read'});",
    "editor.query({type:'bookmarks'});",
    "other.query({type:'bookmarks'});",
    'editor.on(...events);',
    'on(event, refresh);',
    'editor.query(options);',
  ].join('\n');
  const path = 'packages/vue/src/editor/panel.ts';
  const { consumers } = changedSites(path, '', panel);
  expect(consumers.map((site) => site.line)).toEqual([4, 5, 6, 7, 8]);
  const evidence = new Set([path + ':4:' + route, path + ':7:subscribe:dynamic']);
  const declared = new Set([path + ':' + route, path + ':subscribe:dynamic']);
  expect(unverifiedConsumers(path, consumers, new Set(), evidence)).toHaveLength(5);
  expect(unverifiedConsumers(path, consumers, declared, new Set())).toHaveLength(5);
  expect(unverifiedConsumers(path, consumers, declared, evidence).map((s) => s.line)).toEqual([
    5, 6, 7, 8,
  ]);
});

test('core consumer evidence skips the public facade and never falls back to another source', () => {
  const core = 'packages/core/src/editor/object-chrome-slots.ts';
  const adapter = 'packages/react/src/editor/panel.tsx';
  const stack = [
    'Error: private payload',
    'at facade (/private/packages/core/src/editor/docx-editor.ts:40:1)',
    'at read (/private/' + core + ':77:8)',
    'at Panel (/private/' + adapter + ':15:3)',
  ].join('\n');
  expect(callerSite(stack)).toBe(adapter + ':15');
  expect(callerSite(stack, core)).toBe(core + ':77');
  expect(callerSite(stack, 'packages/core/src/editor/missing.ts')).toBeUndefined();
  expect(callerSite(undefined, core)).toBeUndefined();
});

test('identical queries inserted before an exercised site need independent evidence', () => {
  const path = 'panel.ts';
  const query = "editor.query({type:'bookmarks'});";
  const { consumers } = changedSites(path, query, 'if(hidden) ' + query + '\n' + query);
  const evidence = new Set([path + ':2:' + route]);
  expect(
    consumers.filter((site) => !exercised(path, site, evidence)).map((site) => site.line)
  ).toEqual([1]);
});

test('reject a replaced implicit result and dropped live registrations', () => {
  const replaced = { ...manifest, cases: { panel: { ...scenario, checks: ['other'] } } };
  const results = new Map([['reads', new Map([['other', new Set([route])]])]]);
  expect(compare([route], [route], manifest, replaced, results).errors).toContain(
    'Lost coverage: panel ' + route
  );
  const caller = 'panel.ts:' + route;
  const prior = { ...manifest, cases: { panel: { ...scenario, callers: [caller] } } };
  const lost = (text: string) =>
    lostRegistrations(prior, manifest, { 'pointer.ts': ['move'] }, {}, () => text);
  expect(lost("function move(){editor.query({type:'bookmarks'})}")).toEqual([
    'Lost caller: ' + caller,
    'Lost input handler: pointer.ts:move',
  ]);
  expect(lost('')).toEqual([]);
});

test('track key release and selection callbacks passed as object members', () => {
  for (const name of ['surface-direction-chord.ts', 'surface-selection-sync.ts'] as const) {
    const symbol =
      name === 'surface-direction-chord.ts' ? 'createDirectionChordHandler' : 'onSelectionChange';
    const before = 'const ' + symbol + ' = () => ({ keyup(){ select(0) } })';
    expect(
      changedSites(name, before, before.replace('select(0)', 'select(1)'), handlers[name]).inputs
    ).toContain(symbol);
  }
});

test('reject flags that silently skip requested coverage', () => {
  for (const args of [
    [],
    ['--coverage', '--consumers'],
    ['--coverage', '--brower'],
    ['--coverage', '--base'],
    ['--coverage', '--base', '--browser'],
    ['--consumers', '--browser'],
  ])
    expect(() => validateArgs(args)).toThrow();
  validateArgs(['--triage']);
  validateArgs(['--triage', '--compare-work', 'base.json', '--strict']);
  validateArgs(['--strict', '--triage', '--base', 'HEAD']);
  for (const bad of [
    ['--strict'],
    ['--triage', '--compare-work'],
    ['--triage', '--compare-work', '--base'],
    ['--coverage', '--compare-work', 'base.json'],
    ['--triage', '--list'],
    ['--triage', '--browser'],
    ['--strict', '--work'],
    ['--triage', '--strict', '--strict'],
  ])
    expect(() => validateArgs(bad)).toThrow();
  validateArgs(['--consumers', '--base', 'HEAD']);
  validateArgs(['--consumers', '--list']);
  expect(() => validateArgs(['--consumers', '--list', '--base', 'HEAD'])).toThrow();
  validateArgs(['--coverage', '--browser', '--list']);
});

test('stored callback wrappers keep their local function as an input', () => {
  const panel = [
    "import {useCallback as stable} from 'react';",
    'function read(){return []}',
    'const select = stable(read,[editor]);',
    'const listen = React.useCallback(read,[editor]);',
    'useEditorState(select);',
    "useEditorEvent('selectionChange', listen);",
    "host.onWindow('scroll', listen);",
  ].join('\n');
  const changes = changedSites(
    'panels.tsx',
    panel,
    panel.replace('return []', 'return editor.getParagraphs()')
  );
  expect(changes.consumers.map((site) => site.kind)).toEqual([
    'selector:useEditorState',
    'subscribe:selectionChange',
  ]);
  expect(changes.inputs).toEqual(['callback:listen']);
});

test('follow named and computed methods from local parameters and object bindings', () => {
  const panel = [
    "function Panel({query: read}: Editor) { read({type: 'bookmarks'}); }",
    "const Button = ({['on']: listen}: Editor) => listen('selectionChange', refresh);",
    "const {['query']: read} = editor; read({type: 'selection'});",
    "const {[unknown]: other} = editor; other({type: 'bookmarks'});",
    'function ignored({query: read}: Editor) { return (read) => read(42) }',
  ].join('\n');
  expect(
    changedSites('panels.tsx', '', panel).consumers.map(({ kind, line }) => [kind, line])
  ).toEqual([
    [route, 1],
    ['subscribe:selectionChange', 2],
    ['query:selection', 3],
  ]);
});

test('a change to a local event name or query argument needs new evidence at the call', () => {
  const panel = [
    "const event = 'change', type = 'selection';",
    'const query = { type, extra: 1 } as const;',
    'const alias = query;',
    'const run = editor.query.bind(editor, alias);',
    'run();',
    'editor.on(event, refresh);',
    "function Other() { const type = 'other'; editor.query({type}); }",
    'const cycle = next, next = cycle; editor.query(cycle);',
  ].join('\n');
  const changed = (after: string) =>
    changedSites('panels.tsx', panel, after).consumers.map(({ kind, line }) => [kind, line]);
  expect(changed(panel.replace('extra: 1', 'extra: 2'))).toEqual([['query:selection', 5]]);
  expect(changed(panel.replace("'selection'", "'bookmarks'"))).toEqual([[route, 5]]);
  expect(changed(panel.replace("'change'", "'selectionChange'"))).toEqual([
    ['subscribe:selectionChange', 6],
  ]);
  expect(changedSites('panels.tsx', '', panel).consumers.map(({ kind }) => kind)).toEqual([
    'query:selection',
    'query:other',
    'query:dynamic',
  ]);
});

test('follow both local alternatives of a selector and a registered callback', () => {
  const panel = [
    'const read = s => s.editable;',
    'const off = () => null;',
    'const pick = active ? read : off;',
    'useEditorState(useCallback(pick, [pick]));',
    'useEditorState(active ? read : off);',
    "host.addEventListener('change', active ? read : off);",
  ].join('\n');
  for (const before of ['s.editable', 'null']) {
    const changed = changedSites('panel.ts', panel, panel.replace(before, 'true'));
    expect(changed.consumers.map(({ line }) => line)).toEqual([4, 5]);
    expect(changed.inputs).toEqual(['callback:' + (before === 'null' ? 'off' : 'read')]);
  }
});

test('detect dropdown changes, selection gestures and changes to a local event constant', () => {
  const before =
    "const kind = 'change'; const choose = () => apply(1); host.onDocument(kind, choose);";
  expect(changedSites('choice.ts', before, before.replace('1', '2')).inputs).toEqual([
    'callback:choose',
  ]);
  expect(
    changedSites('choice.ts', before, before.replace("'change'", "'selectstart'")).inputs
  ).toEqual(['registration:change', 'registration:selectstart']);
  const gesture = "host.onDocument('selectstart', select, true);";
  expect(changedSites('choice.ts', gesture, gesture.replace('true', 'false')).inputs).toEqual([
    'registration:selectstart',
  ]);
});

test('case declarations cannot replace an outer event or query', () => {
  const panel = [
    "const event = 'selectionChange', read = editor.query.bind(editor);",
    "switch (mode) { case 'a': const event = 'change', read = other; read(event); break; }",
    'editor.on(event, refresh);',
    "read({type: 'bookmarks'});",
  ].join('\n');
  expect(changedSites('panels.tsx', '', panel).consumers.map(({ kind }) => kind)).toEqual([
    'subscribe:selectionChange',
    route,
  ]);
});

test('callback destructuring, bound registrations, and event loops follow the source value', () => {
  const before = [
    "const events = ['copy', 'cut', 'paste'] as const;",
    'const {onCopy} = wrap(clipboard);',
    'const add = target.addEventListener.bind(target);',
    'for (const type of events) add(type, onCopy);',
  ].join('\n');
  expect(
    changedSites('input.ts', before, before.replace('wrap(clipboard)', 'clipboard')).inputs
  ).toEqual(['callback:onCopy']);
  expect(changedSites('input.ts', before, before.replace("'cut',", '')).inputs).toEqual([
    'registration:dynamic',
  ]);
  expect(
    changedSites('input.ts', before, before.replace('bind(target)', 'bind(other)')).inputs
  ).toEqual(['registration:dynamic']);
});

test('follow nested destructuring and direct method binding in the caller scope', () => {
  const panel = [
    "function Panel({editor:{query:read}}: Props) { return read({type:'bookmarks'}); }",
    "const {editor:{query: read}} = props; read({type: 'selection'});",
    "editor.query.bind(editor, {type: 'selectedText'})();",
    'const {read: select} = {read: s => s.editable}; useEditorState(select);',
  ].join('\n');
  expect(changedSites('panel.ts', '', panel).consumers.map(({ kind }) => kind)).toEqual([
    route,
    'query:selection',
    'query:selectedText',
    'selector:useEditorState',
  ]);
  expect(
    changedSites('panel.ts', panel, panel.replace('s.editable', 's.mode')).consumers
  ).toMatchObject([{ kind: 'selector:useEditorState', line: 4 }]);
});

test('follow the chosen editor, query options, and selector switch without using a shadowed import', () => {
  const panel = [
    "import {useEditorState as select} from './hooks';",
    'function run(select: (id: number) => void) { select(3); }',
    'const active = true;',
    'const read = active ? editor.query : alternative.query;',
    'const paragraphId = 123;',
    "read({type: 'contentControlAt', paragraphId});",
    'select(active ? enabled : disabled);',
  ].join('\n');
  const changes = (before: string, after = panel) =>
    changedSites('panels.tsx', before, after).consumers.map(({ line }) => line);
  expect(changes('')).toEqual([6, 7]);
  expect(changes(panel, panel.replace('123', '345'))).toEqual([6]);
  expect(changes(panel, panel.replace('true', 'false'))).toEqual([6, 7]);
});

test('exclude permission requests through a local alias without hiding editor queries', () => {
  const panel = [
    "const perms = navigator.permissions; const ask = perms.query.bind(perms); ask({name:'clipboard-read'});",
    "function run(perms: Editor) { const get = perms.query.bind(perms); get({type:'bookmarks'}); }",
  ].join('\n');
  expect(changedSites('panels.tsx', '', panel).consumers).toMatchObject([{ kind: route, line: 2 }]);
});

test('a large input profile cannot replace another requested check', () => {
  for (const flags of [
    ['--large'],
    ['--profile', '--large', '--self-test'],
    ['--profile', '--large', '--large'],
    ['--profile', '--coverage'],
    ['--profile', '--controlled', '--consumers'],
  ])
    expect(() => profileOptions(flags)).toThrow('--profile');
  expect(profileOptions(['--profile'])).toEqual({ large: false, selfTest: false });
  expect(profileOptions(['--large', '--profile', '--controlled'])).toEqual({
    large: true,
    selfTest: false,
  });
  expect(profileOptions(['--profile', '--self-test'])).toEqual({ large: false, selfTest: true });
});

test('only an updated and executed case covers its changed callback', () => {
  const name = 'gesture.ts';
  const route = 'handler:gesture.ts:jump';
  const input = ['callback:jump', 'jump', 'callback:delete', 'registration:click'];
  const prior = { handlers: { [name]: ['jump', 'delete'] }, manifest: empty };
  const changed = {
    handlers: { [name]: ['jump', 'delete', 'unrelated'] },
    manifest: {
      ...empty,
      cases: { tap: { ...scenario, routes: [route], checks: ['ctrl', 'meta'] } },
    },
  };
  const full = new Map([
    [
      'reads',
      new Map([
        ['ctrl', new Set([route])],
        ['meta', new Set([route])],
      ]),
    ],
  ]);
  expect(pendingInputs(name, input, prior, changed, full)).toEqual(input.slice(2));
  expect(pendingInputs(name, input, changed, changed, full)).toEqual(input);
  const padded = structuredClone(changed);
  padded.manifest.cases.tap.expected += ' ';
  expect(pendingInputs(name, input, changed, padded, full)).toEqual(input);
  expect(pendingInputs(name, input, prior, { ...changed, handlers: {} }, full)).toEqual(input);
  full.get('reads')!.delete('ctrl');
  expect(pendingInputs(name, input, prior, changed, full)).toEqual(input);
});
