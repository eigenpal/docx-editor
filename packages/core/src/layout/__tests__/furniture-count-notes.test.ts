// A NUMPAGES footer (ECMA-376 Part 1, 17.16.5.42) in a document with footnotes. The footer can
// take another line under the page count found, and that line takes room from the body and from
// the notes of every w:footnoteReference (CT_FtnEdnRef, 17.11.14). The search for the footnote
// reserves lays the pages out many times, so the footer must not be laid out in each round.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPackage } from '../../store/package/ooxml-package.ts';
import { readOoxmlPart, WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { resolveNotesPart } from '../../store/package/note-references.ts';
import {
  resolveEndnoteProperties,
  resolveFootnoteProperties,
} from '../../store/package/note-properties.ts';
import { TreeDocumentStore, type OoxmlElement } from '../../store/index.ts';
import {
  createFootnoteDocx,
  seeded,
  SENTENCE,
} from '../../export/__tests__/footnote-export-docx-fixture.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { layoutHeaderFooterStory, type HeaderFooterStoryLayout } from '../hf-layout.ts';
import { snapshotLayoutSession } from '../layout-session-snapshot.ts';
import { createLayoutSession, type LayoutSession } from '../layout-session.ts';
import { layoutSemanticDocument, layoutSemanticDocumentSteps } from '../semantic-layout.ts';

const measurer = createFixedMeasurer(6, 14);
const footnoteProps = resolveFootnoteProperties(undefined, undefined);
const endnoteProps = resolveEndnoteProperties(undefined, undefined);
/** One digit after the footer text fits its line; two digits wrap. */
const FOOTER_WIDTH = 400;
const FOOTER_TEXT = 'A'.repeat(72);

function footerStory(savedCount: string, onLayout: () => void): HeaderFooterStoryLayout {
  const read = readOoxmlPart(
    `<w:ftr xmlns:w="${WML_NAMESPACE_URI}"><w:p><w:r><w:t>${FOOTER_TEXT}</w:t></w:r>` +
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> NUMPAGES </w:instrText></w:r>' +
      `<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${savedCount}</w:t></w:r>` +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>',
    { name: '/word/footer1.xml', contentType: 'application/xml' }
  );
  if (!read.ok) throw Error(read.reason);
  const story = layoutHeaderFooterStory(read.part, FOOTER_WIDTH, measurer, 'count-notes');
  return {
    ...story,
    withPageContext: (context) => {
      onLayout();
      return story.withPageContext(context);
    },
  };
}

/** Paragraphs of mixed length, with a note in about one of `every` paragraphs. */
function open(paragraphs: number, savedCount: string, every = 5) {
  const next = seeded(23);
  const docx = createFootnoteDocx();
  const loaded = readOoxmlPackage(
    docx.bytes(
      Array.from({ length: paragraphs }, () =>
        docx.paragraph(SENTENCE.repeat(1 + Math.floor(next() * 4)), {
          after: next() < 1 / every ? docx.noteReference(1 + Math.floor(next() * 3)) : '',
        })
      ).join('')
    )
  );
  if (!loaded.ok) throw new Error(loaded.reason);
  const store = new TreeDocumentStore(loaded.package.parts.get(loaded.package.mainDocumentPart)!);
  const footnotesPart = resolveNotesPart(loaded.package, 'footnote');
  const counts = { footerLayouts: 0 };
  const furniture = {
    titlePage: false,
    evenAndOddHeaders: false,
    headers: new Map(),
    footers: new Map([
      ['default' as const, footerStory(savedCount, () => (counts.footerLayouts += 1))],
    ]),
  };
  let revision = 0;
  const options = (session?: LayoutSession) => ({
    measurer,
    furniture,
    notes: {
      footnotesPart,
      endnotesPart: null,
      footnotePropsBySection: [footnoteProps],
      endnotePropsBySection: [endnoteProps],
      documentFootnoteProps: footnoteProps,
      documentEndnoteProps: endnoteProps,
      measurer,
      producer: 'count-notes',
    },
    ...(session ? { session } : {}),
    producer: 'count-notes',
    compatibilityMode: 15,
  });
  const layout = (session?: LayoutSession) =>
    layoutSemanticDocument(store.part, (revision += 1), options(session));
  const steps = (session: LayoutSession) =>
    layoutSemanticDocumentSteps(store.part, (revision += 1), options(session));
  const paragraphIds = () =>
    (store.part.root.children[0] as OoxmlElement).children.flatMap((child) =>
      child.kind === 'paragraph' ? [child.id] : []
    );
  const split = (index: number) =>
    store.transact((tx) =>
      tx.apply({ op: 'splitParagraph', paragraphId: paragraphIds()[index]!, offset: 10 })
    );
  const join = (index: number) =>
    store.transact((tx) =>
      tx.apply({
        op: 'joinParagraphs',
        firstId: paragraphIds()[index]!,
        secondId: paragraphIds()[index + 1]!,
      })
    );
  return { layout, steps, split, join, counts };
}

const json = (layout: { pages: unknown }) => JSON.stringify(layout.pages);
/** The pages without the source part of the footer, which holds the saved count. */
const withoutSource = (layout: { pages: unknown }) =>
  JSON.stringify(layout.pages, (key, value: unknown) => (key === 'part' ? undefined : value));

describe('a NUMPAGES footer in a document with footnotes', () => {
  test('gives the same pages for each saved page count', () => {
    for (const paragraphs of [180, 230, 280, 330]) {
      const stale = open(paragraphs, '2').layout();
      expect(stale.pages.length).toBeGreaterThanOrEqual(10);
      const saved = open(paragraphs, String(stale.pages.length)).layout();
      expect(withoutSource(stale) === withoutSource(saved)).toBe(true);
    }
  });

  test('gives the pages of a fresh layout after edits across the digit boundary', () => {
    const opened = open(150, '2');
    const session = createLayoutSession();
    let pageCount = opened.layout(session).pages.length;
    expect(pageCount).toBe(9);
    const until = (target: number, edit: () => { ok: boolean }) => {
      while (pageCount !== target) {
        expect(edit().ok).toBe(true);
        const warm = opened.layout(session);
        expect(json(warm) === json(opened.layout())).toBe(true);
        pageCount = warm.pages.length;
      }
    };
    until(10, () => opened.split(2));
    until(9, () => opened.join(2));
    until(10, () => opened.split(2));
  }, 60000);

  test('does not lay the footer out in each round of the reserve search', () => {
    const layoutsPerPage = (paragraphs: number, savedCount: string) => {
      const opened = open(paragraphs, savedCount);
      const session = createLayoutSession();
      opened.layout(session);
      opened.counts.footerLayouts = 0;
      expect(opened.split(2).ok).toBe(true);
      const { pages } = opened.layout(session);
      return { pages: pages.length, footers: opened.counts.footerLayouts / pages.length };
    };
    for (const savedCount of ['2', '40']) {
      const small = layoutsPerPage(400, savedCount);
      const large = layoutsPerPage(1600, savedCount);
      expect(large.pages).toBeGreaterThan(small.pages * 3);
      expect(large.footers).toBeLessThan(small.footers * 1.1);
    }
  }, 60000);

  test('ends both runs early for a newer edit, and the next pass gives the fresh pages', () => {
    const opened = open(200, '2');
    const session = createLayoutSession();
    opened.layout(session);
    const reports = (endAt: number) => {
      const steps = opened.steps(session);
      let count = 0;
      for (let step = steps.next(); !step.done; step = steps.next())
        if (step.value?.wrapUp && (count += 1) === endAt) step.value.wrapUp();
      return count;
    };
    expect(opened.split(2).ok).toBe(true);
    const early = reports(1);
    expect(opened.split(2).ok).toBe(true);
    const complete = reports(Infinity);
    expect(early).toBeLessThan(complete / 4);
    expect(opened.split(2).ok).toBe(true);
    reports(1);
    expect(json(opened.layout(session)) === json(opened.layout())).toBe(true);
  }, 60000);

  test('goes back to its state before a dropped pass', () => {
    const opened = open(120, '2');
    const session = createLayoutSession();
    opened.layout(session);
    for (const drop of [1, 5, 40, 200]) {
      const restore = snapshotLayoutSession(session);
      expect(opened.split(2).ok).toBe(true);
      const steps = opened.steps(session);
      for (let count = 0; count < drop && !steps.next().done; count += 1);
      restore();
      expect(json(opened.layout(session)) === json(opened.layout())).toBe(true);
    }
  }, 60000);
});
