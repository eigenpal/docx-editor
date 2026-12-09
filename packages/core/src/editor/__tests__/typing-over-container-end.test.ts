// Typing over text at the end of a hyperlink, content control, or field result.
//
// The first letter replaces the selection and lands in the run of the text it replaces,
// inside the link (`w:hyperlink`, `CT_Hyperlink`, ECMA-376 Part 1 §17.16.22). The caret
// then sits at the link's end, where the default rule types after the link. Without the
// typing continuation, "teh" retyped as "the" left "t" in the link and "he" after it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { paragraphTextOf, serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { formFieldDocx } from './form-field-docx.fixture.ts';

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

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const link = (inner: string) => `<w:hyperlink w:anchor="target">${inner}</w:hyperlink>`;
const control = (inner: string) =>
  `<w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
const foreign = (inner: string) =>
  `<w:ins w:id="9" w:author="Grace Hopper" w:date="2026-09-01T00:00:00Z">${inner}</w:ins>`;
const field = (inner: string) =>
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> MERGEFIELD name </w:instrText></w:r>' +
  `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${inner}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;

type Mode = 'edit' | 'suggest';

function withSurface(
  inner: string,
  mode: Mode,
  check: (surface: PaginatedSurface, container: HTMLElement) => void,
  options: { readonly fieldResults?: 'editable' } = {}
): void {
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(
    container,
    docx(`<w:p>${run('Head ')}${inner}${run(' cat')}</w:p>`),
    { author: 'Ada Lovelace', ...options }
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

function select(surface: PaginatedSurface, start: number, end = start): void {
  const paragraphId = surface.session.paragraphIds()[0]!;
  surface.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
}

function typeEach(surface: PaginatedSurface, text: string): void {
  for (const character of text) surface.type(character);
}

function body(surface: PaginatedSurface): string {
  return serializeOoxmlPart(surface.session.part()).replace(/^.*<w:body>|<\/w:body>.*$/gs, '');
}

/** The visible text inside the first element with this tag, struck text removed. */
function inside(surface: PaginatedSurface, tag: string): string {
  const found = new RegExp(`<${tag}[^>]*>(.*?)</${tag}>`, 's').exec(body(surface));
  return (found?.[1] ?? '')
    .replace(/<w:delText[^>]*>.*?<\/w:delText>/g, '')
    .replace(/<w:instrText[^>]*>.*?<\/w:instrText>/g, '')
    .replace(/<[^>]+>/g, '');
}

/** The visible text of the paragraph, struck text and field codes removed. */
function shown(surface: PaginatedSurface): string {
  return inside(surface, 'w:p');
}

const CONTAINERS = [
  ['hyperlink', link(run('see teh')), 'w:hyperlink'],
  ['content control', control(run('see teh')), 'w:sdtContent'],
  ["hyperlink holding another author's insertion", link(foreign(run('see teh'))), 'w:hyperlink'],
] as const;

describe.each(CONTAINERS)('typing over the end of a %s', (_, inner, tag) => {
  for (const mode of ['edit', 'suggest'] as const) {
    test(`every typed letter stays inside (${mode})`, () => {
      withSurface(inner, mode, (surface) => {
        select(surface, 9, 12);
        typeEach(surface, 'the');
        expect(surface.state().lastRejection).toBeNull();
        expect(inside(surface, tag)).toBe('see the');
        expect(shown(surface)).toBe('Head see the cat');
      });
    });

    test(`every typed letter stays together at the start (${mode})`, () => {
      withSurface(inner, mode, (surface) => {
        select(surface, 5, 8);
        typeEach(surface, 'saw');
        expect(shown(surface)).toBe('Head saw teh cat');
        // Editing mode never writes into another author's pending insertion (`w:ins`,
        // §17.13.5.18) at its start, so the text goes before the link there.
        const keptOut = mode === 'edit' && inner.includes('Grace Hopper');
        expect(inside(surface, tag)).toBe(keptOut ? ' teh' : 'saw teh');
        expect(body(surface)).toContain(
          keptOut ? '<w:r><w:t>saw</w:t></w:r><w:hyperlink' : '<w:t>saw'
        );
      });
    });

    test(`a paste over the end stays inside (${mode})`, () => {
      withSurface(inner, mode, (surface) => {
        select(surface, 9, 12);
        surface.insertPlainText('the');
        expect(inside(surface, tag)).toBe('see the');
      });
    });
  }
});

describe('a caret the reader places at the end of a link', () => {
  test('types after the link, as before', () => {
    withSurface(link(run('see teh')), 'edit', (surface) => {
      select(surface, 12);
      typeEach(surface, 'XY');
      expect(inside(surface, 'w:hyperlink')).toBe('see teh');
      expect(shown(surface)).toBe('Head see tehXY cat');
    });
  });

  test('a caret moved away and back after a replacement types after the link', () => {
    withSurface(link(run('see teh')), 'edit', (surface) => {
      select(surface, 9, 12);
      surface.type('t');
      select(surface, 3);
      select(surface, 10);
      surface.type('X');
      expect(inside(surface, 'w:hyperlink')).toBe('see t');
      expect(shown(surface)).toBe('Head see tX cat');
    });
  });

  test('a click at the caret the keystroke left ends the continuation', () => {
    withSurface(link(run('see teh')), 'edit', (surface, container) => {
      select(surface, 11, 12);
      surface.type('x');
      container.querySelector('.docx-pages')!.dispatchEvent(new Event('pointerdown'));
      select(surface, 12);
      surface.type('y');
      expect(inside(surface, 'w:hyperlink')).toBe('see tex');
      expect(shown(surface)).toBe('Head see texy cat');
    });
  });

  test('keys typed before a click land in the link first', () => {
    for (const mode of ['edit', 'suggest'] as const) {
      withSurface(link(run('see teh')), mode, (surface, container) => {
        select(surface, 9, 12);
        surface.type('t');
        surface.enqueueType('h');
        surface.enqueueType('e');
        container.querySelector('.docx-pages')!.dispatchEvent(new Event('pointerdown'));
        surface.flushPendingInput();
        expect(inside(surface, 'w:hyperlink')).toBe('see the');
      });
    }
  });

  test('a paste between the keystrokes ends the continuation', () => {
    withSurface(link(run('see teh')), 'edit', (surface) => {
      select(surface, 9, 12);
      surface.type('t');
      surface.insertPlainText('Q');
      surface.type('X');
      expect(inside(surface, 'w:hyperlink')).toBe('see t');
      expect(shown(surface)).toBe('Head see tQX cat');
    });
  });
});

describe('fixing a typo while typing', () => {
  for (const mode of ['edit', 'suggest'] as const) {
    test(`Backspace between letters keeps the next letters in the link (${mode})`, () => {
      withSurface(link(run('see teh')), mode, (surface) => {
        select(surface, 9, 12);
        typeEach(surface, 'tx');
        surface.deleteBackward();
        typeEach(surface, 'he');
        expect(inside(surface, 'w:hyperlink')).toBe('see the');
        expect(shown(surface)).toBe('Head see the cat');
      });
    });
  }
});

describe('a typo at a caret placed at the end of a link', () => {
  for (const mode of ['edit', 'suggest'] as const) {
    test(`Backspace and retyping still types after the link (${mode})`, () => {
      withSurface(link(run('see teh')), mode, (surface) => {
        select(surface, 12);
        typeEach(surface, 'a');
        surface.deleteBackward();
        typeEach(surface, 'b');
        expect(inside(surface, 'w:hyperlink')).toBe('see teh');
        expect(shown(surface)).toBe('Head see tehb cat');
      });
    });

    test(`Backspace past the typed text into the link ends the continuation (${mode})`, () => {
      withSurface(link(run('see teh')), mode, (surface) => {
        select(surface, 12);
        typeEach(surface, 'ab');
        for (let i = 0; i < 3; i += 1) surface.deleteBackward();
        typeEach(surface, 'Z');
        expect(shown(surface)).toBe('Head see teZ cat');
        // Suggesting keeps the struck "h" in the link, so "Z" lands mid-link before it.
        expect(inside(surface, 'w:hyperlink')).toBe(mode === 'edit' ? 'see te' : 'see teZ');
      });
    });
  }

  test('Backspace over a replacement just after a link types after the link', () => {
    withSurface(link(run('see')) + run('.tail'), 'edit', (surface) => {
      select(surface, 8, 9);
      typeEach(surface, ',');
      surface.deleteBackward();
      typeEach(surface, ';');
      expect(inside(surface, 'w:hyperlink')).toBe('see');
      expect(shown(surface)).toBe('Head see;tail cat');
    });
  });

  test('undo between keystrokes ends the continuation', () => {
    withSurface(link(run('see teh')), 'edit', (surface) => {
      select(surface, 12);
      typeEach(surface, 'a');
      surface.undo();
      typeEach(surface, 'b');
      expect(inside(surface, 'w:hyperlink')).toBe('see teh');
      expect(shown(surface)).toBe('Head see tehb cat');
    });
  });
});

describe('a protected text form field', () => {
  // A text form field (`w:ffData`, §17.16.17) under forms protection owns its insertion
  // rules; every typed letter lands in it.
  for (const [start, end] of [
    [1, 1],
    [8, 10],
  ] as const) {
    test(`accepts every typed letter (${start}-${end})`, () => {
      const container = document.createElement('div');
      document.body.append(container);
      const opened = mountPaginatedSurface(container, formFieldDocx(true), {});
      if (!opened.ok) throw new Error(opened.reason);
      try {
        const { surface } = opened;
        const paragraphId = surface.session.paragraphIds()[0]!;
        surface.setSelection({
          anchor: { paragraphId, offset: start },
          head: { paragraphId, offset: end },
        });
        typeEach(surface, '45');
        expect(surface.state().lastRejection).toBeNull();
        const text = paragraphTextOf(surface.session.part(), paragraphId);
        expect(text).toContain(start === end ? '045' : '01/02/2045');
      } finally {
        opened.surface.destroy();
        container.remove();
      }
    });
  }
});

describe('typing over all of a link', () => {
  test('editing mode keeps the link, as suggesting mode does', () => {
    for (const mode of ['edit', 'suggest'] as const) {
      withSurface(link(run('see teh')), mode, (surface) => {
        select(surface, 5, 12);
        typeEach(surface, 'new');
        expect(inside(surface, 'w:hyperlink')).toBe('new');
      });
    }
  });
});

describe('field results in the editable mode', () => {
  test('every typed letter stays in the result', () => {
    withSurface(
      field(run('see teh')),
      'edit',
      (surface) => {
        select(surface, 9, 12);
        typeEach(surface, 'the');
        expect(body(surface)).toMatch(
          /<w:t>see the<\/w:t><\/w:r><w:r><w:fldChar w:fldCharType="end"\/>/
        );
      },
      { fieldResults: 'editable' }
    );
  });
});

describe('undo and redo', () => {
  for (const mode of ['edit', 'suggest'] as const) {
    test(`undo restores the link text and redo the typed text (${mode})`, () => {
      withSurface(link(run('see teh')), mode, (surface) => {
        const before = body(surface);
        select(surface, 9, 12);
        typeEach(surface, 'the');
        const after = body(surface);
        for (let step = 0; step < 4 && body(surface) !== before; step += 1) surface.undo();
        expect(body(surface)).toBe(before);
        for (let step = 0; step < 4 && body(surface) !== after; step += 1) surface.redo();
        expect(body(surface)).toBe(after);
        expect(inside(surface, 'w:hyperlink')).toBe('see the');
      });
    });
  }
});

describe('an input method', () => {
  function compose(container: HTMLElement, surface: PaginatedSurface, painted: string): void {
    const pages = container.querySelector('.docx-pages')!;
    pages.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    const spans = [...container.querySelectorAll('[data-paragraph-id][data-start]')];
    spans[0]!.textContent = painted;
    for (const extra of spans.slice(1)) extra.textContent = '';
    pages.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    surface.flushPendingInput();
  }

  for (const mode of ['edit', 'suggest'] as const) {
    test(`text composed after a typed letter stays in the link (${mode})`, () => {
      withSurface(link(run('see teh')), mode, (surface, container) => {
        select(surface, 9, 12);
        surface.type('t');
        compose(container, surface, mode === 'edit' ? 'Head see the cat' : 'Head see tehthe cat');
        expect(surface.state().lastRejection).toBeNull();
        expect(inside(surface, 'w:hyperlink')).toBe('see the');
      });
    });
  }
});
