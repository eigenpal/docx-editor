// A note's displayed mark is DERIVED, so it moves without moving any paragraph subtree.
// Nothing in a block key or a fragment signature sees it, which leaves the session context
// as the only thing that can refuse a resume onto pages measured for the old marks.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { readOoxmlPackage } from '../../store/package/ooxml-package.ts';
import { resolveNotesPart } from '../../store/package/note-references.ts';
import {
  resolveEndnoteProperties,
  resolveFootnoteProperties,
} from '../../store/package/note-properties.ts';
import { layoutNoteCached } from '../note-layout.ts';
import { noteStoryCacheFor } from '../note-pagination-cache.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { enumerateDocumentSections } from '../section-properties.ts';
import type { NotesLayoutInput } from '../note-pagination.ts';
import { layoutSemanticDocumentWithNotes } from './notes-layout-drain.ts';
import type { SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

function doc(): Uint8Array {
  const paras = Array.from({ length: 8 }, (_, i) =>
    i === 1
      ? `<w:p><w:r><w:t xml:space="preserve">Body ${i} ${'word '.repeat(6)}</w:t><w:footnoteReference w:id="1"/><w:t xml:space="preserve"> tail text</w:t></w:r></w:p>`
      : i === 3
        ? `<w:p><w:r><w:t xml:space="preserve">Body ${i} ${'word '.repeat(6)}</w:t><w:footnoteReference w:id="2"/><w:t xml:space="preserve"> tail text</w:t></w:r></w:p>`
        : `<w:p><w:r><w:t xml:space="preserve">Body ${i} ${'word '.repeat(6)}</w:t></w:r></w:p>`
  ).join('');
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${paras}` +
        '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/></w:sectPr>' +
        '</w:body></w:document>'
    ),
    'word/footnotes.xml': strToU8(
      `<w:footnotes xmlns:w="${W}">` +
        '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
        '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
        '<w:footnote w:id="1"><w:p><w:r><w:t>First note</w:t></w:r></w:p></w:footnote>' +
        '<w:footnote w:id="2"><w:p><w:r><w:t>Second note</w:t></w:r></w:p></w:footnote>' +
        '</w:footnotes>'
    ),
  });
}

const measurer = createFixedMeasurer();

function layWith(
  numFmt: string,
  session?: ReturnType<typeof createLayoutSession>,
  cache?: ReturnType<typeof createParagraphLayoutCache>
): SemanticLayout {
  const loaded = readOoxmlPackage(doc());
  if (!loaded.ok) throw new Error(loaded.reason);
  const part = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
  const sections = enumerateDocumentSections(part);
  const fp = resolveFootnoteProperties({ numFmt } as never, undefined);
  const ep = resolveEndnoteProperties(undefined, undefined);
  const notes: NotesLayoutInput = {
    footnotesPart: resolveNotesPart(loaded.package, 'footnote'),
    endnotesPart: null,
    footnotePropsBySection: sections.map(() => fp),
    endnotePropsBySection: sections.map(() => ep),
    documentFootnoteProps: fp,
    documentEndnoteProps: ep,
    measurer,
    producer: 'probe',
  };
  const options = {
    measurer,
    geometry: { width: 612, height: 300, margin: { top: 36, right: 36, bottom: 36, left: 36 } },
    ...(session ? { session } : {}),
    ...(cache ? { cache } : {}),
  };
  return layoutSemanticDocumentWithNotes(part, sections, options as never, notes, (opts) =>
    layoutSemanticDocument(part, 1, opts as never)
  );
}

const citations = (l: SemanticLayout) =>
  l.pages.flatMap((p) =>
    p.fragments.flatMap((f) =>
      f.kind === 'paragraph'
        ? f.lines.flatMap((line) =>
            line.spans
              .filter((s) => s.noteNav?.direction === 'to-note')
              .map((s) => ({
                text: s.text,
                w: Number(s.box.width.toFixed(2)),
                x: Number(s.box.x.toFixed(2)),
              }))
          )
        : []
    )
  );

describe('a renumbered note is measured, not just relettered', () => {
  test('a numFmt change reaches an incremental pass', () => {
    // `1` and `2` are one glyph each; `i` is one and `ii` is two. Reprojection rewrites the
    // display text on any pass, so the digits alone prove nothing — the width is what tells
    // a resumed page from a fresh one, and every span after the citation rides on it.
    const session = createLayoutSession();
    expect(citations(layWith('decimal', session))).toEqual([
      { text: '1', w: 5.45, x: 201.82 },
      { text: '2', w: 5.45, x: 201.82 },
    ]);
    const incremental = layWith('lowerRoman', session);
    expect(citations(incremental)).toEqual(citations(layWith('lowerRoman')));
    expect(citations(incremental)[1]).toEqual({ text: 'ii', w: 10.91, x: 201.82 });
  });

  test('a numFmt change reaches a warm break cache', () => {
    // The session is one of TWO caches keyed on this. The paragraph break cache holds the
    // measured line — citation width included — under a key built from `producer`, and a mark
    // is derived, so the paragraph's own subtree cannot move when its citation does.
    const cache = createParagraphLayoutCache();
    layWith('decimal', undefined, cache);
    expect(citations(layWith('lowerRoman', undefined, cache))).toEqual(
      citations(layWith('lowerRoman'))
    );
  });

  test('an unchanged document still resumes', () => {
    // The token has to be STABLE, not merely complete: it is rebuilt from a new map every
    // pass, so a token that varied with allocation would turn every keystroke into a full
    // pass and pay for this fix with the whole of incremental layout.
    const session = createLayoutSession();
    layWith('decimal', session);
    const before = session.stats.fullPasses;
    layWith('decimal', session);
    expect(session.stats.placed).toBe(0);
    expect(session.stats.reusedPages).toBeGreaterThan(0);
    expect(session.stats.fullPasses).toBe(before);
  });
});

// `order` is the citation order in the body. The notes part keeps its notes in id order, as a
// new note is appended to it, so an earlier note's paragraph is unchanged by the insertion.
function notesDoc(
  order: readonly number[],
  extra = '',
  separator = true,
  kind: 'footnote' | 'endnote' = 'footnote'
): Uint8Array {
  const words = ['', 'One.', 'Two.', 'Three.'];
  const body = order
    .map(
      (id) =>
        `<w:p><w:r><w:t xml:space="preserve">Cites ${id}</w:t><w:${kind}Reference w:id="${id}"/></w:r></w:p>`
    )
    .join('');
  const notes = [...order]
    .sort((a, b) => a - b)
    .map(
      (id) =>
        `<w:${kind} w:id="${id}"><w:p><w:r><w:${kind}Ref/></w:r>${extra}` +
        `<w:r><w:t xml:space="preserve"> ${words[id]}</w:t></w:r></w:p></w:${kind}>`
    )
    .join('');
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        `<Override PartName="/word/${kind}s.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}s+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdFn" Type="${R}/${kind}s" Target="${kind}s.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
    [`word/${kind}s.xml`]: strToU8(
      `<w:${kind}s xmlns:w="${W}">` +
        (separator
          ? `<w:${kind} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${kind}>`
          : '') +
        `${notes}</w:${kind}s>`
    ),
  });
}

function noteAreaText(
  order: readonly number[],
  pass: {
    readonly revision: number;
    readonly cache: ReturnType<typeof createParagraphLayoutCache>;
    readonly session?: ReturnType<typeof createLayoutSession>;
    readonly numFmt?: string;
    readonly separator?: boolean;
    readonly countStory?: () => void;
  }
): string[] {
  const loaded = readOoxmlPackage(notesDoc(order, '', pass.separator));
  if (!loaded.ok) throw new Error(loaded.reason);
  const part = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
  const fp = resolveFootnoteProperties({ numFmt: pass.numFmt ?? 'decimal' } as never, undefined);
  const ep = resolveEndnoteProperties(undefined, undefined);
  const notes: NotesLayoutInput = {
    footnotesPart: resolveNotesPart(loaded.package, 'footnote'),
    endnotesPart: null,
    footnotePropsBySection: [fp],
    endnotePropsBySection: [ep],
    documentFootnoteProps: fp,
    documentEndnoteProps: ep,
    measurer,
    producer: 'probe',
    cache: pass.cache,
    ...(pass.countStory
      ? {
          // The note story selects its link projector once at the start of layout.
          projectLinkForPart: () => {
            pass.countStory!();
            return undefined;
          },
          linkRelsEpoch: 'fixed',
        }
      : {}),
  };
  const layout = layoutSemanticDocument(part, pass.revision, {
    measurer,
    producer: 'probe',
    notes,
    cache: pass.cache,
    ...(pass.session ? { session: pass.session } : {}),
  });
  return layout.pages.flatMap((page) =>
    (page.footnotes?.notes ?? []).map((note) =>
      note.fragments
        .flatMap((f) =>
          f.kind === 'paragraph' ? f.lines.flatMap((line) => line.spans.map((s) => s.text)) : []
        )
        .join('')
    )
  );
}

describe("a note's own mark follows its renumbering", () => {
  // The `w:footnoteRef` at the head of a note paints the same derived mark as its citation,
  // and like the citation's paragraph, the note's paragraph does not change when the mark does.
  test('a note cited before another renumbers it on an incremental pass', () => {
    const cache = createParagraphLayoutCache();
    const session = createLayoutSession();
    expect(noteAreaText([1, 2], { revision: 1, cache, session })).toEqual(['1 One.', '2 Two.']);
    expect(noteAreaText([1, 3, 2], { revision: 2, cache, session })).toEqual([
      '1 One.',
      '2 Three.',
      '3 Two.',
    ]);
  });

  test('a numFmt change reaches the note area under a warm break cache', () => {
    const cache = createParagraphLayoutCache();
    noteAreaText([1, 2], { revision: 1, cache });
    expect(noteAreaText([1, 2], { revision: 1, cache, numFmt: 'lowerRoman' })).toEqual([
      'i One.',
      'ii Two.',
    ]);
  });

  test('unchanged marks still reuse the note paragraphs from the break cache', () => {
    const cache = createParagraphLayoutCache();
    noteAreaText([1, 2], { revision: 1, cache });
    const entries = cache.size;
    noteAreaText([1, 2], { revision: 1, cache });
    expect(cache.size).toBe(entries);
  });
});

// A w:footnoteRef (CT_Empty, ECMA-376 Part 1 §17.11.13) shows the
// number of its w:footnote (CT_FtnEdn, §17.11.10).
test('reserving space and attaching the same three notes lays out each story once', () => {
  let starts = 0;
  const text = noteAreaText([1, 2, 3], {
    revision: 1,
    cache: createParagraphLayoutCache(),
    session: createLayoutSession(),
    // Use the default rule. An authored separator has its own layout.
    separator: false,
    countStory: () => {
      starts++;
    },
  });
  expect(text).toEqual(['1 One.', '2 Two.', '3 Three.']);
  expect(starts).toBe(3);
});

function reservedStory(extra = '', kind: 'footnote' | 'endnote' = 'footnote') {
  const pkg = readOoxmlPackage(notesDoc([1, 2], extra, false, kind));
  if (!pkg.ok) throw new Error(pkg.reason);
  const part = resolveNotesPart(pkg.package, kind);
  const reserve = {
    marks: new Map([
      [`${kind}:1`, '1'],
      [`${kind}:2`, '2'],
    ]),
  };
  const options = { measurer, producer: 'mark-reuse' };
  const laid = layoutNoteCached(
    part,
    1,
    400,
    { ...options, noteMarks: reserve },
    noteStoryCacheFor(reserve)
  );
  expect(laid).toBeTruthy();
  return {
    laid,
    attach(mark: string | null, reservedMarkText?: string, width = 400) {
      // When the editor opens a prefix, the next page has no number yet.
      const marks = { marks: new Map([[`${kind}:1`, mark]]), reservedMarkText };
      return layoutNoteCached(
        part,
        1,
        width,
        { ...options, noteMarks: marks },
        noteStoryCacheFor(marks, reserve)
      );
    },
  };
}

test('an opening prefix can use a reserved note only with the same mark and geometry', () => {
  const { laid, attach } = reservedStory();
  expect(attach('1')).toBe(laid);
  expect(attach('2')).not.toBe(laid);
  expect(attach(null)).not.toBe(laid);
  expect(attach('1', '88')).not.toBe(laid);
  expect(attach('1', undefined, 390)).not.toBe(laid);
});

// A w:footnoteReference or w:endnoteReference (CT_FtnEdnRef, §§17.11.14,
// 17.11.7) reads the target's number. An unexpected ID on w:footnoteRef
// or w:endnoteRef (CT_Empty, §§17.11.13, 17.11.6) can do the same.
for (const kind of ['footnote', 'endnote'] as const) {
  test(`an unchanged ${kind} can reuse its own mark`, () => {
    const { laid, attach } = reservedStory('', kind);
    expect(attach('1')).toBe(laid);
    expect(attach('2')).not.toBe(laid);
  });

  for (const tag of [`${kind}Reference`, `${kind}Ref`]) {
    test(`a nested w:${tag} with an ID must use the marks of the current prefix`, () => {
      const { laid, attach } = reservedStory(`<w:r><w:${tag} w:id="2"/></w:r>`, kind);
      const text = (value: typeof laid) =>
        value?.fragments
          .flatMap((f) =>
            f.kind === 'paragraph' ? f.lines.flatMap((l) => l.spans.map((s) => s.text)) : []
          )
          .join('');
      expect(text(laid)).toBe('12 One.');
      expect(text(attach('1'))).toBe('1 One.');
    });
  }
}
