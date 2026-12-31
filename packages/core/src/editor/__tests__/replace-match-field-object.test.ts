// `replaceMatch` on a field whose result holds more than the matched text.
//
// Replacing a match on a field result removes the whole field. `w:fldSimple` (CT_SimpleField,
// ECMA-376 Part 1 §17.16.19) holds its result as children, so a picture or a tracked object in
// it went with the field, and a view that hides the tracked change never showed the loss.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import {
  collectReviewItems,
  findNode,
  revisionItemsOf,
  serializeOoxmlPart,
} from '@docx-editor.dev/core/store';
import type { EditorModule, ReviewDisplayMode } from '../../contracts/modules.ts';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { mountAnchorEditor, replacePart } from './scroll-to-anchor-fixture.ts';
import { storyParityDocx } from './story-parity-fixture.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const REVIEW: EditorModule = {
  id: 'review',
  review: {
    displayModes: ['all-markup', 'proposed', 'original'],
    collectReviewItems,
    revisionItemsOfParagraph: (part, paragraphId) => {
      const paragraph = findNode(part, paragraphId);
      if (!paragraph || paragraph.kind !== 'paragraph') return [];
      return revisionItemsOf({ ...part, root: paragraph });
    },
  },
};

const STAMP = 'w:id="77" w:author="Ada" w:date="2026-01-05T10:00:00Z"';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const PICTURE =
  '<w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
  '<wp:extent cx="914400" cy="914400"/><wp:docPr id="7" name="Kept"/>' +
  '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="x"/></a:graphic>' +
  '</wp:inline></w:drawing>';
const OBJECTS = {
  picture: `<w:r>${PICTURE}</w:r>`,
  'alternate content':
    '<w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
    'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
    `<mc:Choice Requires="wps">${PICTURE}</mc:Choice></mc:AlternateContent></w:r>`,
  equation:
    '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>q</m:t></m:r></m:oMath>',
  symbol: '<w:r><w:sym w:font="Wingdings" w:char="F04A"/></w:r>',
} as const;
type ObjectName = keyof typeof OBJECTS;
const objectNames = Object.keys(OBJECTS) as ObjectName[];

const tracked = (name: 'ins' | 'del' | 'moveTo' | 'moveFrom', content: string) =>
  `<w:${name} ${STAMP}>${content}</w:${name}>`;
const simple = (result: string) =>
  `<w:fldSimple w:instr=" DOCPROPERTY Client ">${result}</w:fldSimple>`;
const mark = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const complex = (result: string) =>
  `${mark('begin')}<w:r><w:instrText> DOCPROPERTY Client </w:instrText></w:r>` +
  `${mark('separate')}${result}${mark('end')}`;

function mount(field: string, view: ReviewDisplayMode = 'all-markup') {
  const mounted = mountAnchorEditor(docx(`<w:p>${run('a ')}${field}${run(' z')}</w:p>`), {
    author: 'Grace',
    modules: [REVIEW],
    reviewDisplayMode: view,
  });
  cleanups.push(mounted.destroy);
  const editor = mounted.editor as DocxEditorInstance;
  const [match] = editor.findMatches('cat');
  return {
    editor,
    command: { type: 'replaceMatch' as const, match: match!, text: 'dog' },
    xml: () => serializeOoxmlPart(editor.surface!.session.part()),
  };
}

const REFUSED = {
  ok: false,
  code: 'unsupported',
  reason: 'the field also holds an object, such as a picture; edit the field instead',
};

describe('replacing a field that also holds an object', () => {
  for (const view of ['all-markup', 'proposed', 'original'] as const) {
    for (const change of ['ins', 'del', 'moveTo', 'moveFrom'] as const) {
      test(`a tracked ${change} object in a simple field is kept in the ${view} view`, () => {
        for (const name of objectNames) {
          const { editor, command, xml } = mount(
            simple(run('cat') + tracked(change, OBJECTS[name])),
            view
          );
          const before = xml();
          expect(editor.can(command)).toEqual(REFUSED);
          expect(editor.exec(command)).toEqual(REFUSED);
          expect(xml()).toBe(before);
          expect(editor.can({ type: 'undo' }).ok).toBe(false);
        }
      });
    }
  }

  test('an untracked object in a simple field is kept too', () => {
    for (const name of objectNames) {
      const { editor, command, xml } = mount(simple(run('cat') + OBJECTS[name]));
      const before = xml();
      expect(editor.exec(command)).toEqual(REFUSED);
      expect(xml()).toBe(before);
    }
  });

  test('an object deeper in the result is found', () => {
    const { editor, command } = mount(
      simple(`<w:hyperlink w:anchor="x">${run('cat')}${OBJECTS.picture}</w:hyperlink>`)
    );
    expect(editor.exec(command)).toEqual(REFUSED);
  });

  test('a complex field is refused only when the edit removes the object', () => {
    for (const name of ['alternate content', 'symbol'] as const) {
      const { editor, command, xml } = mount(complex(run('cat') + OBJECTS[name]));
      const before = xml();
      expect(editor.exec(command)).toEqual(REFUSED);
      expect(xml()).toBe(before);
    }
    const { editor, command, xml } = mount(complex(run('cat') + tracked('ins', OBJECTS.picture)));
    expect(editor.exec(command)).toEqual({ ok: true, changed: true });
    expect(xml()).toContain('name="Kept"');
    expect(xml()).toContain('dog');
  });
});

describe('replacing a field that holds only text', () => {
  test('markers and formatting in the result do not refuse the edit', () => {
    const marked =
      '<w:proofErr w:type="spellStart"/><w:r><w:rPr><w:b/></w:rPr><w:t>cat</w:t></w:r><w:proofErr w:type="spellEnd"/>' +
      '<w:r><w:ptab w:relativeTo="margin" w:alignment="right" w:leader="none"/></w:r>';
    for (const field of [simple, complex]) {
      const { editor, command, xml } = mount(field(marked));
      expect(editor.can(command).ok).toBe(true);
      expect(editor.exec(command)).toEqual({ ok: true, changed: true });
      expect(xml()).toContain('dog');
      expect(xml()).not.toContain('DOCPROPERTY');
    }
  });

  test('a tracked replacement keeps the field and its picture as a proposal', () => {
    const { editor, command, xml } = mount(simple(run('cat') + OBJECTS.picture));
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    expect(editor.exec(command).ok).toBe(true);
    expect(xml()).toContain('name="Kept"');
    expect(xml()).toContain('DOCPROPERTY Client');
  });

  test('a tracked replacement that takes back an own insertion keeps the object', () => {
    const own = (field: string) =>
      `<w:ins w:id="78" w:author="Grace" w:date="2026-01-05T10:00:00Z">${field}</w:ins>`;
    for (const field of [
      simple(run('cat') + OBJECTS.picture),
      simple(run('cat') + OBJECTS.symbol),
      complex(run('cat') + OBJECTS.symbol),
    ]
      .map(own)
      .concat(
        // The insertion can also be in the result of a field that is not proposed itself.
        complex(run('cat') + own(OBJECTS.symbol)),
        complex(run('cat') + own(OBJECTS['alternate content']))
      )) {
      const { editor, command, xml } = mount(field);
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const before = xml();
      expect(editor.can(command)).toEqual(REFUSED);
      expect(editor.exec(command)).toEqual(REFUSED);
      expect(xml()).toBe(before);
    }
    // Another author's insertion stays as a proposal, so nothing is lost.
    const other = mount(complex(run('cat') + tracked('ins', OBJECTS.symbol)));
    expect(other.editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    expect(other.editor.exec(other.command).ok).toBe(true);
    expect(other.xml()).toContain('w:sym');
    const plain = mount(own(simple(run('cat'))));
    expect(plain.editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    expect(plain.editor.exec(plain.command).ok).toBe(true);
    expect(plain.xml()).toContain('dog');
  });

  test('an object beside the field does not refuse the edit', () => {
    const { editor, command, xml } = mount(simple(run('cat')) + OBJECTS.picture);
    expect(editor.exec(command)).toEqual({ ok: true, changed: true });
    expect(xml()).toContain('name="Kept"');
  });
});

// A tracked deletion strikes runs. It has no form for a `w:fldSimple` result that holds more than
// text runs, so the replacement is refused before it changes anything.
describe('suggesting a replacement of a simple field that holds more than text', () => {
  const REASON =
    'a suggested change cannot remove this field, because its result is more than plain text; ' +
    'switch to editing to change it';
  const TRACKED_REFUSED = { ok: false, code: 'unsupported', reason: REASON };
  const RESULTS = {
    'a nested field': simple(run('cat')),
    'a bookmark': `<w:bookmarkStart w:id="5" w:name="Kept"/>${run('cat')}<w:bookmarkEnd w:id="5"/>`,
    'a link': `<w:hyperlink w:anchor="Kept">${run('cat')}</w:hyperlink>`,
    'a tracked insertion': tracked('ins', run('cat')),
    'a content control': `<w:sdt><w:sdtContent>${run('cat')}</w:sdtContent></w:sdt>`,
    'a proofing mark': `<w:proofErr w:type="spellStart"/>${run('cat')}`,
  } as const;
  const suggest = (editor: DocxEditorInstance) =>
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);

  test.each(Object.entries(RESULTS))('%s: can and exec refuse alike', (_name, result) => {
    const { editor, command, xml } = mount(simple(result));
    suggest(editor);
    const before = xml();
    expect(editor.can(command)).toEqual(TRACKED_REFUSED);
    expect(editor.exec(command)).toEqual(TRACKED_REFUSED);
    expect(xml()).toBe(before);
    expect(editor.can({ type: 'undo' }).ok).toBe(false);

    expect(editor.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
    expect(editor.can(command).ok).toBe(true);
    expect(editor.exec(command)).toEqual({ ok: true, changed: true });
    expect(xml()).toContain('dog');
  });

  test('a simple field that goes with the field around it is checked too', () => {
    const { editor, command, xml } = mount(complex(run('cat') + simple(simple(run('dog')))));
    suggest(editor);
    const before = xml();
    expect(editor.can(command)).toEqual(TRACKED_REFUSED);
    expect(editor.exec(command)).toEqual(TRACKED_REFUSED);
    expect(xml()).toBe(before);
  });

  test('a field that also holds an object names the object', () => {
    const { editor, command, xml } = mount(simple(run('cat') + OBJECTS.equation));
    suggest(editor);
    const before = xml();
    expect(editor.can(command)).toEqual(REFUSED);
    expect(editor.exec(command)).toEqual(REFUSED);
    expect(xml()).toBe(before);
  });

  test('a simple field of text runs, and one in a complex field, stay replaceable', () => {
    for (const field of [simple(run('cat')), complex(simple(run('cat')))]) {
      const { editor, command, xml } = mount(field);
      suggest(editor);
      expect(editor.can(command).ok).toBe(true);
      expect(editor.exec(command).ok).toBe(true);
      expect(xml()).toContain('w:del ');
      expect(xml()).toContain('dog');
    }
  });

  test('a match in a header that is not open is refused alike', () => {
    const mounted = mountAnchorEditor(
      replacePart(storyParityDocx(), 'word/header1.xml', (xml) =>
        xml.replace('<w:r><w:t>Beta</w:t></w:r>', simple(simple(run('cat'))))
      ),
      { author: 'Grace', modules: [REVIEW] }
    );
    cleanups.push(mounted.destroy);
    const editor = mounted.editor as DocxEditorInstance;
    suggest(editor);
    const [match] = editor.findMatches('cat');
    expect(match?.scope?.kind).toBe('headerFooter');
    const command = { type: 'replaceMatch' as const, match: match!, text: 'dog' };
    expect(editor.can(command)).toEqual(TRACKED_REFUSED);
    expect(editor.exec(command)).toEqual(TRACKED_REFUSED);
    expect(editor.findMatches('cat')).toHaveLength(1);
  });

  test('typing over the selected field gives the same sentence', () => {
    const { editor, xml } = mount(simple(RESULTS['a link']));
    suggest(editor);
    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({ anchor: { paragraphId, offset: 1 }, head: { paragraphId, offset: 5 } });
    const before = xml();
    surface.type('dog');
    expect(xml()).toBe(before);
    expect(surface.state().lastRejection).toBe(REASON);
  });
});
