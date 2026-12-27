import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { previewReads, previewReport, sourcePath } from './read-preview.ts';
import { changedSites } from './action-sites.ts';
import { reads } from './read-registry.ts';
import { registryProblems } from './read-registry-check.ts';

const path = 'packages/react/src/editor/useBookmarks.ts';
const cases = { dialog: { callers: [path + ':query:bookmarks'] } };
function preview(after: string, before = '') {
  return previewReads(path, before, after, {}, { cases });
}

test('show the caller, duplicate, scenario and owner while the mounted checks run', () => {
  const read = "editor?.query({ type:'bookmarks' })";
  const single = 'const read = () => ' + read;
  const duplicate = 'const read = () => (' + read + ',\n' + read + ')';
  const lines = preview(duplicate, single);
  expect(lines).toHaveLength(2);
  expect(lines[0]).toContain(path + ':1 possible duplicate query:bookmarks');
  expect(lines[1]).toContain(path + ':2 possible duplicate query:bookmarks');
  expect(lines[0]).toContain('dialog');
  expect(lines[0]).toContain('surface-bookmarks.ts#createSurfaceBookmarks');
  expect(preview('\n' + duplicate, duplicate)).toEqual([]);
  expect(preview(single, duplicate)).toEqual([]);
  const separate = preview('function A(){' + read + '} function B(){' + read + '}');
  expect(separate.join()).not.toContain('duplicate');
});

test('report a changed selector or subscription without claiming runtime evidence', () => {
  const after =
    "const get = (s) => s.pages; useEditorState(get);\neditor.on('selectionChange', refresh)";
  const lines = preview(after);
  expect(lines[0]).toContain('selector:useEditorState');
  expect(lines[0]).toContain('No matching caller');
  expect(lines[1]).toContain('subscribe:selectionChange');
  expect(preview(after, after.replace('s.pages', 's.count'))).toHaveLength(1);
  expect(preview("navigator.permissions.query({name:'clipboard-read'})")).toEqual([]);
});

test('flag collection requests, copies and imports without expanding the runtime consumer inventory', () => {
  const reads =
    "import { storyParagraphs as walk } from './story-blocks';\nwalk(root);\nsession.paragraphIdsIn(body);";
  const result = preview(reads);
  expect(result).toHaveLength(2);
  expect(result[0]).toContain('story-blocks.ts#storyParagraphs');
  expect(result[1]).toContain('surface-scope.ts#storyParagraphOrder');
  expect(changedSites(path, '', reads).consumers).toHaveLength(0);
  const old = 'const ids = storyParagraphOrder(session, scope)';
  expect(preview(old + '.slice()', old)[0]).toContain('collection:storyParagraphOrder');
  expect(preview('const ids = [...storyParagraphOrder(session, scope)]', old)).toHaveLength(1);
  expect(preview('session.paragraphIds();session.paragraphIds()')[0]).toContain(
    'possible duplicate'
  );
});

test('keep untrusted text and query arguments out of the preview', () => {
  const result = preview("editor.query({type:'search',text:'private contents'})");
  expect(result.join()).not.toContain('private contents');
  expect(preview("editor.query({type:'bad\\nlabel'})")[0]).toContain('dynamic read');
  expect(preview('const {query: lookup} = e; lookup(payload)')[0]).toContain('query:dynamic');
  const handlers = { 'gesture.ts': ['move'] };
  const source = 'function move(){click()}';
  expect(
    previewReads(
      'packages/core/src/editor/gesture.ts',
      source,
      source.replace('click', 'stop'),
      handlers,
      { cases }
    )[0]
  ).toContain('changed input handlers');
});

test('preview .ts and .tsx files in the source directories that the action inventory checks', () => {
  for (const name of [path, 'packages/vue/src/editor/view.ts', 'packages/core/src/editor/slot.tsx'])
    expect(sourcePath(name)).toBe(true);
  for (const name of [
    'packages/private/src/test.ts',
    'packages/core/src/../../file.ts',
    'packages/react/src/test.spec.tsx',
    'packages/core/src/__tests__/fake.ts',
    'packages/vue/src/view.css',
    'packages/core/src/a\nb.ts',
  ])
    expect(sourcePath(name)).toBe(false);
});

test('two local variables can request the same data', () => {
  for (const read of ["editor.query({type:'bookmarks'})", 'session.paragraphIds()']) {
    const before = 'function read(){const a=' + read + ';}';
    const after = 'function read(){const a=' + read + ';\nconst b=' + read + ';}';
    expect(preview(after, before)[0]).toContain(':2 possible duplicate');
    expect(preview(after)[0]).toContain(':1 possible duplicate');
    expect(preview('const a=()=>' + read + '; const b=()=>' + read).join()).not.toContain(
      'duplicate'
    );
  }
});
test('a later argument and a wrapped copy affect a collection read', () => {
  const text = "const scope={kind:'body'}; storyParagraphOrder(session,scope)";
  expect(preview(text, text.replace('body', 'notesPart'))[0]).toContain(
    'collection:storyParagraphOrder'
  );
  expect(preview('(documentOrder(layout)).slice()', 'documentOrder(layout)')).toHaveLength(1);
});
test('keep case names on one line and limit handler advice to core editor sources', () => {
  const result = previewReads(
    path,
    '',
    "ed.query({type:'bookmarks'})",
    {},
    { cases: { 'a\nb': cases.dialog } }
  );
  expect(result.join()).not.toContain('\n');
  expect(preview("document.addEventListener('focus', refresh)")).toEqual([]);
});

test('the first function and its file have separate read scopes', () => {
  const read = "editor.query({type:'bookmarks'})";
  const lines = preview('function read(){return ' + read + '}\nconst external=' + read);
  expect(lines).toHaveLength(2);
  expect(lines.join()).not.toContain('duplicate');
});

// The paths and names come from the registry. The source text is generated.
function owner(id: keyof typeof reads) {
  const [file, name] = reads[id].owner.split('#') as [string, string];
  return {
    name,
    path: 'packages/core/src/' + file,
    test: 'bun test ./packages/core/src/' + reads[id].test,
  };
}
const notes = owner('store.noteDefinitions');
const helper = 'function helper() { return 1; }\n';
const lookup = 'export function ' + notes.name + '() { return helper(); }\n';
const report = (after: string, before = helper + lookup, file = notes.path, handlers = {}) =>
  previewReport(file, before, after, handlers, { cases: {} });
const quiet = [notes.path + ' no changed reads detected.'];
const missing =
  notes.path +
  ' does not declare ' +
  notes.name +
  ', the registered owner of store.noteDefinitions.';

test('name the registered test for a change inside or outside a read owner', () => {
  const role = notes.name + ', the registered owner of store.noteDefinitions. ';
  const run = 'Run its registered test: ' + notes.test;
  expect(report(helper + lookup.replace('helper()', 'helper() + 1'))).toEqual([
    notes.path + ' changed ' + role + run,
  ]);
  expect(report(helper.replace('1', '2') + lookup)).toEqual([
    notes.path + ' changed outside ' + role + run,
  ]);
  expect(report(helper + lookup.replace('function', 'const').replace('() {', '= () => {'))).toEqual(
    [notes.path + ' changed ' + role + run]
  );
});

test('ignore an unchanged owner file and comments between its statements', () => {
  expect(report(helper + lookup)).toEqual(quiet);
  expect(report(helper + '\n/** ' + lookup.trim() + ' */\n' + lookup + '// done\n')).toEqual(quiet);
});

test('ask for a registry update when only another kind of declaration keeps the owner name', () => {
  const renamed = lookup.replace(notes.name, 'renamedLookup');
  for (const other of [
    '',
    '// ' + lookup,
    'const text = ' + JSON.stringify(lookup) + ';',
    'type ' + notes.name + ' = string;',
    'function outer() { const ' + notes.name + ' = 1; return ' + notes.name + '; }',
    'import { other as ' + notes.name + " } from './other';",
    'export type { ' + notes.name + " } from './moved';",
    'export { type ' + notes.name + " } from './moved';",
    'export { ' + notes.name + " as other } from './moved';",
    "export * as moved from './moved';",
  ]) {
    const lines = report(helper + renamed + other);
    expect(lines, other).toHaveLength(1);
    expect(lines[0]).toStartWith(missing);
    expect(lines[0]).toContain('Update scripts/bench/read-registry.ts and restart the watcher.');
    expect(lines[0]).toEndWith('bun test ./scripts/bench/read-registry.test.ts');
    expect(lines[0]).not.toContain(notes.test);
  }
  const deleted = report('');
  expect(deleted).toHaveLength(1);
  expect(deleted[0]).toStartWith(notes.path + ' is deleted or empty and does not declare ');
});

test('an owner that the file exports from another declaration is not missing', () => {
  const role = notes.name + ', the registered owner of store.noteDefinitions. ';
  const commands =
    'Run the registry check and its registered test: ' +
    notes.test.replace('bun test ', 'bun test ./scripts/bench/read-registry.test.ts ');
  for (const other of [
    'export { ' + notes.name + " } from './moved';",
    'export { moved as ' + notes.name + " } from './moved';",
    'import { ' + notes.name + " } from './moved'; export { " + notes.name + ' };',
    'export { helper as ' + notes.name + ' };',
  ])
    expect(report(helper + other), other).toEqual([
      notes.path + ' exports ' + role + 'Another declaration defines it. ' + commands,
    ]);
  // The other file can hold the owner, or not, so the preview must not claim that it does.
  const wildcard = report(helper + "export * from './moved';");
  expect(wildcard.join()).not.toContain('Another declaration defines it');
  expect(wildcard).toEqual([
    notes.path +
      ' can export ' +
      role +
      'Its `export *` does not show whether another file defines it. ' +
      commands,
  ]);
  // A declaration with a separate export list is still a declaration.
  const separate = lookup.replace('export ', '') + 'export { ' + notes.name + ' };';
  expect(report(helper + separate)[0]).toStartWith(notes.path + ' changed ' + notes.name);
});

test('the preview and the registry check agree on a re-export and a missing owner', async () => {
  const root = mkdtempSync(join(tmpdir(), 'read-preview-registry-'));
  const { test: file } = reads['store.noteDefinitions'];
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const [good, bad] = ['store/store/good.ts', 'store/store/bad.ts'];
  const texts = {
    [good]: 'export { ' + notes.name + " } from './moved.ts';",
    [bad]: helper,
  };
  try {
    write('packages/core/src/' + file, '');
    write('packages/core/src/store/store/moved.ts', lookup);
    write('packages/core/src/' + good, texts[good]!);
    write('packages/core/src/' + bad, texts[bad]!);
    const check = (path: string) =>
      registryProblems({ entry: { owner: path + '#' + notes.name, test: file } }, root);
    expect(await check(good)).toEqual([]);
    expect(report(texts[good]!)[0]).not.toContain('does not declare');
    expect(await check(bad)).toEqual([expect.stringContaining('no runtime export ' + notes.name)]);
    expect(report(texts[bad]!)[0]).toStartWith(missing);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('do not call an owner missing while the file has a syntax error', () => {
  expect(report(helper + 'export function (' + lookup)).toEqual([
    notes.path + ' has a syntax error. Fix it and save again to check ' + notes.name + '.',
  ]);
});

test('report each owner in a file with several registry entries', () => {
  const [order, position] = [owner('layout.order'), owner('layout.position')];
  expect(order.path).toBe(position.path);
  const declare = ({ name }: typeof order) => 'export function ' + name + '() { return 1; }\n';
  const before = declare(order) + declare(position);
  const lines = report(before.replace('1', '2'), before, order.path);
  expect(lines).toHaveLength(2);
  expect(lines[0]).toContain(' changed ' + order.name + ', the registered owner of layout.order.');
  expect(lines[1]).toContain(
    ' changed outside ' + position.name + ', the registered owner of layout.position.'
  );
  const partial = report(declare(order), before, order.path);
  expect(partial[0]).toContain(' changed outside ' + order.name);
  expect(partial[1]).toContain(' does not declare ' + position.name);
});

test('an owner name in another file gets no registered test', () => {
  const page = owner('editor.page').name;
  const code = 'export function ' + page + '() { return 1; }\nfunction ' + notes.name + '() {}';
  for (const file of [path, notes.path.replace('.ts', '-merge.ts'), notes.path + 'x'])
    expect(report(code, '', file)).toEqual([file + ' no changed reads detected.']);
});

test('an owner suggestion keeps other messages and adds no consumer command', () => {
  const { path: file, name, test: command } = owner('editor.bookmarks');
  const handlers = { [file.slice('packages/core/src/editor/'.length)]: ['move'] };
  const before = 'function move() { stop(); }\nexport function ' + name + '() {}\n';
  const input = report(before.replace('stop', 'go'), before, file, handlers);
  const suggestion =
    file + ' changed outside ' + name + ', the registered owner of editor.bookmarks. ';
  const consumers = 'Use bun run bench:actions --consumers to check runtime evidence.';
  expect(input).toEqual([
    file + ' changed input handlers. Check action-handlers.json and the affected cases.',
    consumers,
    suggestion + 'Run its registered test: ' + command,
  ]);
  const read = report(before + "editor.query({ type: 'bookmarks' });", before, file);
  expect(read).toHaveLength(3);
  expect(read[0]).toContain('query:bookmarks');
  expect(read[1]).toBe(consumers);
  expect(report(before + 'const added = 1;', before, file).join()).not.toContain('--consumers');
});

test('the preview finds each registered owner in its source file', () => {
  const root = resolve(import.meta.dir, '../..');
  for (const id of Object.keys(reads) as (keyof typeof reads)[]) {
    const { path: file, name } = owner(id);
    const source = readFileSync(join(root, file), 'utf8');
    const lines = previewReads(file, source, source + '\nconst added = 1;', {}, { cases: {} });
    expect(lines.join('\n'), id).toContain(
      ' changed outside ' + name + ', the registered owner of ' + id + '.'
    );
  }
});

// The watcher reads Git and the working directory, so it runs in a small separate repository.
test('the watcher prints the registered test and names a deleted owner file', async () => {
  const root = mkdtempSync(join(tmpdir(), 'read-preview-'));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        ...['user.name=Test', 'user.email=test@example.invalid', 'commit.gpgSign=false'].flatMap(
          (value) => ['-c', value]
        ),
        ...['-c', 'core.hooksPath=/dev/null', ...args],
      ],
      { cwd: root, env }
    );
  const write = (name: string, text: string) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  try {
    const gone = owner('layout.order');
    for (const adapter of ['react', 'vue']) write('packages/' + adapter + '/src/index.ts', '');
    write('scripts/bench/action-handlers.json', '{}');
    write('scripts/bench/action-cases.json', '{"cases":{}}');
    write(notes.path, helper + lookup);
    write(gone.path, 'export function ' + gone.name + '() {}\n');
    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'base');
    write(notes.path, helper + lookup.replace('helper()', '2'));
    rmSync(join(root, gone.path));
    const module = JSON.stringify(join(import.meta.dir, 'read-preview.ts'));
    const child = Bun.spawn(
      [
        process.execPath,
        '-e',
        `const { watchReads } = await import(${module});
        const seen = new Set();
        const close = watchReads((line) => {
          console.log(line);
          for (const path of ${JSON.stringify([notes.path, gone.path])})
            if (line.startsWith(path)) seen.add(path);
          if (seen.size === 2) setTimeout(() => { close(); process.exit(0); }, 50);
        });`,
      ],
      { cwd: root, env, stdout: 'pipe', stderr: 'pipe', timeout: 20000 }
    );
    const [output, errors] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(await child.exited, errors).toBe(0);
    expect(output).toContain(notes.path + ' changed ' + notes.name);
    expect(output).toContain('Run its registered test: ' + notes.test + '\n');
    expect(output).toContain(gone.path + ' is deleted or empty and does not declare ' + gone.name);
    expect(output).not.toContain('--consumers');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
