import { expect, test } from 'bun:test';
import { compare } from './action-coverage.ts';
import { inventory, publicReads, shortcuts, toolbarRoutes } from './action-routes.ts';
import { changedSites, exercised } from './action-sites.ts';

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
  expect(skipped.errors).toContain('Missing result check: panel ' + route);
  expect(compare([route], [route], manifest, manifest, new Map()).gaps).toContain(route);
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
  expect(changedSites(path, panel, panel + '\n' + panel).consumers).toHaveLength(1);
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

test('follow type-asserted callbacks, click handlers and dynamic input registrations', () => {
  const old =
    "const press = () => move(0); host.addEventListener('click', press as EventListener);";
  expect(changedSites('keys.ts', old, old.replace('0', '1')).inputs).toEqual(['callback:press']);
  const input = "host.onDocument(event, onKey); host.addEventListener('resize', layout);";
  expect(changedSites('keys.ts', '', input).inputs).toEqual(['registration:dynamic']);
});

test('a React callback wrapper cannot hide a change to the named selector or event handler', () => {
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
