/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A suggested section break that changes how the next section starts.
//
// The inserted paragraph mark (ECMA-376 Part 1 §17.13.5.20) and the `w:sectPrChange` on the
// section after it (§17.13.5.32) are one decision: accept keeps both, reject undoes both, and
// deciding one of several breaks leaves the others as they were suggested.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, spyOn, test } from 'bun:test';
import { strToU8, unzipSync, zipSync, strFromU8 } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import * as references from '../../../core/src/store/package/hf-references.ts';
import { suggestedBreakStarts } from '../../../core/src/store/store/suggested-section-break.ts';
import { reviewModule } from '../review/review-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${WML}.header+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId7" Type="${R}/header" Target="header1.xml"/></Relationships>`
    ),
    'word/header1.xml': strToU8(
      `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>Head</w:t></w:r></w:p></w:hdr>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const p = (text: string, pPr = '') =>
  `<w:p>${pPr && `<w:pPr>${pPr}</w:pPr>`}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const SIZE = '<w:pgSz w:h="15840" w:w="12240"/>';
const sect = (type = '', extra = '') =>
  `<w:sectPr><w:headerReference w:type="default" r:id="rId7"/>${type && `<w:type w:val="${type}"/>`}${SIZE}<w:pgNumType w:start="3"/>${extra}</w:sectPr>`;
const THREE = p('One') + p('Two') + p('Three');

function open(document: Uint8Array, author = 'Ada'): DocxEditorInstance {
  const editor = createDocxEditor({
    container: globalThis.document.createElement('div'),
    document,
    mode: 'suggesting',
    author,
    modules: [reviewModule()],
  });
  expect(editor.getEditingMode()).toBe('suggesting');
  return editor;
}

const xml = (editor: DocxEditorInstance) => serializeOoxmlPart(editor.surface!.session.part());
const canonical = (text: string) => text.replace(/<w:pPr\/>/g, '');

/** Puts the caret in one of the document's three paragraphs, at its end by default. */
function caretAfter(editor: DocxEditorInstance, index: number, offset = -1): void {
  const surface = editor.surface!;
  const text = ['One', 'Two', 'Three'][index]!;
  const at0 = surface.session.bodyText().split('\n').indexOf(text);
  const paragraphId = surface.session.paragraphIds()[at0]!;
  const at = { paragraphId, offset: offset < 0 ? text.length : offset };
  surface.setSelection({ anchor: at, head: at });
}

const breakAfter = (
  editor: DocxEditorInstance,
  index: number,
  kind: 'section' | 'sectionContinuous' = 'sectionContinuous'
) => {
  caretAfter(editor, index);
  expect(editor.can({ type: 'insertBreak', kind })).toMatchObject({ ok: true });
  expect(editor.exec({ type: 'insertBreak', kind })).toMatchObject({ ok: true });
};

/** How each section starts, in order, with `*` for a pending section change. */
function starts(editor: DocxEditorInstance): string[] {
  return [...xml(editor).matchAll(/<w:sectPr>(.*?)<\/w:sectPr>(?!<\/w:sectPrChange>)/g)].map(
    ([, inner]) => {
      const live = inner!.replace(/<w:sectPrChange.*$/, '');
      const type = /<w:type w:val="(\w+)"/.exec(live)?.[1] ?? 'nextPage';
      return type + (inner!.includes('<w:sectPrChange') ? '*' : '');
    }
  );
}

const revisions = (editor: DocxEditorInstance) =>
  editor.getReviewItems().filter((item) => item.kind === 'revision');

function decide(editor: DocxEditorInstance, type: 'acceptRevision' | 'rejectRevision', at: number) {
  const item = revisions(editor)[at]!;
  const result =
    type === 'acceptRevision'
      ? editor.acceptReviewItem(item.key)
      : editor.rejectReviewItem(item.key);
  expect(result).toMatchObject({ ok: true });
}

const reopened = async (editor: DocxEditorInstance) => new Uint8Array(await editor.save());

describe('a suggested continuous break in a next-page section', () => {
  test('records the mark and the section change as one card', () => {
    const editor = open(docx(THREE + sect()));
    breakAfter(editor, 0);
    const out = xml(editor);
    const mark = /<w:rPr><w:ins ([^>]*)\/>/.exec(out)?.[1];
    expect(out).toContain(
      `<w:type w:val="continuous"/>${SIZE}<w:pgNumType w:start="3"/><w:sectPrChange ${mark}>` +
        `<w:sectPr><w:type w:val="nextPage"/>${SIZE}<w:pgNumType w:start="3"/></w:sectPr></w:sectPrChange>`
    );
    expect(starts(editor)).toEqual(['nextPage', 'continuous*']);
    expect(revisions(editor)).toHaveLength(1);
    expect(revisions(editor)[0]).toMatchObject({ revisionKind: 'paragraphMark', readOnly: false });
    editor.destroy();
  });

  test('works in a document that never wrote a section', () => {
    const editor = open(docx(THREE));
    breakAfter(editor, 0);
    expect(starts(editor)).toEqual(['nextPage', 'continuous*']);
    decide(editor, 'rejectRevision', 0);
    expect(starts(editor)).toEqual(['nextPage']);
    expect(editor.surface!.session.bodyText().split('\n').slice(0, 2)).toEqual(['One', 'Two']);
    editor.destroy();
  });

  for (const way of ['one', 'all'] as const) {
    test(`accept ${way} keeps the break, reject ${way} restores the section, undo reverses both`, () => {
      const editor = open(docx(THREE + sect()));
      const before = canonical(xml(editor));
      caretAfter(editor, 0, 1);
      expect(editor.exec({ type: 'insertBreak', kind: 'sectionContinuous' })).toMatchObject({
        ok: true,
      });
      const suggested = xml(editor);
      const run = (action: 'accept' | 'reject') => {
        if (way === 'one')
          decide(editor, action === 'accept' ? 'acceptRevision' : 'rejectRevision', 0);
        else
          expect(
            editor.exec({
              type: action === 'accept' ? 'acceptAllRevisions' : 'rejectAllRevisions',
            } as never)
          ).toMatchObject({ ok: true });
        expect(revisions(editor)).toHaveLength(0);
      };
      run('accept');
      expect(starts(editor)).toEqual(['nextPage', 'continuous']);
      expect(xml(editor).match(/r:id="rId7"/g)).toHaveLength(2);
      editor.exec({ type: 'undo' });
      expect(xml(editor)).toBe(suggested);
      run('reject');
      expect(canonical(xml(editor)).replace('</w:t></w:r><w:r><w:t>', '')).toBe(before);
      editor.exec({ type: 'undo' });
      expect(xml(editor)).toBe(suggested);
      editor.exec({ type: 'undo' });
      expect(canonical(xml(editor))).toBe(before);
      editor.destroy();
    });
  }

  test('stays one decision after save and reopen', async () => {
    const first = open(docx(THREE + sect()));
    breakAfter(first, 0);
    breakAfter(first, 1);
    const saved = await reopened(first);
    first.destroy();
    const editor = open(saved, 'Grace');
    expect(starts(editor)).toEqual(['nextPage', 'continuous*', 'continuous*']);
    expect(revisions(editor)).toHaveLength(2);
    decide(editor, 'rejectRevision', 0);
    expect(starts(editor)).toEqual(['nextPage', 'continuous*']);
    decide(editor, 'rejectRevision', 0);
    const last = strFromU8(unzipSync(await reopened(editor))['word/document.xml']!);
    expect(last).not.toContain('sectPrChange');
    expect(last).not.toContain('<w:type w:val="continuous"');
    editor.destroy();
  });

  test('its author takes it back with Delete', () => {
    const editor = open(docx(THREE + sect()));
    const before = canonical(xml(editor));
    breakAfter(editor, 0);
    caretAfter(editor, 0);
    expect(editor.exec({ type: 'removeSectionBreak' })).toMatchObject({ ok: true });
    expect(starts(editor)).toEqual(['nextPage']);
    expect(xml(editor)).not.toContain('sectPrChange');
    expect(before).toContain('One');
    editor.destroy();
  });

  test('a page setting changed since the suggestion survives its reject', () => {
    const editor = open(docx(THREE + sect()));
    breakAfter(editor, 0);
    editor.surface!.setSectionProperties({ marginTopTwips: 2000 });
    decide(editor, 'rejectRevision', 0);
    expect(xml(editor)).toContain('w:top="2000"');
    expect(starts(editor)).toEqual(['nextPage']);
    editor.destroy();
  });
});

test('a next-page break in a continuous or odd-page section restores that start on reject', () => {
  for (const type of ['continuous', 'oddPage']) {
    const editor = open(docx(THREE + sect(type)));
    breakAfter(editor, 0, 'section');
    expect(starts(editor)).toEqual([type, 'nextPage*']);
    decide(editor, 'rejectRevision', 0);
    expect(starts(editor)).toEqual([type]);
    editor.destroy();
  }
});

test('a suggested next-page break names its type beside the record of the earlier one', async () => {
  // A section with a record of `continuous` and no live `w:type` can read as still continuous.
  for (const type of ['continuous', 'oddPage', 'evenPage']) {
    const editor = open(docx(THREE + sect(type)));
    breakAfter(editor, 0, 'section');
    const saved = strFromU8(unzipSync(await reopened(editor))['word/document.xml']!);
    expect(saved).toMatch(
      new RegExp(
        `<w:type w:val="nextPage"/>(?:(?!</w:sectPr>).)*<w:sectPrChange [^>]*><w:sectPr><w:type w:val="${type}"/>`
      )
    );
    decide(editor, 'acceptRevision', 0);
    expect(starts(editor)).toEqual([type, 'nextPage']);
    editor.exec({ type: 'undo' });
    decide(editor, 'rejectRevision', 0);
    expect(starts(editor)).toEqual([type]);
    editor.destroy();
  }
});

test('a direct change to next page stays explicit while the section change is pending', () => {
  const editor = open(docx(THREE + sect('oddPage')));
  breakAfter(editor, 0);
  editor.setEditingMode('editing');
  caretAfter(editor, 2);
  editor.surface!.setSectionProperties({ breakType: 'nextPage' });
  expect(xml(editor)).toMatch(
    /<w:type w:val="nextPage"\/>(?:(?!<\/w:sectPr>).)*<w:sectPrChange [^>]*><w:sectPr><w:type w:val="oddPage"\/>/
  );
  editor.destroy();
});

test('the original view paginates as if the break was never suggested', () => {
  const first = p('Zero', sect());
  const editor = open(docx(first + THREE + sect()));
  const surface = editor.surface!;
  const pages = (mode: 'all-markup' | 'original' | 'proposed') => {
    surface.setRevisionDisplayMode(mode);
    return surface.layout().pages.length;
  };
  expect(pages('original')).toBe(2);
  breakAfter(editor, 0);
  breakAfter(editor, 1);
  expect(pages('all-markup')).toBe(2);
  expect(pages('proposed')).toBe(2);
  expect(pages('original')).toBe(2);
  // With the first break kept, the second still hides without moving the page boundary.
  decide(editor, 'acceptRevision', 0);
  expect(pages('original')).toBe(2);
  editor.destroy();
});

describe('without a section change, no search for suggested breaks', () => {
  // The editor resolves inserted text (`w:ins`, §17.13.5.18) directly. It plans a formatting
  // change (`w:rPrChange`, §17.13.5.31) together with its neighbors.
  const text = '<w:ins w:id="1" w:author="Grace"><w:r><w:t>New</w:t></w:r></w:ins>';
  const format =
    '<w:r><w:rPr><w:b/><w:rPrChange w:id="2" w:author="Grace"><w:rPr/></w:rPrChange></w:rPr>' +
    '<w:t>Bold</w:t></w:r>';
  const source = docx(
    p('One', sect()) + p('Two') + p('Three') + `<w:p>${text}${format}</w:p>` + sect('oddPage')
  );
  type Step = (editor: DocxEditorInstance) => void;
  const steps: [name: string, step: Step, sections: number][] = [
    ['accepting text', (editor) => decide(editor, 'acceptRevision', 0), 2],
    ['rejecting text', (editor) => decide(editor, 'rejectRevision', 0), 2],
    ['accepting formatting', (editor) => decide(editor, 'acceptRevision', 1), 2],
    ['rejecting formatting', (editor) => decide(editor, 'rejectRevision', 1), 2],
    [
      'removing a section break',
      (editor) => {
        caretAfter(editor, 0);
        expect(editor.exec({ type: 'removeSectionBreak' })).toMatchObject({ ok: true });
      },
      1,
    ],
  ];
  for (const [name, step, sections] of steps)
    test(name, () => {
      // Each list of the sections reads the whole body. A search adds one, unless its result is kept,
      // so equal counts show that there is no search. The count itself is not one: the check for
      // unused headers and footers also lists them. The count for one operation is in
      // `core/src/store/__tests__/suggested-section-break-reads.test.ts`.
      const lists = [false, true].map((known) => {
        const editor = open(source);
        editor.setEditingMode('editing');
        expect(revisions(editor)).toHaveLength(2);
        const { root } = editor.surface!.session.part();
        if (known) suggestedBreakStarts(root);
        const list = spyOn(references, 'collectSectionPropertyNodes');
        try {
          step(editor);
          expect(editor.surface!.session.part().root).not.toBe(root);
          return list.mock.calls.filter(([of]) => of === root).length;
        } finally {
          list.mockRestore();
          expect(starts(editor)).toHaveLength(sections);
          editor.destroy();
        }
      });
      expect(lists[0]).toBeGreaterThan(0);
      expect(lists[0]).toBe(lists[1]!);
    });
});

describe('two suggested breaks around one section', () => {
  // Isolating one section takes two breaks, inserted in either order and decided in any order.
  const SUGGESTED = ['nextPage', 'continuous*', 'continuous*'];
  for (const order of [
    [0, 1],
    [1, 0],
  ])
    for (const [first, second, expected] of [
      ['acceptRevision', 'acceptRevision', ['nextPage', 'continuous', 'continuous']],
      ['acceptRevision', 'rejectRevision', ['nextPage', 'continuous']],
      ['rejectRevision', 'acceptRevision', ['nextPage', 'continuous']],
      ['rejectRevision', 'rejectRevision', ['nextPage']],
    ] as const)
      for (const secondFirst of [false, true])
        test(`inserted ${order}, ${first} then ${second}${secondFirst ? ', last decided first' : ''}`, () => {
          const editor = open(docx(THREE + sect()));
          for (const index of order) breakAfter(editor, index);
          expect(starts(editor)).toEqual(SUGGESTED);
          expect(revisions(editor)).toHaveLength(2);
          if (secondFirst) {
            decide(editor, second, 1);
            expect(revisions(editor)).toHaveLength(1);
            expect(starts(editor).at(1)).toBe('continuous*');
            decide(editor, first, 0);
          } else {
            decide(editor, first, 0);
            expect(revisions(editor)).toHaveLength(1);
            expect(starts(editor).at(-1)).toBe('continuous*');
            decide(editor, second, 0);
          }
          expect(starts(editor)).toEqual([...expected]);
          expect(xml(editor)).not.toContain('sectPrChange');
          editor.destroy();
        });

  test('breaks on neighbouring paragraphs share one card, and one reject undoes both', () => {
    const editor = open(docx(THREE + sect()));
    breakAfter(editor, 0);
    // The caret is in the empty paragraph after the break.
    expect(editor.exec({ type: 'insertBreak', kind: 'sectionContinuous' })).toMatchObject({
      ok: true,
    });
    expect(starts(editor)).toEqual(SUGGESTED);
    expect(revisions(editor)).toHaveLength(1);
    decide(editor, 'rejectRevision', 0);
    expect(starts(editor)).toEqual(['nextPage']);
    editor.destroy();
  });

  test('two authors decide apart', async () => {
    const ada = open(docx(THREE + sect()));
    breakAfter(ada, 0);
    const saved = await reopened(ada);
    ada.destroy();
    for (const author of ['Ada', 'Grace']) {
      const editor = open(saved, 'Grace');
      breakAfter(editor, 1);
      expect(revisions(editor).map((item) => item.author)).toEqual(['Ada', 'Grace']);
      const at = revisions(editor).findIndex((item) => item.author === author);
      decide(editor, 'rejectRevision', at);
      expect(starts(editor)).toEqual(['nextPage', 'continuous*']);
      editor.destroy();
    }
  });

  test('a next-page break after a continuous one keeps the continuous one on reject', () => {
    const editor = open(docx(THREE + sect()));
    breakAfter(editor, 0);
    breakAfter(editor, 1, 'section');
    expect(starts(editor)).toEqual(['nextPage', 'continuous*', 'nextPage*']);
    decide(editor, 'rejectRevision', 1);
    expect(starts(editor)).toEqual(['nextPage', 'continuous*']);
    editor.destroy();
  });

  test('an untracked break leaves the suggestion with the section it starts', () => {
    const editor = open(docx(THREE + sect()));
    breakAfter(editor, 0);
    editor.setEditingMode('editing');
    breakAfter(editor, 1);
    expect(starts(editor)).toEqual(['nextPage', 'continuous*', 'continuous']);
    decide(editor, 'rejectRevision', 0);
    expect(starts(editor)).toEqual(['nextPage', 'continuous']);
    editor.destroy();
  });
});

test('another pending section change refuses the break, and stays as it was', () => {
  const change =
    '<w:sectPrChange w:id="9" w:author="Grace"><w:sectPr><w:pgSz w:w="10000" w:h="15840"/></w:sectPr></w:sectPrChange>';
  const editor = open(docx(THREE + sect('', change)));
  const before = xml(editor);
  caretAfter(editor, 0);
  const command = { type: 'insertBreak', kind: 'sectionContinuous' } as const;
  expect(editor.can(command)).toMatchObject({
    ok: false,
    reason: expect.stringContaining('another pending change'),
  });
  expect(editor.exec(command)).toMatchObject({ ok: false });
  expect(xml(editor)).toBe(before);
  // A break that changes nothing there is still a suggestion, and the other card stays apart.
  breakAfter(editor, 0, 'section');
  expect(new Set(revisions(editor).map((item) => item.author))).toEqual(new Set(['Ada', 'Grace']));
  editor.destroy();
});
