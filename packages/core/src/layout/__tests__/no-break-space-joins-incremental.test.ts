// A space beside a no-break space (compatibility rule `noBreakSpaceJoinsSpaces`), edited in a
// live session.
//
// The rule reads run text (`w:t`, CT_Text, ECMA-376 §17.3.3.31) in a document that declares
// compatibility mode 14 or later (`w:compatSetting`, §17.15.3.4). An edit beside or inside a
// joined group must leave the incremental layout equal to the layout of the same bytes opened
// again, the caret must follow the laid-out text, and undo must give the first layout back.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../../editor/docx-editor.ts';
import { caretAt } from '../semantic-interaction.ts';
import { linesOf } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NBSP = '\u00a0';

// Each pair is "lantern ~meadow ": the space before the no-break space joins the two words.
const PAIR = `lantern ${NBSP}meadow `;
const PAIRS = 24;
const bodyOf = (text: string, jc: string) =>
  `<w:p><w:pPr><w:jc w:val="${jc}"/></w:pPr>` +
  `<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>` +
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';

function docx(body: string, mode: number): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}/settings" Target="settings.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
    'word/settings.xml': strToU8(
      `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
        `w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`
    ),
  });
}

const open: DocxEditorInstance[] = [];

afterEach(() => {
  for (const editor of open.splice(0)) editor.destroy();
});

function mount(bytes: Uint8Array): DocxEditorInstance {
  const container = document.createElement('div');
  const editor = createDocxEditor({ container, document: bytes });
  open.push(editor);
  if (!editor.surface) throw new Error('surface failed to mount');
  return editor;
}

/** Every span of the document as `[text, x, width]`, rounded to a thousandth of a point. */
const placed = (editor: DocxEditorInstance) =>
  linesOf(editor.surface!.layout()).flatMap((line) =>
    line.spans.map(
      (span) =>
        [span.text, Math.round(span.box.x * 1000), Math.round(span.box.width * 1000)] as const
    )
  );
const lineTexts = (editor: DocxEditorInstance) =>
  linesOf(editor.surface!.layout()).map((line) => line.spans.map((span) => span.text).join(''));
/** The line breaks that fall at a seam a no-break space closes. */
const brokenGroups = (editor: DocxEditorInstance) =>
  lineTexts(editor).filter(
    (text, index, lines) =>
      index > 0 &&
      (text.startsWith(NBSP) || new RegExp(`${NBSP} +$`, 'u').test(lines[index - 1]!)) &&
      lines[index - 1]!.endsWith(' ')
  );

function typeAt(editor: DocxEditorInstance, offset: number, text: string): void {
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds()[0]!;
  const position = { paragraphId, offset };
  surface.setSelection({ anchor: position, head: position });
  surface.type(text);
}

describe('a space beside a no-break space in a live session', () => {
  for (const jc of ['left', 'both']) {
    test(`a ${jc}-aligned paragraph never breaks inside a group in mode 15`, () => {
      const editor = mount(docx(bodyOf(PAIR.repeat(PAIRS), jc), 15));
      expect(lineTexts(editor).length).toBeGreaterThan(2);
      expect(brokenGroups(editor)).toEqual([]);
      // Every line but the last ends after a whole pair.
      for (const text of lineTexts(editor).slice(0, -1))
        expect(text.endsWith('meadow ')).toBe(true);
    });
  }

  test('mode 12 breaks at the space, so some line opens with the no-break space', () => {
    const editor = mount(docx(bodyOf(PAIR.repeat(PAIRS), 'left'), 12));
    expect(brokenGroups(editor).length).toBeGreaterThan(0);
  });

  for (const [name, offset, text] of [
    ['before a group', PAIR.length * 3, 'xy'],
    ['between the space and the no-break space', PAIR.length * 3 + 8, 'xy'],
    ['after the no-break space', PAIR.length * 3 + 9, 'xy'],
    ['as a second space in the group', PAIR.length * 3 + 8, ' '],
  ] as const) {
    test(`typing ${name} equals the same bytes opened again, and undo restores it`, async () => {
      const editor = mount(docx(bodyOf(PAIR.repeat(PAIRS), 'both'), 15));
      const original = placed(editor);
      typeAt(editor, offset, text);
      const incremental = placed(editor);
      expect(incremental).not.toEqual(original);
      const reopened = mount(new Uint8Array(await editor.save()));
      expect(incremental).toEqual(placed(reopened));
      // The caret after the typed text sits in its span's slot: from the span's start to the
      // start of the next span, which a justified line moves right by the stretched space.
      const surface = editor.surface!;
      const paragraphId = surface.session.paragraphIds()[0]!;
      const end = offset + text.length;
      const caret = caretAt(surface.layout(), { paragraphId, offset: end })!;
      const line = linesOf(surface.layout()).find((candidate) => candidate.id === caret.lineId)!;
      const at = line.spans.findIndex(
        (candidate) => candidate.range.start <= end && end <= candidate.range.end
      );
      const span = line.spans[at]!;
      const slotEnd = line.spans[at + 1]?.box.x ?? span.box.x + span.box.width;
      expect(caret.x).toBeGreaterThanOrEqual(line.box.x + span.box.x - 0.001);
      expect(caret.x).toBeLessThanOrEqual(line.box.x + slotEnd + 0.001);
      surface.undo();
      expect(placed(editor)).toEqual(original);
    });
  }

  test('typing a no-break space after a space joins the two words, as reopening does', async () => {
    // Plain words first: every space is a break opportunity.
    const editor = mount(docx(bodyOf('lantern meadow '.repeat(PAIRS), 'left'), 15));
    const original = placed(editor);
    // After each "lantern ", from the end so that earlier offsets stay valid.
    for (let pair = PAIRS - 1; pair >= 0; pair--) typeAt(editor, pair * 15 + 8, NBSP);
    expect(brokenGroups(editor)).toEqual([]);
    for (const text of lineTexts(editor).slice(0, -1)) expect(text.endsWith('meadow ')).toBe(true);
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(placed(editor)).toEqual(placed(reopened));
    for (let pair = 0; pair < PAIRS; pair++) editor.surface!.undo();
    expect(placed(editor)).toEqual(original);
  });
});
