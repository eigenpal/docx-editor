import { expect, test } from 'bun:test';
import handlers from './action-handlers.json';
import { compare, lostRegistrations, profileOptions, validateArgs } from './action-coverage.ts';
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
  expect(changedSites(path, panel, panel + '\n' + panel).consumers).toHaveLength(2);
});

test('a change to a local callback needs a new check, even when the registration stays the same', () => {
  const panel = "const refresh = () => update(1); editor.on('selectionChange', refresh)";
  expect(
    changedSites('panel.ts', panel, panel.replace('update(1)', 'update(2)')).consumers[0]?.kind
  ).toBe('subscribe:selectionChange');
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
  validateArgs(['--consumers', '--base', 'HEAD']);
  validateArgs(['--coverage', '--browser', '--list']);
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
