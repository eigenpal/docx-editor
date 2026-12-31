// A field result can hold bookmark markers: `w:bookmarkStart` (CT_Bookmark, ECMA-376 Part 1,
// 17.13.6.2) and `w:bookmarkEnd` (CT_MarkupRange, 17.13.6.1) in `w:fldSimple` (CT_SimpleField,
// 17.16.19) or between the characters of a `w:fldChar` field (17.16.18). An edit of the whole
// field must do to them what the same edit does around plain text.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { serializeOoxmlPart, type TreeDocOp } from '@docx-editor.dev/core/store';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { mountAnchorEditor } from './scroll-to-anchor-fixture.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const START = '<w:bookmarkStart w:id="1" w:name="Client"/>';
const END = '<w:bookmarkEnd w:id="1"/>';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const mark = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const HOLDERS = {
  text: (result: string) => result,
  'simple field': (result: string) =>
    `<w:fldSimple w:instr=" DOCPROPERTY Client ">${result}</w:fldSimple>`,
  'link in a simple field': (result: string) =>
    `<w:fldSimple w:instr=" DOCPROPERTY Client "><w:hyperlink w:anchor="Other">${result}</w:hyperlink></w:fldSimple>`,
  'complex field': (result: string) =>
    `${mark('begin')}<w:r><w:instrText> DOCPROPERTY Client </w:instrText></w:r>` +
    `${mark('separate')}${result}${mark('end')}`,
  'simple field in a complex field': (result: string) =>
    `${mark('begin')}<w:r><w:instrText> QUOTE </w:instrText></w:r>${mark('separate')}` +
    `<w:fldSimple w:instr=" DOCPROPERTY Client ">${result}</w:fldSimple>${mark('end')}`,
} as const;
type Holder = keyof typeof HOLDERS;
/** No text can go in the place of this field, because that place is in the outer result. */
const NESTED: Holder = 'simple field in a complex field';

/** `[` is the start of the bookmark and `]` is the end. `{` and `}` hold the field. */
function paragraph(shape: string, holder: Holder): string {
  const inline = (part: string) =>
    [...part.matchAll(/\[|\]|[^[\]]+/g)]
      .map(([piece]) => (piece === '[' ? START : piece === ']' ? END : run(piece)))
      .join('');
  const [before, rest] = shape.split('{') as [string, string];
  const [result, after] = rest.split('}') as [string, string];
  return `<w:p>${inline(before)}${HOLDERS[holder](inline(result))}${inline(after)}</w:p>`;
}

/** The saved body in the notation of `paragraph`, without the field and the run edges. */
function shown(editor: DocxEditorInstance): string {
  const xml = serializeOoxmlPart(editor.surface!.session.part());
  return [...xml.matchAll(/<w:bookmark(Start|End)[^>]*>|<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)]
    .map(([, marker, text]) => (marker ? (marker === 'Start' ? '[' : ']') : text))
    .join('');
}

const EDITS = {
  replace: (editor) =>
    editor.exec({ type: 'replaceMatch', match: editor.findMatches('cat')[0]!, text: 'dog' }),
  delete: (editor) => {
    const match = editor.findMatches('cat')[0]!;
    const op: TreeDocOp = {
      op: 'deleteText',
      paragraphId: match.blockId,
      start: match.start,
      end: match.start + match.length,
    };
    return editor.surface!.applyAutomationOps(() => [op], { kind: 'body' });
  },
  'type over': (editor) => {
    const { blockId: paragraphId, start, length } = editor.findMatches('cat')[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: start },
      head: { paragraphId, offset: start + length },
    });
    return editor.exec({ type: 'insertText', text: 'dog' });
  },
} satisfies Record<string, (editor: DocxEditorInstance) => unknown>;

const SHAPES: Record<string, Record<keyof typeof EDITS, string>> = {
  'a {[cat]} z': { replace: 'a [dog] z', delete: 'a  z', 'type over': 'a dog z' },
  '{[cat]}': { replace: '[dog]', delete: '', 'type over': 'dog' },
  'a {[cat} z]': { replace: 'a [dog z]', delete: 'a [ z]', 'type over': 'a [dog z]' },
  '[a {cat]} z': { replace: '[a dog] z', delete: '[a ] z', 'type over': '[a ]dog z' },
  'a {[c]at} z': { replace: 'a [dog] z', delete: 'a  z', 'type over': 'a dog z' },
  'a {c[at]} z': { replace: 'a dog z', delete: 'a  z', 'type over': 'a dog z' },
  'a {c[a]t} z': { replace: 'a dog z', delete: 'a  z', 'type over': 'a dog z' },
  'a {c[at} z]': { replace: 'a dog[ z]', delete: 'a [ z]', 'type over': 'a [dog z]' },
  '[a {c]at} z': { replace: '[a dog] z', delete: '[a ] z', 'type over': '[a ]dog z' },
  'a {[]cat} z': { replace: 'a []dog z', delete: 'a [] z', 'type over': 'a []dog z' },
  'a {cat[]} z': { replace: 'a dog[] z', delete: 'a [] z', 'type over': 'a []dog z' },
  'a [{cat}] z': { replace: 'a [dog] z', delete: 'a  z', 'type over': 'a dog z' },
};

function mount(body: string): DocxEditorInstance {
  const mounted = mountAnchorEditor(docx(body), { author: 'Grace' });
  cleanups.push(mounted.destroy);
  return mounted.editor as DocxEditorInstance;
}

for (const holder of Object.keys(HOLDERS) as Holder[]) {
  describe(`a bookmark in ${holder}`, () => {
    for (const [shape, results] of Object.entries(SHAPES)) {
      // This bookmark is around the outer field, which stays.
      if (holder === NESTED && shape === 'a [{cat}] z') continue;
      test(shape, async () => {
        for (const edit of Object.keys(EDITS) as (keyof typeof EDITS)[]) {
          if (holder === NESTED && edit === 'replace') continue;
          const editor = mount(paragraph(shape, holder));
          const before = serializeOoxmlPart(editor.surface!.session.part());
          EDITS[edit](editor);
          expect(`${edit}: ${shown(editor)}`).toBe(`${edit}: ${results[edit]}`);
          const reopened = mount('<w:p/>');
          await reopened.load(new Uint8Array(await editor.save()));
          expect(shown(reopened)).toBe(results[edit]);
          expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
          expect(serializeOoxmlPart(editor.surface!.session.part())).toBe(before);
        }
      });
    }

    if (holder === NESTED) return;
    test('text typed beside it leaves the markers where they are', () => {
      const editor = mount(paragraph('a {[cat]} z', holder));
      const { blockId: paragraphId, start, length } = editor.findMatches('cat')[0]!;
      const insert = (offset: number, text: string): TreeDocOp => ({
        op: 'insertText',
        paragraphId,
        offset,
        text,
      });
      editor.surface!.applyAutomationOps(() => [insert(start + length, 'y'), insert(start, 'x')], {
        kind: 'body',
      });
      // Text typed at the start of a bookmark in plain text joins it.
      expect(shown(editor)).toBe(holder === 'text' ? 'a [xcat]y z' : 'a x[cat]y z');
    });
  });
}

test('a deletion across paragraphs keeps a bookmark in a field only when it ends later', () => {
  for (const [end, expected] of [
    [0, 'a [one] two'],
    [3, 'a  two'],
  ] as const) {
    const editor = mount(
      `<w:p>${run('a ')}${HOLDERS['simple field'](START + run('cat'))}</w:p>` +
        `<w:p>${run('one')}${END}${run(' two')}</w:p>`
    );
    const { blockId, start } = editor.findMatches('cat')[0]!;
    const second = editor.findMatches('one')[0]!.blockId;
    editor.surface!.setSelection({
      anchor: { paragraphId: blockId, offset: start },
      head: { paragraphId: second, offset: end },
    });
    expect(editor.surface!.deleteSelection()).toBe(true);
    expect(shown(editor)).toBe(expected);
  }
});
