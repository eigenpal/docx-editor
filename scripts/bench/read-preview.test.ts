import { expect, test } from 'bun:test';
import { previewReads, sourcePath } from './read-preview.ts';
import { changedSites } from './action-sites.ts';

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
