// A pass where no body block changed, in a document whose w:endnoteReference text (CT_FtnEdnRef,
// ECMA-376 Part 1, 17.11.7) needs sheets after the body. An edit in an endnote is such a pass.
// Those sheets are not body pages, so each pass replaces them and never adds more.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import {
  resolveEndnoteProperties,
  resolveFootnoteProperties,
} from '../../store/package/note-properties.ts';
import { SENTENCE } from '../../export/__tests__/footnote-export-docx-fixture.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { layoutHeaderFooterStory } from '../hf-layout.ts';
import { createLayoutSession, type LayoutSession } from '../layout-session.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';

const W = WML_NAMESPACE_URI;
const measurer = createFixedMeasurer(6, 14);
const footnoteProps = resolveFootnoteProperties(undefined, undefined);
const endnoteProps = resolveEndnoteProperties(undefined, undefined);

function read(xml: string, name: string) {
  const result = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!result.ok) throw Error(result.reason);
  return result.part;
}

const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const SECTION =
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';

/** Each sixth paragraph cites an endnote of `sentences` sentences. */
function open(paragraphs: number, footer: boolean) {
  const cites = (index: number) => index % 6 === 0;
  const body = Array.from(
    { length: paragraphs },
    (_, index) =>
      `<w:p>${text(SENTENCE.repeat(1 + (index % 4)))}` +
      `${cites(index) ? `<w:r><w:endnoteReference w:id="${index + 2}"/></w:r>` : ''}</w:p>`
  ).join('');
  const document = read(
    `<w:document xmlns:w="${W}"><w:body>${body}${SECTION}</w:body></w:document>`,
    '/word/document.xml'
  );
  const endnotes = (sentences: number) =>
    read(
      `<w:endnotes xmlns:w="${W}"><w:endnote w:type="separator" w:id="0"><w:p><w:r><w:separator/></w:r></w:p></w:endnote>` +
        Array.from({ length: paragraphs }, (_, index) =>
          cites(index)
            ? `<w:endnote w:id="${index + 2}"><w:p>${text(SENTENCE.repeat(sentences))}</w:p></w:endnote>`
            : ''
        ).join('') +
        '</w:endnotes>',
      '/word/endnotes.xml'
    );
  /** 72 characters and a one-digit count fit the 400 pt line; two digits wrap. */
  const story = layoutHeaderFooterStory(
    read(
      `<w:ftr xmlns:w="${W}"><w:p>${text('A'.repeat(72))}` +
        `<w:fldSimple w:instr=" NUMPAGES ">${text('9')}</w:fldSimple></w:p></w:ftr>`,
      '/word/footer1.xml'
    ),
    400,
    measurer,
    'endnote-unchanged-body'
  );
  let revision = 0;
  return (sentences: number, session?: LayoutSession) =>
    layoutSemanticDocument(document, (revision += 1), {
      measurer,
      notes: {
        footnotesPart: null,
        endnotesPart: endnotes(sentences),
        footnotePropsBySection: [footnoteProps],
        endnotePropsBySection: [endnoteProps],
        documentFootnoteProps: footnoteProps,
        documentEndnoteProps: endnoteProps,
        measurer,
        producer: 'endnote-unchanged-body',
      },
      ...(footer
        ? {
            furniture: {
              titlePage: false,
              evenAndOddHeaders: false,
              headers: new Map(),
              footers: new Map([['default' as const, story]]),
            },
          }
        : {}),
      ...(session ? { session } : {}),
      producer: 'endnote-unchanged-body',
      compatibilityMode: 15,
    });
}

describe('a pass with an unchanged body and endnotes after it', () => {
  for (const footer of [false, true])
    test(`keeps the fresh page count${footer ? ' under a NUMPAGES footer' : ''}`, () => {
      for (const paragraphs of [60, 90, 120, 132, 144, 150]) {
        const layout = open(paragraphs, footer);
        const session = createLayoutSession();
        expect(layout(4).pages.at(-1)!.noteStream).toBe('endnote-overflow');
        // The endnotes keep their text, grow, and shrink again. The body never changes.
        for (const sentences of [4, 4, 4, 5, 6, 4]) {
          const fresh = layout(sentences).pages;
          const warm = layout(sentences, session).pages;
          expect(warm.length).toBe(fresh.length);
          expect(warm.map((page) => page.noteStream)).toEqual(fresh.map((page) => page.noteStream));
          expect(JSON.stringify(warm) === JSON.stringify(fresh)).toBe(true);
        }
      }
    });
});
