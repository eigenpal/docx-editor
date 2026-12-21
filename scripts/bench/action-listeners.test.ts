import { expect, test } from 'bun:test';
import { changedSites, sites } from './action-sites.ts';
import { verifiedHandlers } from './action-coverage.ts';
import { listenerReport, inspectListeners, describeListeners } from './action-listeners.ts';
import { previewReads } from './read-preview.ts';

const path = 'packages/core/src/editor/panel.ts';
const input =
  "const move = () => select(2);\nconst drag = move;\nconst listen = target.addEventListener.bind(target, 'pointermove');\nlisten(drag as EventListener);";
const names = ['move'];
const extract = (text: string) =>
  sites(path, text, names).listeners.map(({ event, line, callback }) => [event, line, callback]);

test('identify the registered callback through a bound registration and fixed local aliases', () => {
  expect(extract(input)).toEqual([['pointermove', 4, 'move']]);
  expect(
    extract(
      "function move(){refresh()};\nconst {onDocument: add} = host;\nadd.call(host, 'pointerup', move);"
    )
  ).toEqual([['pointerup', 3, 'move']]);
  expect(
    extract("const move = () => {}; const kind = 'keydown'; host.onWindow(kind, move);")
  ).toEqual([['keydown', 1, 'move']]);
});

test('one handler cannot cover an unresolved registration or a different binding with the same name', () => {
  const code = [
    'function move(){select()}',
    "function inner(move: () => void){ target.addEventListener('keydown',move); }",
    "target.addEventListener('click', active ? move : skip);",
    "target.addEventListener('drop', () => move());",
    "host.onWindow('scroll', controller.move);",
    "let drag = move; drag = other; host.onDocument('pointerdown',drag);",
    'host.onWindow(kind, move);',
    "host.addEventListener('error', move);",
  ].join('\n');
  expect(extract(code)).toEqual([
    ['keydown', 2, undefined],
    ['click', 3, undefined],
    ['drop', 4, undefined],
    ['scroll', 5, undefined],
    ['pointerdown', 6, undefined],
    ['dynamic', 7, 'move'],
  ]);
  expect(
    extract(
      "function one(){const move = () => {}; host.onWindow('wheel',move);}\nfunction two(){const move = () => {}; host.onDocument('drop',move);}"
    )
  ).toEqual([
    ['wheel', 1, undefined],
    ['drop', 2, undefined],
  ]);
  expect(extract("const other = () => {}; host.onWindow('scroll',other)")).toEqual([
    ['scroll', 1, 'other'],
  ]);
});

test('changed listener locations follow the binding and repeated registrations', () => {
  const changes = (text: string) =>
    changedSites(path, input, text, names).listeners.map((item) => item.line);
  expect(changes('\n' + input)).toEqual([]);
  expect(changes(input.replace('select(2)', 'select(3)'))).toEqual([4]);
  expect(changes(input.replace('pointermove', 'pointerup'))).toEqual([4]);
  expect(changes(input + '\nlisten(drag as EventListener);')).toEqual([4, 5]);
  expect(changes(input.replace('listen(drag as EventListener);', ''))).toEqual([]);
});

test('the watch preview names the event and source line without printing the registered code', () => {
  const hint = previewReads(
    path,
    '',
    "const drag = () => {}\nhost.onWindow('pointermove', drag);",
    {},
    { cases: {} }
  ).join('\n');
  expect(hint).toContain(path + ':2');
  expect(hint).toContain('pointermove');
  expect(hint).toContain('drag');
  expect(hint).toContain('action-handlers.json');
  const source = "host.onDocument('click--private-payload', () => view('do not print'));";
  const unknown = previewReads(path, '', source, {}, { cases: {} }).join('\n');
  expect(unknown).toContain('dynamic');
  expect(unknown).not.toContain('private-payload');
  expect(unknown).not.toContain('do not print');
  expect(previewReads('packages/react/src/panel.tsx', '', source, {}, { cases: {} })).toEqual([]);
});

test('registration counts separate unregistered callbacks, ambiguous sites, and missing evidence', () => {
  const source = [
    'const click = () => {}; const leave = () => {}; function press(){}',
    "target.addEventListener('pointerdown', press);",
    "target.addEventListener('click', click);",
    "host.onDocument('pointerleave', leave);",
    "host.onDocument('pointermove', () => {});",
    'host.onWindow(name, click);',
  ].join('\n');
  const registered = ['press', 'click'];
  const { listeners } = sites(path, source, registered);
  const report = listenerReport();
  inspectListeners(
    report,
    'panel.ts',
    listeners,
    registered,
    new Set(['handler:panel.ts:click', 'handler:other.ts:press'])
  );
  expect(report).toMatchObject({ total: 5, unregistered: 1, unresolved: 2, unverified: 1 });
  expect(report.warnings).toHaveLength(4);
  expect(report.warnings[0]).toContain(path + ':2');
  expect(report.warnings[1]).toContain('action-handlers.json');
  expect(report.warnings[2]).toContain(path + ':5');
  expect(report.warnings[3]).toContain('dynamic');
  expect(describeListeners(report)).toContain('5 editor input registrations');
});

test('each required check must witness the callback in its own runner', () => {
  const route = 'handler:panel.ts:move';
  const evidence = new Map([
    [
      'reads',
      new Map([
        ['left', new Set([route])],
        ['right', new Set<string>()],
      ]),
    ],
  ]);
  const scenario = {
    runner: 'reads',
    fixture: 'sample',
    expected: 'sample',
    limits: 'sample',
    routes: [route],
    checks: ['left', 'right'],
  };
  expect(verifiedHandlers({ test: scenario }, evidence).size).toBe(0);
  evidence.get('reads')!.get('right')!.add(route);
  expect([...verifiedHandlers({ test: scenario }, evidence)]).toEqual([route]);
  expect(verifiedHandlers({ test: { ...scenario, runner: 'selection' } }, evidence).size).toBe(0);
  expect(verifiedHandlers({ test: { ...scenario, checks: [] } }, evidence).size).toBe(0);
});

test('multiple declarations and reassigned function declarations remain unresolved', () => {
  const inner = "function left(){const pick = ()=>{}; host.onDocument('keydown',pick);}";
  const other = "function right(){const pick = ()=>{}; host.onWindow('keydown',pick);}";
  expect(extract(inner + '\n' + other)).toEqual([
    ['keydown', 1, undefined],
    ['keydown', 2, undefined],
  ]);
  expect(
    extract("function move(){refresh()}; move = other; host.onDocument('input',move);")
  ).toEqual([['input', 1, undefined]]);
  expect(
    extract("function move(){refresh()}; const alias = move; host.onWindow('focus',alias);")
  ).toEqual([['focus', 1, 'move']]);
  expect(
    extract("function move(){refresh()}; {const move = handler; host.onWindow('focus',move);}")
  ).toEqual([['focus', 1, undefined]]);
});

test('a change to the event or binding gets a new preview even if a callback already has a check', () => {
  const preview = (before: string, after: string) =>
    previewReads(path, before, after, { 'panel.ts': names }, { cases: {} }).join('\n');
  expect(preview(input, '\n' + input)).toBe('');
  expect(preview(input, input.replace('pointermove', 'pointerdown'))).toContain(
    'pointerdown listener (move)'
  );
  expect(preview(input, input.replace('select(2)', 'select(3)'))).toContain('action-cases.json');
  expect(preview(input, '')).toContain('changed input handlers');
});

test('a later write or a second declaration can invalidate an unchanged binding', () => {
  const original = "function move(){refresh()}; host.onDocument('input',move);";
  for (const suffix of ['move = other;', 'function run(){function move(){}; move();}']) {
    const { listeners, inputs } = changedSites(path, original, original + suffix, names);
    expect(inputs).toContain('registration:input');
    expect(listeners).toHaveLength(1);
    expect(listeners[0]!.callback).toBeUndefined();
  }
});
