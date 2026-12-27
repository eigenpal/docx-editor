import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import cases from './action-cases.json';
import { compare, pendingInputs } from './action-coverage.ts';
import { handlerAttribution } from './action-handler-frames.ts';
import handlers from './action-handlers.json';
import { changedSites, sites } from './action-sites.ts';

const editor = 'packages/core/src/editor/';
const read = (name: string) => readFileSync(join(import.meta.dir, '../..', editor, name), 'utf8');

/** A stack frame at a position, or at a text that occurs once in the source. */
function frameAt(name: string, source: string, at: number | string) {
  if (typeof at === 'string') {
    expect(source.split(at).length, name + ': ' + at).toBe(2);
    at = source.indexOf(at);
  }
  const before = source.slice(0, at).split('\n');
  return editor + name + ':' + before.length + ':' + (before.at(-1)!.length + 1);
}

/** The members of `createKeys` and the ones that a frame at each `at…()` call can prove. */
function evidence(source: string, symbols = ['createKeys']) {
  const name = 'keys.ts';
  const attribution = handlerAttribution({ [name]: symbols }, () => source);
  const members = [...sites(name, source, symbols).inputs.keys()].filter((id) => id.includes('.'));
  const routes = members.map((id) => 'handler:' + name + ':' + id);
  const proven = Object.fromEntries(
    [...source.matchAll(/\bat\w+\(\)/g)].map(([text]) => {
      const frames = [frameAt(name, source, text)];
      const kept = attribution.witnessedRoutes(routes, frames);
      return [text.slice(2, -2), kept.map((id) => id.slice(id.indexOf('.', 16) + 1))];
    })
  );
  return { members: members.map((id) => id.slice(id.indexOf('.') + 1)), proven, attribution };
}

test('a frame proves only the returned callback that contains it', () => {
  const { members, proven, attribution } = evidence(`
    function createKeys() {
      atSetup();
      const helper = () => atHelper();
      const run = () => { later(() => atRun()); };
      const alias = run;
      return {
        down() { atDown(); },
        up: () => { atUp(); },
        ['press']: function () { atPress(); },
        run: alias as Handler,
      };
    }
    function outside() { atOutside(); }`);
  expect(members).toEqual(['down', 'up', 'press', 'run']);
  expect(proven).toEqual({
    Setup: [],
    Helper: [],
    Run: ['run'],
    Down: ['down'],
    Up: ['up'],
    Press: ['press'],
    Outside: [],
  });
  // No frame, and a name without a returned callback, prove nothing.
  const route = 'handler:keys.ts:createKeys.down';
  expect(attribution.witnessedRoutes([route], [])).toEqual([]);
  expect(attribution.witnessedRoutes([route + 'load'], [editor + 'keys.ts:7:20'])).toEqual([]);
});

test('a callback that no single function supplies stays a gap', () => {
  for (const [label, body, members] of [
    ['spread and computed keys', 'return { ...atA(), [key]() { atB(); } };', 2],
    ['a wrapped callback', 'return { a: wrap(() => atA()) };', 1],
    ['a reassigned variable', 'let a = () => atA(); a = other; return { a };', 1],
    ['a reassigned declaration', 'function a() { atA(); } a = other; return { a };', 1],
    ['a declaration set by a loop', 'function a() { atA(); } for (a of all); return { a };', 1],
    ['a declaration set by a pattern', 'function a() { atA(); } ({ x: a } = b); return { a };', 1],
    ['a repeated declaration', 'function a() { atA(); } { function a() {} } return { a };', 1],
    ['a declaration in another scope', '{ function a() { atA(); } } return { a };', 1],
    ['a parameter', 'return { hidden };', 1],
    ['an accessor', 'return { get a() { return atA(); } };', 1],
    ['a nested object', 'return { a: { b() { atA(); } } };', 1],
    ['another scope', 'function b() { const a = () => atA(); } return { a };', 1],
    ['a repeated local name', 'const a = () => atA(); { const a = () => atB(); } return { a };', 1],
    ['one function under two names', 'const run = () => atA(); return { a: run, b: run };', 2],
    [
      'one name from two returns',
      'if (x) return { a() { atA(); } }; return { a() { atB(); } };',
      1,
    ],
    ['a returned variable', 'const all = { a() { atA(); } }; return all;', 1],
    ['a wrapped object', 'return wrap({ a() { atA(); } });', 1],
  ] as const) {
    const result = evidence('function createKeys(hidden) { ' + body + ' }');
    expect([label, result.members.length]).toEqual([label, members]);
    expect([label, Object.values(result.proven).flat()]).toEqual([label, []]);
  }
  // Each unknown part has its own name, so a second one is a new gap.
  expect(evidence('const createKeys = () => ({ ...a, ...b });').members).toEqual([
    '[unknown 1]',
    '[unknown 2]',
  ]);
});

test('handlers without a returned object keep their one route', () => {
  for (const source of [
    'function createKeys() { return (event) => atA(); }',
    'function createKeys() { if (off) return null; return function () { atA(); }; }',
    'function createKeys() { const run = () => atA(); return run; }',
    'function createKeys() { function run() { atA(); } return run; }',
    'function onKeys() { return { a() { atA(); } }; }',
  ]) {
    const { members, attribution } = evidence(source, ['createKeys', 'onKeys']);
    expect(members, source).toEqual([]);
    const handler = 'handler:keys.ts:' + source.split(/[ (]/)[1];
    const frames = [frameAt('keys.ts', source, 'atA()')];
    expect(attribution.witnessedRoutes([handler], frames), source).toEqual([handler]);
  }
});

test('one frame verifies a callback and its factory for each supported form', () => {
  const handler = 'handler:keys.ts:createKeys';
  for (const body of [
    'return { up() { atUp(); } };',
    'return { up: () => atUp() };',
    'const up = () => atUp(); return { up };',
    'const run = () => atUp(); const alias = run; return { up: alias as Handler };',
    'function up() { atUp(); } return { up };',
    'return { up: run }; function run() { atUp(); }',
  ]) {
    const source = 'function createKeys() { ' + body + ' }';
    const { attribution } = evidence(source);
    const routes = [handler, handler + '.up'];
    expect(
      attribution.witnessedRoutes(routes, [frameAt('keys.ts', source, 'atUp()')]),
      body
    ).toEqual(routes);
  }
  // One function under two names still shows that a callback of the factory ran.
  const source = 'function createKeys() { const run = () => atUp(); return { a: run, b: run }; }';
  expect(
    evidence(source).attribution.witnessedRoutes(
      [handler, handler + '.a', handler + '.b'],
      [frameAt('keys.ts', source, 'atUp()')]
    )
  ).toEqual([handler]);
});

test('separate factories and nested handlers cannot share a returned callback', () => {
  const { proven, members } = evidence(
    `function createKeys() { return { on() { atKeys(); } }; }
     function createWheel() { return { on() { atWheel(); function onTick() { atTick(); } } }; }`,
    ['createKeys', 'createWheel', 'onTick']
  );
  expect(members).toEqual(['on', 'on']);
  // onTick is a registered handler of its own. Its frame proves only itself.
  expect(proven).toEqual({ Keys: ['on'], Wheel: ['on'], Tick: [] });
  // Two factories with one name cannot be told apart.
  const twice = evidence(
    `{ function createKeys() { return { on() { atA(); } }; } }
     { function createKeys() { return { on() { atB(); } }; } }`
  );
  expect(twice.proven).toEqual({ A: [], B: [] });
});

const CHORD = 'surface-direction-chord.ts';
const CLIPBOARD = 'surface-input.ts';
const chord = 'createDirectionChordHandler';
const clipboard = 'createClipboardHandlers';

const insert = (source: string, at: number, text: string) =>
  source.slice(0, at) + text + source.slice(at);

/** Positions in an engine factory. This doesn't use the code under test or the text of a body. */
function locate(name: string, source: string, factory: string) {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  function named(scope: ts.Node, id: string) {
    const found: { name: number; body: ts.Block }[] = [];
    (function visit(node: ts.Node) {
      const held = ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node);
      const run = held ? node.initializer : node;
      const label = (node as ts.NamedDeclaration).name;
      if (label?.getText(file) === id && run && ts.isFunctionLike(run) && 'body' in run)
        if (run.body && ts.isBlock(run.body))
          found.push({ name: label.getStart(file), body: run.body });
      ts.forEachChild(node, visit);
    })(scope);
    expect(found, name + ': ' + id).toHaveLength(1);
    return { name: found[0]!.name, body: found[0]!.body, start: found[0]!.body.getStart(file) + 1 };
  }
  const own = named(file, factory);
  return {
    name: own.name,
    start: own.start,
    /** The first position in the body of a callback. */
    member: (id: string) => named(own.body, id).start,
    /** The object that the factory returns. */
    returned() {
      const objects = own.body.statements
        .map((node) => (ts.isReturnStatement(node) ? node.expression : undefined))
        .filter((node) => !!node && ts.isObjectLiteralExpression(node));
      expect(objects, factory).toHaveLength(1);
      return objects[0] as ts.ObjectLiteralExpression;
    },
  };
}

test('the engine factories list each callback, and one cannot prove another', () => {
  const attribution = handlerAttribution(handlers, read);
  for (const [name, factory, members] of [
    [CHORD, chord, ['keydown', 'keyup', 'disarm']],
    [CLIPBOARD, clipboard, ['onCopy', 'onCut', 'onPaste']],
  ] as const) {
    const source = read(name);
    const factoryRoute = 'handler:' + name + ':' + factory;
    const all = members.map((member) => factoryRoute + '.' + member);
    const inputs = [...sites(name, source, handlers[name]).inputs.keys()];
    expect(inputs).toEqual(expect.arrayContaining(members.map((id) => factory + '.' + id)));
    const positions = locate(name, source, factory);
    for (const member of members) {
      const frames = [frameAt(name, source, positions.member(member))];
      // The factory route keeps its meaning: one of its callbacks ran.
      expect([...attribution.witnessedHandlers(frames)], member).toEqual([factoryRoute]);
      expect(attribution.witnessedRoutes([factoryRoute, ...all], frames)).toEqual([
        factoryRoute,
        factoryRoute + '.' + member,
      ]);
    }
  }
});

const route = (member: string) => 'handler:' + CHORD + ':' + chord + '.' + member;
const plain = { cases: {}, exclusions: {}, reviews: {} };

test('a new returned callback is a new gap, even when its sibling has a check', () => {
  const old = [route('keyup'), route('disarm')];
  const reads = new Map([['release', new Set([route('keyup')])]]);
  const release = {
    runner: 'reads',
    fixture: 'one paragraph',
    expected: 'direction changes on release',
    limits: 'one write',
    routes: [route('keyup')],
  };
  const manifest = { ...plain, cases: { release } };
  const results = new Map([['reads', reads]]);
  const report = compare(old, [...old, route('cancel')], manifest, manifest, results);
  expect(report.verified).toEqual([route('keyup')]);
  // An old gap stays visible without an error.
  expect(report.gaps).toEqual([route('disarm'), route('cancel')]);
  expect(report.errors).toEqual([
    'New gap: ' +
      route('cancel') +
      '. A check of another callback from createDirectionChordHandler does not cover cancel. Add this route to a case in scripts/bench/action-cases.json with a frame from cancel, or give a reason in exclusions. A frame counts only if one named function supplies cancel.',
  ]);
  // No frame can close a gap without a name, so its error asks for a different change.
  const unknown = route('[unknown 1]');
  expect(compare(old, [...old, unknown], manifest, manifest, results).errors).toEqual([
    'New gap: ' +
      unknown +
      '. No frame can verify this part of the object from createDirectionChordHandler. Return each callback as one named function, or give a reason in exclusions.',
  ]);
  // A case that claims the callback without its frame fails too.
  const claimed = { ...plain, cases: { release: { ...release, routes: [route('cancel')] } } };
  expect(compare(old, [...old, route('cancel')], plain, claimed, results).errors[0]).toBe(
    'Missing result check: release ' + route('cancel') + '. No evidence from release'
  );
});

test('a changed returned callback needs its own evidence or a review', () => {
  const before = read(CHORD);
  const positions = locate(CHORD, before, chord);
  const changed = (after: string) =>
    changedSites(editor + CHORD, before, after, handlers[CHORD]).inputs;
  const edit = (at: number) => changed(insert(before, at, ' void 0;'));
  const prior = { handlers, manifest: cases };
  const current = structuredClone(prior);
  current.manifest.cases.keyboardDirection.expected += ' Reworded.';
  const { routes, checks } = current.manifest.cases.keyboardDirection;
  const results = new Map([['reads', new Map(checks.map((check) => [check, new Set(routes)]))]]);
  const pending = (inputs: string[]) => pendingInputs(CHORD, inputs, prior, current, results);

  // The keyboard case runs keyup. A reworded case covers a keyup edit, but not disarm.
  const keyup = edit(positions.member('keyup'));
  expect(keyup).toEqual([chord, chord + '.keyup']);
  expect(pending(keyup)).toEqual([]);
  const disarm = edit(positions.member('disarm'));
  expect(disarm).toEqual([chord, chord + '.disarm']);
  expect(pending(disarm)).toEqual([chord + '.disarm']);
  const property = positions
    .returned()
    .properties.find((node) => node.name?.getText() === 'disarm')!;
  const rest = before.slice(property.end).replace(/^\s*,/, '');
  const removed = changed(before.slice(0, property.pos) + rest);
  expect(pending(removed)).toEqual([chord + '.disarm']);
  // Shared setup changes no returned callback. The factory route still asks for a check.
  const setup = edit(positions.start);
  expect(setup).toEqual([chord]);
  expect(pending(setup)).toEqual([]);
  // Each callback has one named function, so an edit outside the factory changes no input.
  expect(changed('void 0;\n' + before)).toEqual([]);
});

/** The changed inputs of one edit, and the ones left after a reworded case proves `proven`. */
function reworded(source: string, from: string, to: string, proven: string[]) {
  const name = 'keys.ts';
  expect(source.split(from), from).toHaveLength(2);
  const list = { [name]: ['createKeys'] };
  const { inputs } = changedSites(editor + name, source, source.replace(from, to), list[name]!);
  const routes = proven.map((id) => 'handler:' + name + ':' + id);
  const state = (expected: string) => {
    const keys = { runner: 'reads', fixture: 'one', expected, limits: 'one', routes };
    return { handlers: list, manifest: { ...plain, cases: { keys } } };
  };
  const results = new Map([['reads', new Map([['keys', new Set(routes)]])]]);
  return { inputs, pending: pendingInputs(name, inputs, state('old'), state('new'), results) };
}

test('a changed callback cannot pass with the evidence of its factory and sibling', () => {
  const sibling = 'const b = () => atB();';
  const proven = ['createKeys', 'createKeys.b'];
  for (const [label, body, left] of [
    ['a function declaration', 'function a() { atA(); } return { a, b };', ['a']],
    ['a variable', 'let a = () => atA(); return { a, b };', ['a']],
    ['two names', 'const run = () => atA(); return { a: run, c: run, b };', ['a', 'c']],
    ['a wrapper', 'const run = () => atA(); return { a: wrap(run), b };', ['a']],
    ['a spread', 'const all = { a: () => atA() }; return { ...all, b };', ['[unknown 1]']],
    ['a returned variable', 'const all = { a: () => atA(), b }; return all;', ['[unknown 1]']],
  ] as const) {
    const source = 'function createKeys() { ' + sibling + ' ' + body + ' }';
    const { inputs, pending } = reworded(source, 'atA()', 'atC()', proven);
    const members = left.map((member) => 'createKeys.' + member);
    expect([label, inputs]).toEqual([label, ['createKeys', ...members]]);
    expect([label, pending]).toEqual([label, members]);
  }
  // The supplier can be anywhere in the file.
  const run = 'function run() { atA(); } ';
  for (const [label, outside, left] of [
    ['a function', run + 'function createKeys() { return { a: run, b() {} }; }', ['a']],
    [
      'an alias',
      run + 'const other = run; function createKeys() { return { a: other, b() {} }; }',
      ['a'],
    ],
    [
      'two returns',
      run + 'function createKeys(x) { if (x) return { a: other }; return { a: run, b() {} }; }',
      ['a'],
    ],
    [
      'a builder',
      run + 'const build = () => ({ a: run }); function createKeys() { return build(); }',
      ['[unknown 1]'],
    ],
    [
      'a later assignment',
      'let run; run = () => atA(); function createKeys() { return { a: run, b() {} }; }',
      ['a'],
    ],
    [
      'an accessor',
      run + 'function createKeys() { return { get a() { return run; }, b() {} }; }',
      ['a'],
    ],
    [
      'several callbacks',
      run + 'function createKeys() { return { a: run, ...all, b() {} }; }',
      ['a', '[unknown 1]'],
    ],
  ] as const) {
    const members = left.map((member) => 'createKeys.' + member);
    const result = reworded(outside, 'atA()', 'atC()', proven);
    expect([label, result]).toEqual([label, { inputs: members, pending: members }]);
  }
  // The same edit changes no input when each callback has one named function in the factory.
  const other = run + 'function createKeys() { return { a() {}, b() {} }; }';
  expect(reworded(other, 'atA()', 'atC()', proven)).toEqual({ inputs: [], pending: [] });
  // An edit of the sibling leaves nothing when one function supplies each callback.
  const named =
    'function createKeys() { function a() { atA(); } ' + sibling + ' return { a, b }; }';
  expect(reworded(named, 'atB()', 'atC()', proven)).toEqual({ inputs: proven, pending: [] });
});

test('any edit to the file changes a callback that no single function supplies', () => {
  const inFactory = 'function run() {} function createKeys() { return { a() {} }; }\n';
  const outside = inFactory.replace('a() {}', 'a: run');
  const changes = (before: string, after: string) => {
    const { inputs, unresolved } = changedSites(editor + 'keys.ts', before, after, ['createKeys']);
    return { inputs, unresolved };
  };
  const a = ['createKeys.a'];
  expect(changes(outside, '// One comment.\n' + outside)).toEqual({ inputs: a, unresolved: a });
  // Git output can lack the last line break. That difference is not an edit.
  expect(changes(outside.trimEnd(), outside)).toEqual({ inputs: [], unresolved: [] });
  // The diagnosis is about the changed file, and the base still counts for the comparison.
  const both = ['createKeys', ...a];
  expect(changes(inFactory, outside)).toEqual({ inputs: both, unresolved: a });
  expect(changes(outside, inFactory)).toEqual({ inputs: both, unresolved: [] });
});

test('an exclusion can pass to another unnamed part, but that edit needs a review', () => {
  const name = 'keys.ts';
  const list = { [name]: ['createKeys'] };
  const keys = (parts: string) => 'function createKeys() { return { ' + parts + ' }; }';
  const routes = (source: string) =>
    [...sites(name, source, list[name]).inputs.keys()].map((id) => 'handler:' + name + ':' + id);
  const factory = 'handler:keys.ts:createKeys';
  const exclusions = { [factory]: 'No check.', [factory + '.[unknown 1]']: 'Only a.' };
  const state = { handlers: list, manifest: { ...plain, exclusions } };
  const before = keys('...a');
  for (const [parts, gaps, members] of [
    // The number follows the order, so the comparison of routes alone finds no gap for b.
    ['...b', [], ['[unknown 1]']],
    ['...b, ...a', ['New gap: ' + factory + '.[unknown 2].'], ['[unknown 1]', '[unknown 2]']],
    // A name never takes over the exclusion of an unnamed part.
    [
      'b() {}',
      ['Invalid exclusion: ' + factory + '.[unknown 1]', 'New gap: ' + factory + '.b.'],
      ['[unknown 1]', 'b'],
    ],
  ] as const) {
    const after = keys(parts);
    const { manifest } = state;
    const { errors } = compare(routes(before), routes(after), manifest, manifest, new Map());
    expect(errors, parts).toHaveLength(gaps.length);
    gaps.forEach((gap, index) => expect(errors[index]).toStartWith(gap));
    const { inputs } = changedSites(editor + name, before, after, list[name]);
    expect(pendingInputs(name, inputs, state, state, new Map())).toEqual([
      'createKeys',
      ...members.map((member) => 'createKeys.' + member),
    ]);
  }
});

test('each case that names a returned callback also names its factory', () => {
  // A change to a callback changes its factory too. One reworded case must cover both.
  for (const [id, { routes }] of Object.entries(cases.cases) as [string, { routes: string[] }][])
    for (const claimed of routes) {
      const factory = /^(handler:[^:]+:\w+)\./.exec(claimed)?.[1];
      if (factory) expect(routes, id + ' ' + claimed).toContain(factory);
    }

  const before = read(CLIPBOARD);
  const cut = locate(CLIPBOARD, before, clipboard).member('onCut');
  const after = insert(before, cut, ' void 0;');
  const { inputs } = changedSites(editor + CLIPBOARD, before, after, handlers[CLIPBOARD]);
  expect(inputs).toEqual([clipboard, clipboard + '.onCut']);
  const prior = { handlers, manifest: cases };
  const current = structuredClone(prior);
  current.manifest.cases.clipboardCut.expected += ' Reworded.';
  const { routes, checks } = current.manifest.cases.clipboardCut;
  const results = new Map([['reads', new Map(checks.map((check) => [check, new Set(routes)]))]]);
  expect(pendingInputs(CLIPBOARD, inputs, prior, current, results)).toEqual([]);
});

test('an added clipboard callback is one new gap when its siblings have results', () => {
  const before = read(CLIPBOARD);
  const prefix = 'handler:' + CLIPBOARD + ':' + clipboard;
  const routes = (source: string) =>
    [...sites(CLIPBOARD, source, handlers[CLIPBOARD]).inputs.keys()]
      .filter((id) => id.startsWith(clipboard))
      .map((id) => 'handler:' + CLIPBOARD + ':' + id);
  const old = routes(before);
  const { clipboard: copy, clipboardCut, nativeCaret } = cases.cases;
  const manifest = { ...plain, cases: { copy, clipboardCut, nativeCaret } };
  const claims = Object.values(manifest.cases);
  // The cases name each present callback, and this test supplies their results.
  const siblings = ['.onCopy', '.onCut', '.onPaste'].map((member) => prefix + member);
  const claimed = claims.flatMap((item): string[] => item.routes);
  expect(claimed).toEqual(expect.arrayContaining([prefix, ...siblings]));
  const others = claimed.filter((id) => !id.startsWith(prefix));
  const rows = claims.flatMap((item) =>
    item.checks.map((check) => [check, new Set<string>(item.routes)] as const)
  );
  const results = new Map([['reads', new Map(rows)]]);
  const errors = (source: string) =>
    compare([...old, ...others], [...routes(source), ...others], manifest, manifest, results)
      .errors;
  expect(errors(before)).toEqual([]);
  const object = locate(CLIPBOARD, before, clipboard).returned();
  const [error, ...rest] = errors(insert(before, object.getStart() + 1, ' onDrop() {},'));
  expect(error).toStartWith('New gap: ' + prefix + '.onDrop. ');
  expect(rest).toEqual([]);
});

test('a line break inside a factory declaration changes the factory route and no callback', () => {
  const before = read(CHORD);
  const after = insert(before, locate(CHORD, before, chord).name, '\n');
  const { inputs } = changedSites(editor + CHORD, before, after, handlers[CHORD]);
  expect(inputs).toEqual([chord]);
});
