// Typing over your own pending insertion at the edge of a link or a content control, in
// suggesting mode.
//
// A tracked deletion retracts your own inserted text (`w:ins`, ECMA-376 Part 1 §17.13.5.18):
// it leaves the paragraph, and no struck text is left to land after. The text that replaces
// it must stay in the link (`w:hyperlink`, `CT_Hyperlink`, §17.16.22) or the content control
// (`w:sdt`, `CT_SdtRun`, §17.5.2.31) that held the old text. The insertion names the side of
// the container to join (`anchorReplacementInContainer`), and the letters typed after it
// continue where it went (`surface-typing-continuation.ts`).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { serializeOoxmlPart, type OoxmlNode } from '@docx-editor.dev/core/store';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const AUTHOR = 'Ada Lovelace';
const run = (text: string, properties = '') =>
  `<w:r>${properties}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const own = (inner: string) =>
  `<w:ins w:id="7" w:author="${AUTHOR}" w:date="2026-09-01T00:00:00Z">${inner}</w:ins>`;
const foreign = (inner: string) =>
  `<w:ins w:id="9" w:author="Grace Hopper" w:date="2026-09-01T00:00:00Z">${inner}</w:ins>`;
const control = (inner: string) =>
  `<w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
const link = (inner: string) => `<w:hyperlink w:anchor="target">${inner}</w:hyperlink>`;

function withSurface(
  inner: string,
  check: (surface: PaginatedSurface, container: HTMLElement) => void,
  mode: 'suggest' | 'edit' = 'suggest'
): void {
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(
    container,
    docx(`<w:p>${run('Head ')}${inner}${run('abc')}</w:p>`),
    { author: AUTHOR }
  );
  if (!opened.ok) throw new Error(opened.reason);
  try {
    opened.surface.setEditingMode(mode);
    check(opened.surface, container);
  } finally {
    opened.surface.destroy();
    container.remove();
  }
}

function select(surface: PaginatedSurface, start: number, end: number): void {
  const paragraphId = surface.session.paragraphIds()[0]!;
  surface.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
}

function typeEach(surface: PaginatedSurface, text: string): void {
  for (const character of text) surface.type(character);
}

function text(surface: PaginatedSurface): string {
  const collect = (node: OoxmlNode): string =>
    node.kind === 'textValue' ? node.value : node.children.map(collect).join('');
  return collect(surface.session.part().root);
}

function body(surface: PaginatedSurface): string {
  return serializeOoxmlPart(surface.session.part()).replace(/^.*<w:body>|<\/w:body>.*$/gs, '');
}

/** The visible text inside the first element with this tag, revision markup removed. */
function inside(surface: PaginatedSurface, tag: 'w:sdtContent' | 'w:hyperlink'): string {
  const found = new RegExp(`<${tag}[^>]*>(.*?)</${tag}>`, 's').exec(body(surface));
  return (found?.[1] ?? '')
    .replace(/<w:delText[^>]*>.*?<\/w:delText>/g, '')
    .replace(/<[^>]+>/g, '');
}

describe('typing over your own insertion at a container edge', () => {
  const cases = [
    [
      'the start of a content control',
      control(own(run('ABC')) + run('XY')),
      5,
      'w:sdtContent',
      'TWOXY',
    ],
    [
      'the end of a content control',
      control(run('XY') + own(run('ABC'))),
      7,
      'w:sdtContent',
      'XYTWO',
    ],
    ['all of a content control', control(own(run('ABC'))), 5, 'w:sdtContent', 'TWO'],
    ['the start of a link', link(own(run('ABC')) + run('XY')), 5, 'w:hyperlink', 'TWOXY'],
  ] as const;
  for (const [name, inner, from, tag, expected] of cases) {
    test(`at ${name}, the typed text stays inside`, () => {
      withSurface(inner, (surface) => {
        select(surface, from, from + 3);
        typeEach(surface, 'TWO');
        expect(surface.state().lastRejection).toBeNull();
        expect(inside(surface, tag)).toBe(expected);
        expect(body(surface)).not.toContain('ABC');
        expect(body(surface)).not.toContain('w:del');
        // The caret follows the typed text.
        expect(surface.state().selection.head.offset).toBe(from + 3);
      });
    });
  }

  test('a one-character insertion at the start of a control', () => {
    withSurface(control(own(run('A')) + run('XY')), (surface) => {
      select(surface, 5, 6);
      typeEach(surface, 'TWO');
      expect(inside(surface, 'w:sdtContent')).toBe('TWOXY');
      expect(text(surface)).toBe('Head TWOXYabc');
    });
  });

  test('an insertion that holds only a simple field keeps the typed text in the control', () => {
    // The field (`w:fldSimple`, §17.16.19) leaves with the insertion, and no run of it remains.
    const field = '<w:fldSimple w:instr=" PAGE ">' + run('1') + '</w:fldSimple>';
    withSurface(control(own(field) + run('XY')), (surface) => {
      select(surface, 5, 6);
      typeEach(surface, 'TWO');
      expect(surface.state().lastRejection).toBeNull();
      expect(inside(surface, 'w:sdtContent')).toBe('TWOXY');
      expect(body(surface)).not.toContain('fldSimple');
    });
  });

  test('part of an insertion at the end of a control keeps the typed text inside', () => {
    withSurface(control(run('XY') + own(run('ABC'))), (surface) => {
      select(surface, 8, 10);
      typeEach(surface, 'TWO');
      expect(inside(surface, 'w:sdtContent')).toBe('XYATWO');
      expect(text(surface)).toBe('Head XYATWOabc');
    });
  });

  test('at the end of a link, every typed character stays inside', () => {
    withSurface(link(run('XY') + own(run('ABC'))), (surface) => {
      select(surface, 7, 10);
      typeEach(surface, 'TWO');
      expect(inside(surface, 'w:hyperlink')).toBe('XYTWO');
      expect(text(surface)).toBe('Head XYTWOabc');
    });
  });

  test('a paste at the end of a link stays inside whole', () => {
    withSurface(link(run('XY') + own(run('ABC'))), (surface) => {
      select(surface, 7, 10);
      surface.insertPlainText('TWO');
      expect(surface.state().lastRejection).toBeNull();
      expect(inside(surface, 'w:hyperlink')).toBe('XYTWO');
      expect(text(surface)).toBe('Head XYTWOabc');
    });
  });

  test('the typed text keeps the formatting of the text it replaces', () => {
    const bold = '<w:rPr><w:b/></w:rPr>';
    withSurface(control(own(run('ABC', bold)) + run('XY')), (surface) => {
      select(surface, 5, 8);
      surface.insertPlainText('TWO');
      expect(body(surface)).toMatch(
        /<w:sdtContent><w:ins[^>]*><w:r><w:rPr><w:b\/><\/w:rPr><w:t>TWO</
      );
    });
  });

  test('undo restores the insertion, and redo the replacement', () => {
    withSurface(control(own(run('ABC')) + run('XY')), (surface) => {
      const before = body(surface);
      select(surface, 5, 8);
      surface.insertPlainText('TWO');
      const after = body(surface);
      surface.undo();
      expect(body(surface)).toBe(before);
      surface.redo();
      expect(body(surface)).toBe(after);
      expect(inside(surface, 'w:sdtContent')).toBe('TWOXY');
    });
  });
});

describe('other ways the replacement arrives', () => {
  test('a composed replacement stays inside the control', () => {
    withSurface(control(own(run('ABC')) + run('XY')), (surface, container) => {
      select(surface, 5, 8);
      const pages = container.querySelector('.docx-pages')!;
      pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      // The browser rewrites what the paragraph paints, as an IME does.
      const spans = [...container.querySelectorAll('[data-paragraph-id][data-start]')];
      spans[0]!.textContent = 'Head TWOXYabc';
      for (const extra of spans.slice(1)) extra.textContent = '';
      pages.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      surface.flushPendingInput();
      expect(surface.state().lastRejection).toBeNull();
      expect(text(surface)).toBe('Head TWOXYabc');
      expect(inside(surface, 'w:sdtContent')).toBe('TWOXY');
    });
  });

  test('an undated insertion of yours, from another tool, keeps the text inside', () => {
    // `w:date` is optional on a revision (`CT_TrackChange`).
    const undated = `<w:ins w:id="7" w:author="${AUTHOR}">${run('ABC')}</w:ins>`;
    withSurface(control(undated + run('XY')), (surface) => {
      select(surface, 5, 8);
      typeEach(surface, 'TWO');
      expect(inside(surface, 'w:sdtContent')).toBe('TWOXY');
      expect(body(surface).match(/<w:ins [^>]*>/g)).toHaveLength(1);
    });
  });

  test('text you typed a moment ago, typed over again, stays one insertion in the control', () => {
    withSurface(control(run('XY')), (surface) => {
      const paragraphId = surface.session.paragraphIds()[0]!;
      surface.setSelection({
        anchor: { paragraphId, offset: 5 },
        head: { paragraphId, offset: 5 },
      });
      typeEach(surface, 'ABC');
      select(surface, 5, 8);
      typeEach(surface, 'TWO');
      expect(inside(surface, 'w:sdtContent')).toBe('TWOXY');
      expect(body(surface).match(/<w:ins [^>]*>/g)).toHaveLength(1);
      expect(body(surface)).not.toContain('ABC');
    });
  });
});

describe('the typed text is a new insertion', () => {
  const cases = [
    ['the start of a control', control(own(run('ABC')) + run('XY')), 5],
    ['the end of a control', control(run('XY') + own(run('ABC'))), 7],
    ['all of a control', control(own(run('ABC'))), 5],
    ['the start of a link', link(own(run('ABC')) + run('XY')), 5],
    ['plain text', own(run('ABC')), 5],
  ] as const;
  for (const [name, inner, from] of cases) {
    test(`at ${name}, one insertion dated by this edit holds every typed character`, () => {
      withSurface(inner, (surface) => {
        select(surface, from, from + 3);
        typeEach(surface, 'TWO');
        const insertions = body(surface).match(/<w:ins [^>]*>/g) ?? [];
        expect(insertions).toHaveLength(1);
        expect(insertions[0]).not.toContain('w:id="7"');
        expect(insertions[0]).not.toContain('2026-09-01');
      });
    });
  }

  test('your words that fill a link: the typed text follows the link as before', () => {
    // No run outside the old insertion is left in the link, so a new insertion cannot go in it.
    // The text lands after the link as one new insertion, as it did before.
    withSurface(link(own(run('ABC'))), (surface) => {
      select(surface, 5, 8);
      typeEach(surface, 'TWO');
      expect(text(surface)).toBe('Head TWOabc');
      const insertions = body(surface).match(/<w:ins [^>]*>/g) ?? [];
      expect(insertions).toHaveLength(1);
      expect(insertions[0]).not.toContain('2026-09-01');
    });
  });
});

describe('a link that your words fill, inside a content control', () => {
  test('the typed text stays in the control', () => {
    withSurface(control(link(own(run('ABC')))), (surface) => {
      select(surface, 5, 8);
      typeEach(surface, 'TWO');
      expect(surface.state().lastRejection).toBeNull();
      expect(inside(surface, 'w:sdtContent')).toBe('TWO');
      expect(text(surface)).toBe('Head TWOabc');
    });
  });
});

describe('guarded cases and unchanged behavior', () => {
  test('a hidden run of your insertion never takes the typed text', () => {
    const hidden = '<w:rPr><w:vanish/></w:rPr>';
    withSurface(control(own(run('ABC', hidden) + run('DEF'))), (surface) => {
      select(surface, 5, 11);
      surface.insertPlainText('TW');
      expect(surface.state().lastRejection).toBeNull();
      expect(body(surface)).not.toMatch(/<w:vanish\/><\/w:rPr><w:t>[^<]*T/);
      expect(text(surface)).toBe('Head TWabc');
    });
  });

  test('your insertion beside a bookmark edge keeps the typed text whole', () => {
    // A bookmark edge (`w:bookmarkStart`, §17.13.6.2) in the range moves to the range start.
    const marked =
      own(run('AB')) +
      '<w:bookmarkStart w:id="1" w:name="mark"/>' +
      own(run('CD')) +
      '<w:bookmarkEnd w:id="1"/>';
    withSurface(marked, (surface) => {
      select(surface, 5, 9);
      typeEach(surface, 'TW');
      expect(text(surface)).toBe('Head TWabc');
      // Both letters come after the bookmark, with nothing between them.
      expect(body(surface)).toMatch(/<w:bookmarkEnd[^>]*\/>.*T.*W/s);
      expect(body(surface)).not.toMatch(/T<\/w:t>.*<w:bookmark.*W/s);
    });
  });

  test('placeholder text in your insertion keeps the deletion first', () => {
    // Typing replaces the whole placeholder (`w:showingPlcHdr`, §17.5.2.39), as before.
    const prompt =
      '<w:sdt><w:sdtPr><w:id w:val="6"/><w:showingPlcHdr/></w:sdtPr><w:sdtContent>' +
      own(run('Click here')) +
      '</w:sdtContent></w:sdt>';
    withSurface(prompt, (surface) => {
      select(surface, 5, 8);
      surface.insertPlainText('TW');
      expect(body(surface)).not.toMatch(/<w:showingPlcHdr\/>[\s\S]*TW[\s\S]*<\/w:sdtContent>/);
    });
  });

  test("mixed own and another author's text: the strike stays and the text follows it", () => {
    withSurface(control(own(run('ABC')) + foreign(run('XY'))), (surface) => {
      select(surface, 5, 10);
      surface.insertPlainText('TWO');
      expect(surface.state().lastRejection).toBeNull();
      const xml = body(surface);
      expect(xml).toMatch(/<w:del [^>]*><w:r><w:delText>XY<\/w:delText><\/w:r><\/w:del>/);
      expect(inside(surface, 'w:sdtContent')).toBe('TWO');
      expect(xml).not.toContain('ABC');
    });
  });

  test('editing mode replaces the text in the control as before', () => {
    withSurface(
      control(own(run('ABC')) + run('XY')),
      (surface) => {
        select(surface, 5, 8);
        surface.insertPlainText('TWO');
        expect(text(surface)).toBe('Head TWOXYabc');
        expect(inside(surface, 'w:sdtContent')).toBe('TWOXY');
      },
      'edit'
    );
  });

  test('your own insertion in a simple field result stays refused', () => {
    // Typing into a simple field's result (`w:fldSimple`, §17.16.19) is refused in every mode.
    const field = `<w:fldSimple w:instr=" PAGE ">${own(run('ABC'))}${run('Z')}</w:fldSimple>`;
    withSurface(field, (surface) => {
      const before = body(surface);
      select(surface, 5, 8);
      surface.insertPlainText('TWO');
      expect(surface.state().lastRejection).not.toBeNull();
      expect(body(surface)).toBe(before);
    });
  });
});
