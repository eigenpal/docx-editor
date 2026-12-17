// Restart and continue list numbering at the caret (`restartListNumbering`,
// `continueListNumbering`). A restart moves the caret item and the later items of its list to
// a new `w:num` with a `w:startOverride` (ECMA-376 §17.9.26); a continue moves them to the
// earlier list's `w:numId` (§17.9.18). Both are one undo step and survive save and reopen.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import {
  initialNumberingValueDraft,
  isUnchangedNumberingValueDraft,
  numberingValueDraftForMode,
  numberingValueFixed,
  numberingValueFixedReason,
  numberingValueOutcome,
  numberingValuePreview,
  numberingValueReadKey,
} from '../numbering-value-dialog-model.ts';
import {
  LIST_CONTINUE_FIRST_ITEM_REFUSAL,
  LIST_CONTINUE_REFUSAL,
  LIST_CONTINUE_VALUE_REFUSAL,
} from '../surface-list-restart.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const NUMREL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering';
const STYLESREL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';

const level = (ilvl: number, format: string, text: string) =>
  `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>` +
  `<w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/>` +
  `<w:pPr><w:ind w:left="${720 * (ilvl + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;

const NUMBERING =
  `<w:abstractNum w:abstractNumId="0">${level(0, 'decimal', '%1.')}${level(1, 'lowerLetter', '%2.')}</w:abstractNum>` +
  `<w:abstractNum w:abstractNumId="1">${level(0, 'bullet', '•')}</w:abstractNum>` +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
  '<w:num w:numId="2"><w:abstractNumId w:val="0"/>' +
  '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>' +
  '<w:num w:numId="3"><w:abstractNumId w:val="1"/></w:num>' +
  `<w:abstractNum w:abstractNumId="2">${level(0, 'upperRoman', '%1.')}</w:abstractNum>` +
  '<w:num w:numId="4"><w:abstractNumId w:val="2"/></w:num>';

function docx(body: string, extraNumbering = '', styles = ''): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${NUMREL}" Target="numbering.xml"/>` +
        `<Relationship Id="rId8" Type="${STYLESREL}" Target="styles.xml"/></Relationships>`
    ),
    'word/numbering.xml': strToU8(
      `<w:numbering xmlns:w="${W}">${NUMBERING}${extraNumbering}</w:numbering>`
    ),
    'word/styles.xml': strToU8(`<w:styles xmlns:w="${W}">${styles}</w:styles>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const item = (text: string, numId?: string, ilvl = 0): string =>
  `<w:p>${numId ? `<w:pPr><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr></w:pPr>` : ''}` +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;

const open: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of open.splice(0)) editor.destroy();
});

function mount(bytes: Uint8Array, author?: string): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: bytes, ...(author ? { author } : {}) });
  open.push(editor);
  if (!editor.surface) throw new Error('surface failed to mount');
  return editor;
}

function caretIn(editor: DocxEditorInstance, index: number): void {
  const surface = editor.surface!;
  const point = { paragraphId: surface.session.paragraphIds()[index]!, offset: 0 };
  surface.setSelection({ anchor: point, head: point });
}

const markers = (editor: DocxEditorInstance) =>
  editor
    .surface!.layout()
    .pages.flatMap((page) => page.fragments)
    .flatMap((fragment) => (fragment.kind === 'paragraph' ? [fragment.marker?.text ?? null] : []));

async function reopened(editor: DocxEditorInstance): Promise<DocxEditorInstance> {
  return mount(new Uint8Array(await editor.save()));
}

describe('restartListNumbering', () => {
  test('restarts the caret item and the later items of its list at 1', async () => {
    const editor = mount(
      docx(item('a', '1') + item('b', '1') + item('c', '1') + item('d', '1', 1) + item('e', '1'))
    );
    caretIn(editor, 2);
    expect(editor.can({ type: 'restartListNumbering' }).ok).toBe(true);
    expect(editor.exec({ type: 'restartListNumbering' }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '2.', '1.', 'a.', '2.']);
    const again = await reopened(editor);
    expect(markers(again)).toEqual(['1.', '2.', '1.', 'a.', '2.']);
    // One undo step restores the single list.
    editor.exec({ type: 'undo' });
    expect(markers(editor)).toEqual(['1.', '2.', '3.', 'a.', '4.']);
  });

  test('sets the numbering value of the caret item', async () => {
    const editor = mount(docx(item('a', '1') + item('b', '1') + item('c', '1')));
    caretIn(editor, 1);
    expect(editor.exec({ type: 'restartListNumbering', startAt: 7 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '7.', '8.']);
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/numbering.xml']!);
    expect(xml).toContain('<w:startOverride w:val="7"/>');
  });

  test('refuses a caret outside a numbered item, a no-op, and a bad value', () => {
    const editor = mount(docx(item('plain') + item('bullet', '3') + item('a', '1')));
    caretIn(editor, 0);
    expect(editor.can({ type: 'restartListNumbering' }).ok).toBe(false);
    caretIn(editor, 1);
    expect(editor.can({ type: 'restartListNumbering' }).ok).toBe(false);
    // The first item of its list, already at 1.
    caretIn(editor, 2);
    expect(editor.can({ type: 'restartListNumbering' }).ok).toBe(false);
    expect(editor.can({ type: 'restartListNumbering', startAt: 3 }).ok).toBe(true);
    const noOp = editor.can({ type: 'restartListNumbering' });
    expect(noOp.ok ? null : noOp.code).toBe('unsupported');
    const bad = editor.exec({ type: 'restartListNumbering', startAt: 1.5 });
    expect(bad.ok ? null : bad.code).toBe('invalidArgs');
    const high = editor.exec({ type: 'restartListNumbering', startAt: 10000 });
    expect(high.ok ? null : high.code).toBe('invalidArgs');
    expect(markers(editor)).toEqual([null, '•', '1.']);
  });
});

describe('continueListNumbering', () => {
  test('moves a restarted list onto the list before it', async () => {
    const editor = mount(
      docx(item('a', '1') + item('b', '1') + item('gap') + item('c', '2') + item('d', '2'))
    );
    expect(markers(editor)).toEqual(['1.', '2.', null, '1.', '2.']);
    caretIn(editor, 3);
    expect(editor.can({ type: 'continueListNumbering' }).ok).toBe(true);
    expect(editor.exec({ type: 'continueListNumbering' }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '2.', null, '3.', '4.']);
    expect(markers(await reopened(editor))).toEqual(['1.', '2.', null, '3.', '4.']);
    editor.exec({ type: 'undo' });
    expect(markers(editor)).toEqual(['1.', '2.', null, '1.', '2.']);
  });

  test('refuses a later item, and a list with no earlier numbered list', () => {
    const editor = mount(docx(item('a', '2') + item('b', '2')));
    caretIn(editor, 0);
    expect(editor.can({ type: 'continueListNumbering' }).ok).toBe(false);
    caretIn(editor, 1);
    const refused = editor.exec({ type: 'continueListNumbering' });
    expect(refused.ok).toBe(false);
  });

  test('restart then continue round-trips the numbering', () => {
    const editor = mount(docx(item('a', '1') + item('b', '1') + item('c', '1')));
    caretIn(editor, 1);
    expect(editor.exec({ type: 'restartListNumbering' }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '1.', '2.']);
    expect(editor.exec({ type: 'continueListNumbering' }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '2.', '3.']);
  });
});

// "Set numbering value": continue the earlier list and advance the count to a value.
describe('continueListNumbering with startAt', () => {
  const twoLists = () =>
    docx(item('a', '4') + item('b', '4') + item('gap') + item('c', '1') + item('d', '1'));

  test('advances the continued list to the value, in the earlier list format', async () => {
    const editor = mount(twoLists());
    caretIn(editor, 3);
    expect(editor.can({ type: 'continueListNumbering', startAt: 5 }).ok).toBe(true);
    expect(editor.exec({ type: 'continueListNumbering', startAt: 5 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['I.', 'II.', null, 'V.', 'VI.']);
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/numbering.xml']!);
    expect(xml).toMatch(
      /<w:num w:numId="5"><w:abstractNumId w:val="2"\/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"\/>/
    );
    expect(markers(await reopened(editor))).toEqual(['I.', 'II.', null, 'V.', 'VI.']);
    // One undo step restores the separate lists.
    editor.exec({ type: 'undo' });
    expect(markers(editor)).toEqual(['I.', 'II.', null, '1.', '2.']);
  });

  test('a value equal to the next number is a plain continue', async () => {
    const editor = mount(twoLists());
    caretIn(editor, 3);
    expect(editor.exec({ type: 'continueListNumbering', startAt: 3 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['I.', 'II.', null, 'III.', 'IV.']);
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/numbering.xml']!);
    expect(xml.match(/<w:num /g)?.length).toBe(4);
  });

  test('in suggesting mode, the move is a paragraph property change to review', async () => {
    const editor = mount(twoLists(), 'Reviewer');
    editor.surface!.setEditingMode('suggest');
    caretIn(editor, 3);
    expect(editor.exec({ type: 'continueListNumbering', startAt: 5 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['I.', 'II.', null, 'V.', 'VI.']);
    const files = unzipSync(new Uint8Array(await editor.save()));
    expect(strFromU8(files['word/document.xml']!)).toContain('<w:pPrChange w:author="Reviewer"');
    // Rejecting every change restores the separate lists.
    editor.surface!.setEditingMode('edit');
    const rejected = editor.surface!.applyAutomationOps(() => [
      { op: 'rejectAllRevisions' as const },
    ]);
    expect(rejected.rejected).toBe(false);
    expect(markers(editor)).toEqual(['I.', 'II.', null, '1.', '2.']);
  });

  test('refuses a value below the next number, and a value out of range', () => {
    const editor = mount(twoLists());
    caretIn(editor, 3);
    const low = editor.exec({ type: 'continueListNumbering', startAt: 2 });
    expect(low.ok).toBe(false);
    expect(low.ok ? null : low.reason).toBe(LIST_CONTINUE_VALUE_REFUSAL);
    // A value refusal is about the argument, so its code is `invalidArgs`.
    expect(low.ok ? null : low.code).toBe('invalidArgs');
    const high = editor.can({ type: 'continueListNumbering', startAt: 10000 });
    expect(high.ok ? null : high.code).toBe('invalidArgs');
    expect(editor.can({ type: 'continueListNumbering', startAt: 10000 }).ok).toBe(false);
    expect(editor.can({ type: 'continueListNumbering', startAt: 2.5 }).ok).toBe(false);
    expect(markers(editor)).toEqual(['I.', 'II.', null, '1.', '2.']);
  });
});

describe('listNumberingValue', () => {
  test('reads the value, the format, and the continued value at the caret', () => {
    const editor = mount(
      docx(item('plain') + item('a', '4') + item('b', '4') + item('c', '1') + item('d', '1'))
    );
    caretIn(editor, 0);
    expect(editor.query({ type: 'listNumberingValue' })).toBeNull();
    caretIn(editor, 3);
    expect(editor.query({ type: 'listNumberingValue' })).toMatchObject({
      paragraphId: editor.surface!.session.paragraphIds()[3],
      markerPrefix: '',
      markerSuffix: '.',
      value: 1,
      numFmt: 'decimal',
      continueValue: 3,
      continueRefusal: null,
      refusal: null,
    });
    caretIn(editor, 4);
    expect(editor.query({ type: 'listNumberingValue' })).toMatchObject({
      value: 2,
      continueValue: null,
      continueRefusal: LIST_CONTINUE_FIRST_ITEM_REFUSAL,
    });
    caretIn(editor, 1);
    expect(editor.query({ type: 'listNumberingValue' })).toMatchObject({
      value: 1,
      numFmt: 'upperRoman',
      continueRefusal: LIST_CONTINUE_REFUSAL,
    });
  });

  test('keeps the format of a number that a tracked deletion moves', () => {
    // A deleted paragraph mark (`w:del`, CT_TrackChange, ECMA-376 Part 1 §17.13.5.15) makes
    // the next item show `3.2.` in All Markup. The preview still draws the list's format.
    const stamp = 'w:author="Reviewer" w:date="2026-12-16T10:00:00Z"';
    const deleted =
      '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' +
      `<w:rPr><w:del w:id="1" ${stamp}/></w:rPr></w:pPr>` +
      `<w:del w:id="2" ${stamp}><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>`;
    const editor = mount(docx(item('a', '1') + deleted + item('c', '1')));
    editor.surface!.setRevisionDisplayMode('all-markup');
    expect(markers(editor)).toEqual(['1.', '2.', '3.2.']);
    caretIn(editor, 2);
    expect(editor.query({ type: 'listNumberingValue' })).toMatchObject({
      value: 3,
      numFmt: 'decimal',
      markerSuffix: '.',
    });
  });

  test('keeps the format of a number that both revision views agree on', () => {
    // Item 1 is deleted and a replacement inserted (`w:ins`, §17.13.5.20), so both views number
    // the last item 2. All Markup counts it 3 but draws 2.
    const stamp = 'w:author="Reviewer" w:date="2026-12-16T10:00:00Z"';
    const changed = (kind: 'del' | 'ins', id: number, text: string) =>
      '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' +
      `<w:rPr><w:${kind} w:id="${id}" ${stamp}/></w:rPr></w:pPr><w:${kind} w:id="${id + 1}" ${stamp}>` +
      `<w:r><w:${kind === 'del' ? 'delText' : 't'}>${text}</w:${kind === 'del' ? 'delText' : 't'}>` +
      `</w:r></w:${kind}></w:p>`;
    const editor = mount(
      docx(changed('del', 1, 'old') + changed('ins', 3, 'new') + item('c', '1'))
    );
    editor.surface!.setRevisionDisplayMode('all-markup');
    expect(markers(editor)).toEqual(['1.', '1.', '2.']);
    caretIn(editor, 2);
    expect(editor.query({ type: 'listNumberingValue' })).toMatchObject({
      value: 3,
      numFmt: 'decimal',
      markerSuffix: '.',
    });
  });

  test('counts a continued sub-level from the earlier list', () => {
    const editor = mount(
      docx(item('a', '1') + item('a1', '1', 1) + item('gap') + item('b1', '2', 1))
    );
    caretIn(editor, 3);
    expect(editor.query({ type: 'listNumberingValue' })?.continueValue).toBe(2);
    expect(editor.exec({ type: 'continueListNumbering' }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', 'a.', null, 'b.']);
  });
});

describe('an advanced continue in a multi-level list', () => {
  test('overrides the start of the item level only, so the higher level counts on', async () => {
    const editor = mount(
      docx(item('a', '1') + item('b', '1') + item('b1', '1', 1) + item('gap') + item('c1', '2', 1))
    );
    expect(markers(editor)).toEqual(['1.', '2.', 'a.', null, 'b.']);
    caretIn(editor, 4);
    expect(editor.query({ type: 'listNumberingValue' })?.continueValue).toBe(2);
    expect(editor.exec({ type: 'continueListNumbering', startAt: 5 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '2.', 'a.', null, 'e.']);
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/numbering.xml']!);
    expect(xml).toContain(
      '<w:num w:numId="5"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="1"><w:startOverride w:val="5"/></w:lvlOverride></w:num>'
    );
    expect(markers(await reopened(editor))).toEqual(['1.', '2.', 'a.', null, 'e.']);
  });
});

describe('a list that replaces a level with its own start', () => {
  // `w:num` 6 replaces level 0 of the roman definition, with its own `w:start` (§17.9.8).
  const replaced =
    '<w:num w:numId="6"><w:abstractNumId w:val="2"/><w:lvlOverride w:ilvl="0">' +
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%1)"/>' +
    '<w:lvlJc w:val="left"/></w:lvl></w:lvlOverride></w:num>';
  const lists = () =>
    docx(item('a', '6') + item('b', '6') + item('gap') + item('c', '1') + item('d', '1'), replaced);

  test('an advanced continue draws the value, not the copied start', () => {
    const editor = mount(lists());
    expect(markers(editor)).toEqual(['I)', 'II)', null, '1.', '2.']);
    caretIn(editor, 3);
    expect(editor.exec({ type: 'continueListNumbering', startAt: 9 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['I)', 'II)', null, 'IX)', 'X)']);
  });

  test('a replacing level without its own start takes the value too', async () => {
    const editor = mount(
      docx(
        item('a', '6') + item('b', '6') + item('gap') + item('c', '1') + item('d', '1'),
        replaced.replace('<w:start w:val="1"/>', '')
      )
    );
    expect(markers(editor)).toEqual(['I)', 'II)', null, '1.', '2.']);
    caretIn(editor, 3);
    expect(editor.exec({ type: 'continueListNumbering', startAt: 9 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['I)', 'II)', null, 'IX)', 'X)']);
    // `w:start` comes first in CT_Lvl, and the saved copy keeps that order.
    const reopenedEditor = await reopened(editor);
    expect(markers(reopenedEditor)).toEqual(['I)', 'II)', null, 'IX)', 'X)']);
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/numbering.xml']!);
    expect(xml).toContain(
      '<w:startOverride w:val="9"/><w:lvl w:ilvl="0"><w:start w:val="9"/><w:numFmt w:val="upperRoman"/>'
    );
  });

  test('a continue previews the earlier list format', () => {
    const editor = mount(lists());
    caretIn(editor, 3);
    const read = editor.query({ type: 'listNumberingValue' })!;
    expect(read.continueFormat).toEqual({
      numFmt: 'upperRoman',
      markerPrefix: '',
      markerSuffix: ')',
    });
    expect(numberingValuePreview(read, '9', 'continue')).toBe('IX)');
    expect(numberingValuePreview(read, '9', 'restart')).toBe('9.');
    // Without an earlier item at the same level, a continue has no preview to draw.
    expect(numberingValuePreview({ ...read, continueFormat: null }, '9', 'continue')).toBeNull();
  });

  test('a restart at a value draws the value', () => {
    const editor = mount(lists());
    caretIn(editor, 1);
    expect(editor.exec({ type: 'restartListNumbering', startAt: 7 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['I)', 'VII)', null, '1.', '2.']);
  });
});

describe('a heading numbered through its style', () => {
  const headingNumbering =
    '<w:abstractNum w:abstractNumId="3"><w:lvl w:ilvl="0"><w:start w:val="1"/>' +
    '<w:numFmt w:val="decimal"/><w:pStyle w:val="Heading1"/><w:lvlText w:val="%1"/>' +
    '<w:lvlJc w:val="left"/></w:lvl></w:abstractNum>' +
    '<w:num w:numId="6"><w:abstractNumId w:val="3"/></w:num>';
  const headingStyle =
    '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>' +
    '<w:pPr><w:numPr><w:numId w:val="6"/></w:numPr><w:outlineLvl w:val="0"/></w:pPr></w:style>';
  const heading = (text: string) =>
    `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

  test('is not a list that a continue joins', () => {
    const editor = mount(
      docx(
        heading('One') + heading('Two') + item('c', '1') + item('d', '1'),
        headingNumbering,
        headingStyle
      )
    );
    expect(markers(editor)).toEqual(['1', '2', '1.', '2.']);
    caretIn(editor, 2);
    expect(editor.can({ type: 'continueListNumbering' }).ok).toBe(false);
    expect(editor.query({ type: 'listNumberingValue' })?.continueValue ?? null).toBeNull();
  });
});

describe('a sub-level with w:lvlRestart', () => {
  // Definition 5: level 1 restarts only after level 0 by default; `w:lvlRestart` (§17.9.10)
  // with the value 0 makes it count on past the items of level 0.
  const restartNumbering = (restart: string) =>
    `<w:abstractNum w:abstractNumId="5">${level(0, 'decimal', '%1.')}` +
    `<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/>${restart}` +
    '<w:lvlText w:val="%2."/><w:lvlJc w:val="left"/></w:lvl></w:abstractNum>' +
    '<w:num w:numId="7"><w:abstractNumId w:val="5"/></w:num>' +
    '<w:num w:numId="8"><w:abstractNumId w:val="5"/>' +
    '<w:lvlOverride w:ilvl="1"><w:startOverride w:val="1"/></w:lvlOverride></w:num>';
  const lists = (restart: string) =>
    docx(
      item('a', '7') +
        item('a1', '7', 1) +
        item('a2', '7', 1) +
        item('b', '7') +
        item('gap') +
        item('c1', '8', 1),
      restartNumbering(restart)
    );

  test('a level that never restarts counts on past a higher item', () => {
    const editor = mount(lists('<w:lvlRestart w:val="0"/>'));
    expect(markers(editor)).toEqual(['1.', 'a.', 'b.', '2.', null, 'a.']);
    caretIn(editor, 5);
    const read = editor.query({ type: 'listNumberingValue' })!;
    expect(read.continueValue).toBe(3);
    expect(read.continueFormat).toEqual({
      numFmt: 'lowerLetter',
      markerPrefix: '',
      markerSuffix: '.',
    });
    expect(numberingValuePreview(read, '3', 'continue')).toBe('c.');
    expect(editor.exec({ type: 'continueListNumbering' }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', 'a.', 'b.', '2.', null, 'c.']);
  });

  test('a restart level that names the level itself is ignored, so it counts on', () => {
    const editor = mount(lists('<w:lvlRestart w:val="2"/>'));
    expect(markers(editor)).toEqual(['1.', 'a.', 'b.', '2.', null, 'a.']);
    caretIn(editor, 5);
    expect(editor.query({ type: 'listNumberingValue' })?.continueValue).toBe(3);
  });

  test('a level that restarts after the level above starts again at its start value', () => {
    const editor = mount(lists(''));
    caretIn(editor, 5);
    expect(editor.query({ type: 'listNumberingValue' })?.continueValue).toBe(1);
    expect(editor.exec({ type: 'continueListNumbering' }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', 'a.', 'b.', '2.', null, 'a.']);
  });
});

describe('an advanced continue on a sub-level', () => {
  test('a later sub-list after a higher item starts at its own start value', async () => {
    const editor = mount(
      docx(
        item('a', '1') +
          item('a1', '1', 1) +
          item('gap') +
          item('c1', '11', 1) +
          item('c', '11') +
          item('c2', '11', 1),
        // `w:num` 11 restarts the sub-level of the decimal definition (§17.9.26).
        '<w:num w:numId="11"><w:abstractNumId w:val="0"/>' +
          '<w:lvlOverride w:ilvl="1"><w:startOverride w:val="1"/></w:lvlOverride></w:num>'
      )
    );
    expect(markers(editor)).toEqual(['1.', 'a.', null, 'a.', '2.', 'a.']);
    caretIn(editor, 3);
    expect(editor.query({ type: 'listNumberingValue' })?.continueValue).toBe(2);
    expect(editor.exec({ type: 'continueListNumbering', startAt: 5 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', 'a.', null, 'e.', '2.', 'a.']);
    expect(markers(await reopened(editor))).toEqual(['1.', 'a.', null, 'e.', '2.', 'a.']);
    editor.exec({ type: 'undo' });
    expect(markers(editor)).toEqual(['1.', 'a.', null, 'a.', '2.', 'a.']);
  });
});

describe('a legal numbering level', () => {
  // Level 1 is `w:isLgl` (§17.9.4): it draws both numbers in decimal, though it declares roman.
  const legalNumbering =
    `<w:abstractNum w:abstractNumId="6">${level(0, 'upperRoman', '%1.')}` +
    '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerRoman"/><w:isLgl/>' +
    '<w:lvlText w:val="%1.%2."/><w:lvlJc w:val="left"/></w:lvl></w:abstractNum>' +
    '<w:num w:numId="9"><w:abstractNumId w:val="6"/></w:num>';

  test('previews the value as the marker draws it', () => {
    const editor = mount(
      docx(item('a', '9') + item('a1', '9', 1) + item('a2', '9', 1), legalNumbering)
    );
    expect(markers(editor)).toEqual(['I.', '1.1.', '1.2.']);
    caretIn(editor, 2);
    const read = editor.query({ type: 'listNumberingValue' })!;
    expect(read).toMatchObject({ numFmt: 'decimal', markerPrefix: '1.', markerSuffix: '.' });
    expect(numberingValuePreview(read, '7')).toBe('1.7.');
    expect(editor.exec({ type: 'restartListNumbering', startAt: 7 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['I.', '1.1.', '1.7.']);
  });

  test('previews a continue in the decimal format of the earlier legal level', () => {
    const editor = mount(
      docx(
        item('a', '9') + item('a1', '9', 1) + item('gap') + item('b1', '10', 1),
        legalNumbering +
          '<w:num w:numId="10"><w:abstractNumId w:val="6"/>' +
          '<w:lvlOverride w:ilvl="1"><w:startOverride w:val="1"/></w:lvlOverride></w:num>'
      )
    );
    expect(markers(editor)).toEqual(['I.', '1.1.', null, '1.1.']);
    caretIn(editor, 3);
    const read = editor.query({ type: 'listNumberingValue' })!;
    expect(read.continueValue).toBe(2);
    expect(numberingValuePreview(read, '7', 'continue')).toBe('1.7.');
    expect(editor.exec({ type: 'continueListNumbering', startAt: 7 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['I.', '1.1.', null, '1.7.']);
  });

  test('a level that draws no number has no preview', () => {
    const editor = mount(
      docx(item('a', '9') + item('a1', '9', 1) + item('a2', '9', 1), legalNumbering)
    );
    caretIn(editor, 2);
    const read = editor.query({ type: 'listNumberingValue' })!;
    expect(numberingValuePreview({ ...read, numFmt: 'none' }, '7')).toBeNull();
  });
});

describe('the preview of a marker that draws a higher number', () => {
  // Definition 7 draws "1." on level 0 and "1.1" on level 1; definition 8 draws "1-1" with
  // the item's own number first (`w:lvlText`, §17.9.11).
  const nested =
    `<w:abstractNum w:abstractNumId="7">${level(0, 'decimal', '%1.')}${level(1, 'decimal', '%1.%2')}</w:abstractNum>` +
    '<w:num w:numId="12"><w:abstractNumId w:val="7"/></w:num>' +
    '<w:num w:numId="13"><w:abstractNumId w:val="7"/>' +
    '<w:lvlOverride w:ilvl="1"><w:startOverride w:val="1"/></w:lvlOverride></w:num>' +
    `<w:abstractNum w:abstractNumId="8">${level(0, 'decimal', '%1.')}${level(1, 'decimal', '%2-%1')}</w:abstractNum>` +
    '<w:num w:numId="14"><w:abstractNumId w:val="8"/></w:num>';

  test('a continue after a higher item previews the current higher number', () => {
    const editor = mount(
      docx(
        item('a', '12') + item('a1', '12', 1) + item('b', '12') + item('gap') + item('c1', '13', 1),
        nested
      )
    );
    expect(markers(editor)).toEqual(['1.', '1.1', '2.', null, '2.1']);
    caretIn(editor, 4);
    const read = editor.query({ type: 'listNumberingValue' })!;
    expect(read.continueValue).toBe(1);
    expect(numberingValuePreview(read, '7', 'continue')).toBe('2.7');
    expect(editor.exec({ type: 'continueListNumbering', startAt: 7 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '1.1', '2.', null, '2.7']);
  });

  test('a marker that draws its own number first previews it first', () => {
    const editor = mount(docx(item('a', '14') + item('a1', '14', 1) + item('a2', '14', 1), nested));
    expect(markers(editor)).toEqual(['1.', '1-1', '2-1']);
    caretIn(editor, 2);
    const read = editor.query({ type: 'listNumberingValue' })!;
    expect(numberingValuePreview(read, '7')).toBe('7-1');
    expect(editor.exec({ type: 'restartListNumbering', startAt: 7 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '1-1', '7-1']);
  });
});

describe('an item that a hidden paragraph mark keeps off the page', () => {
  // The paragraph mark and the text of the second paragraph are hidden (`w:vanish`): layout
  // draws no marker for it, but it still counts.
  const hidden = (text: string, numId: string, ilvl = 0) =>
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>` +
    `<w:rPr><w:vanish/></w:rPr></w:pPr><w:r><w:rPr><w:vanish/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const nested =
    `<w:abstractNum w:abstractNumId="7">${level(0, 'decimal', '%1.')}${level(1, 'decimal', '%1.%2')}</w:abstractNum>` +
    '<w:num w:numId="12"><w:abstractNumId w:val="7"/></w:num>' +
    `<w:abstractNum w:abstractNumId="9">${level(0, 'decimal', '%1-%1')}</w:abstractNum>` +
    '<w:num w:numId="15"><w:abstractNumId w:val="9"/></w:num>';

  test('still counts toward the continued value', () => {
    const editor = mount(docx(item('a', '1') + hidden('h', '1') + item('gap') + item('c', '2')));
    expect(markers(editor)).toEqual(['1.', null, '1.']);
    caretIn(editor, 3);
    const read = editor.query({ type: 'listNumberingValue' })!;
    expect(read.continueValue).toBe(3);
    expect(numberingValuePreview(read, '3', 'continue')).toBe('3.');
    expect(editor.exec({ type: 'continueListNumbering' }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', null, '3.']);
  });

  test('still counts in the higher number of a preview', () => {
    const editor = mount(
      docx(item('a', '12') + hidden('h', '12') + item('h1', '12', 1) + item('h2', '12', 1), nested)
    );
    expect(markers(editor)).toEqual(['1.', '2.1', '2.2']);
    caretIn(editor, 3);
    expect(numberingValuePreview(editor.query({ type: 'listNumberingValue' })!, '7')).toBe('2.7');
  });

  test('a marker that draws its own number twice has no preview', () => {
    const editor = mount(docx(item('a', '15') + item('b', '15'), nested));
    expect(markers(editor)).toEqual(['1-1', '2-2']);
    caretIn(editor, 1);
    expect(numberingValuePreview(editor.query({ type: 'listNumberingValue' })!, '7')).toBeNull();
  });
});

describe('a restart on a sub-level', () => {
  const nested =
    `<w:abstractNum w:abstractNumId="7">${level(0, 'decimal', '%1.')}${level(1, 'decimal', '%1.%2')}</w:abstractNum>` +
    '<w:num w:numId="12"><w:abstractNumId w:val="7"/></w:num>';

  test('keeps the sub-lists under later higher items in their list', async () => {
    const editor = mount(
      docx(
        item('a', '12') +
          item('b', '12') +
          item('b1', '12', 1) +
          item('b2', '12', 1) +
          item('c', '12') +
          item('c1', '12', 1) +
          item('c2', '12', 1),
        nested
      )
    );
    expect(markers(editor)).toEqual(['1.', '2.', '2.1', '2.2', '3.', '3.1', '3.2']);
    caretIn(editor, 3);
    expect(editor.exec({ type: 'restartListNumbering', startAt: 7 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '2.', '2.1', '2.7', '3.', '3.1', '3.2']);
    expect(markers(await reopened(editor))).toEqual(['1.', '2.', '2.1', '2.7', '3.', '3.1', '3.2']);
    // A new list at the item's own number changes no number.
    editor.exec({ type: 'undo' });
    caretIn(editor, 3);
    expect(editor.exec({ type: 'restartListNumbering', startAt: 2 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '2.', '2.1', '2.2', '3.', '3.1', '3.2']);
  });

  test('ends at a higher item of another instance over the same definition', () => {
    // `w:num` 16 counts on the same definition as 12, so its item restarts level 1 too.
    const editor = mount(
      docx(
        item('a', '12') +
          item('a1', '12', 1) +
          item('a2', '12', 1) +
          item('b', '16') +
          item('b1', '12', 1) +
          item('b2', '12', 1),
        nested + '<w:num w:numId="16"><w:abstractNumId w:val="7"/></w:num>'
      )
    );
    expect(markers(editor)).toEqual(['1.', '1.1', '1.2', '2.', '2.1', '2.2']);
    caretIn(editor, 2);
    expect(editor.exec({ type: 'restartListNumbering', startAt: 7 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '1.1', '1.7', '2.', '2.1', '2.2']);
  });

  test('ends at a hidden higher item, which still counts', () => {
    const hidden =
      '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="12"/></w:numPr>' +
      '<w:rPr><w:vanish/></w:rPr></w:pPr><w:r><w:rPr><w:vanish/></w:rPr><w:t>h</w:t></w:r></w:p>';
    const editor = mount(
      docx(
        item('a', '12') +
          item('a1', '12', 1) +
          item('a2', '12', 1) +
          hidden +
          item('b1', '12', 1) +
          item('b2', '12', 1),
        nested
      )
    );
    expect(markers(editor)).toEqual(['1.', '1.1', '1.2', '2.1', '2.2']);
    caretIn(editor, 2);
    expect(editor.exec({ type: 'restartListNumbering', startAt: 7 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '1.1', '1.7', '2.1', '2.2']);
  });

  test('moves a hidden item inside the range with the visible ones', async () => {
    const hidden =
      '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' +
      '<w:rPr><w:vanish/></w:rPr></w:pPr><w:r><w:rPr><w:vanish/></w:rPr><w:t>h</w:t></w:r></w:p>';
    const editor = mount(docx(item('a', '1') + item('b', '1') + hidden + item('d', '1')));
    expect(markers(editor)).toEqual(['1.', '2.', '4.']);
    caretIn(editor, 1);
    expect(editor.exec({ type: 'restartListNumbering', startAt: 5 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '5.', '7.']);
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    // The hidden item names the new instance too, so it keeps counting in the new list.
    expect(xml.match(/<w:numId w:val="5"\/>/g)?.length).toBe(3);
    editor.exec({ type: 'undo' });
    expect(markers(editor)).toEqual(['1.', '2.', '4.']);
  });

  test('an advanced continue ends at a higher item of the moved list', () => {
    // `w:num` 17 numbers in roman numerals; its items join the decimal list before it.
    const roman =
      `<w:abstractNum w:abstractNumId="10">${level(0, 'upperRoman', '%1.')}${level(1, 'lowerRoman', '%2.')}</w:abstractNum>` +
      '<w:num w:numId="17"><w:abstractNumId w:val="10"/></w:num>';
    const editor = mount(
      docx(
        item('a', '1') +
          item('b', '1') +
          item('gap') +
          item('x', '17', 1) +
          item('p', '17') +
          item('y', '17', 1),
        roman
      )
    );
    expect(markers(editor)).toEqual(['1.', '2.', null, 'i.', 'II.', 'i.']);
    caretIn(editor, 3);
    expect(editor.exec({ type: 'continueListNumbering', startAt: 5 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '2.', null, 'e.', '3.', 'a.']);
  });

  test('a locked item after the restarted range does not refuse the restart', () => {
    const locked = (text: string) =>
      '<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>' +
      item(text, '12', 1) +
      '</w:sdtContent></w:sdt>';
    const editor = mount(
      docx(
        item('a', '12') +
          item('a1', '12', 1) +
          item('a2', '12', 1) +
          item('b', '12') +
          locked('b1'),
        nested
      )
    );
    expect(markers(editor)).toEqual(['1.', '1.1', '1.2', '2.', '2.1']);
    caretIn(editor, 2);
    expect(editor.query({ type: 'listNumberingValue' })?.refusal).toBeNull();
    expect(editor.exec({ type: 'restartListNumbering', startAt: 7 }).ok).toBe(true);
    expect(markers(editor)).toEqual(['1.', '1.1', '1.7', '2.', '2.1']);
  });

  test('the first item of a sub-list at its own number is a no-op', () => {
    const editor = mount(docx(item('a', '12') + item('a1', '12', 1) + item('a2', '12', 1), nested));
    caretIn(editor, 1);
    expect(editor.can({ type: 'restartListNumbering', startAt: 1 }).ok).toBe(false);
    expect(editor.can({ type: 'restartListNumbering', startAt: 4 }).ok).toBe(true);
  });

  test('a dialog opens at the largest value for an item numbered above it', () => {
    const editor = mount(docx(item('a', '1') + item('b', '1')));
    caretIn(editor, 1);
    const read = { ...editor.query({ type: 'listNumberingValue' })!, value: 12000 };
    expect(initialNumberingValueDraft(read).value).toBe('9999');
    expect(numberingValueDraftForMode(read, 'restart').value).toBe('9999');
  });
});

describe('the dialog model on an unchanged draft', () => {
  test('OK only closes on a later item, and a changed value runs the command', () => {
    const editor = mount(docx(item('a', '1') + item('b', '1') + item('c', '1')));
    caretIn(editor, 1);
    const read = editor.query({ type: 'listNumberingValue' })!;
    const can = (command: Parameters<typeof editor.can>[0]) => editor.can(command);
    const draft = initialNumberingValueDraft(read);
    expect(draft).toEqual({ mode: 'restart', value: '2', unchanged: true });
    // The engine would split the list here, but the unchanged draft keeps the item as it is.
    expect(editor.can({ type: 'restartListNumbering', startAt: 2 }).ok).toBe(true);
    expect(numberingValueOutcome(read, draft, can)).toEqual({
      command: null,
      enabled: true,
      range: null,
      refusal: null,
    });
    expect(numberingValueOutcome(read, { mode: 'restart', value: '4' }, can).command).toEqual({
      type: 'restartListNumbering',
      startAt: 4,
    });
    // The item's own number typed again keeps the item as it is too.
    expect(numberingValueOutcome(read, { mode: 'restart', value: ' 2' }, can).command).toBeNull();
    expect(isUnchangedNumberingValueDraft(read, { mode: 'continue', value: '2' })).toBe(false);
    expect(isUnchangedNumberingValueDraft(read, { mode: 'restart', value: '02' })).toBe(true);
  });

  test('OK only closes whatever the live number is, above 9999 or after a renumber', () => {
    const editor = mount(docx(item('a', '1') + item('b', '1') + item('c', '1')));
    caretIn(editor, 1);
    const read = editor.query({ type: 'listNumberingValue' })!;
    const can = (command: Parameters<typeof editor.can>[0]) => editor.can(command);
    const opened = initialNumberingValueDraft(read);
    // A peer's edit renumbered the item, or it is numbered above the largest value.
    for (const value of [6, 12000]) {
      const live = { ...read, value };
      expect(numberingValueOutcome(live, opened, can).command).toBeNull();
      expect(numberingValueOutcome(live, initialNumberingValueDraft(live), can).enabled).toBe(true);
    }
    expect(initialNumberingValueDraft({ ...read, value: 12000 }).value).toBe('9999');
    // Typed by the user, 9999 is a change for an item numbered 12000.
    const above = { ...read, value: 12000 };
    expect(numberingValueOutcome(above, { mode: 'restart', value: '9999' }, can).command).toEqual({
      type: 'restartListNumbering',
      startAt: 9999,
    });
    expect(numberingValuePreview(above, '12000')).toBe('12000.');
    // Above the largest value, only the item's own number previews.
    expect(numberingValuePreview(above, '50000')).toBeNull();
    expect(numberingValuePreview(above, '12000', 'continue')).toBeNull();
    expect(numberingValuePreview({ ...above, value: 120000 }, '120000')).toBe('120000.');
    expect(numberingValueReadKey(above)).not.toBe(numberingValueReadKey(read));
  });

  test('an item that cannot change keeps its reason on the unchanged draft', () => {
    const editor = mount(docx(item('a', '1') + item('b', '1')));
    caretIn(editor, 1);
    const read = { ...editor.query({ type: 'listNumberingValue' })!, refusal: 'locked' };
    const outcome = numberingValueOutcome(read, initialNumberingValueDraft(read), () => ({
      ok: false,
      code: 'unsupported',
      reason: 'a later item of the list is locked',
    }));
    expect(outcome.enabled).toBe(false);
    expect(outcome.refusal).toBe('a later item of the list is locked');
  });
});

describe('a continue after a list that counts past the largest value', () => {
  test('takes only the next number, with its preview, and refuses any other value', () => {
    const editor = mount(docx(item('a', '1') + item('gap') + item('c', '2')));
    caretIn(editor, 2);
    const read = { ...editor.query({ type: 'listNumberingValue' })!, continueValue: 10005 };
    const can = () => ({ ok: true }) as const;
    const draft = numberingValueDraftForMode(read, 'continue');
    expect(draft.value).toBe('10005');
    expect(numberingValueOutcome(read, draft, can).command).toEqual({
      type: 'continueListNumbering',
    });
    expect(numberingValuePreview(read, '10005', 'continue')).toBe('10005.');
    // The field is fixed at the live next number: a stale or other value still continues
    // there, since the dialog shows that number.
    for (const value of ['5', '', '10004']) {
      const outcome = numberingValueOutcome(read, { mode: 'continue', value }, can);
      expect(outcome).toMatchObject({ enabled: true, command: { type: 'continueListNumbering' } });
    }
    expect(numberingValueFixedReason).toContain('9999');
    expect(numberingValueFixed(read, 'continue')).toBe(true);
    expect(numberingValueFixed(read, 'restart')).toBe(false);
  });

  test('a real list past 9999 continues at its next number', () => {
    // `w:num` 18 starts at 9998 (§17.9.26), so its four items count to 10001.
    const past =
      '<w:num w:numId="18"><w:abstractNumId w:val="0"/>' +
      '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="9998"/></w:lvlOverride></w:num>';
    const editor = mount(
      docx(
        item('a', '18') +
          item('b', '18') +
          item('c', '18') +
          item('d', '18') +
          item('gap') +
          item('e', '2') +
          item('f', '2'),
        past
      )
    );
    expect(markers(editor)).toEqual(['9998.', '9999.', '10000.', '10001.', null, '1.', '2.']);
    caretIn(editor, 5);
    const read = editor.query({ type: 'listNumberingValue' })!;
    expect(read.continueValue).toBe(10002);
    expect(numberingValueFixed(read, 'continue')).toBe(true);
    const draft = numberingValueDraftForMode(read, 'continue');
    expect(numberingValuePreview(read, draft.value, 'continue')).toBe('10002.');
    const outcome = numberingValueOutcome(read, draft, (command) => editor.can(command));
    expect(outcome).toMatchObject({ enabled: true, command: { type: 'continueListNumbering' } });
    expect(editor.exec(outcome.command!).ok).toBe(true);
    expect(markers(editor)).toEqual([
      '9998.',
      '9999.',
      '10000.',
      '10001.',
      null,
      '10002.',
      '10003.',
    ]);
  });
});
