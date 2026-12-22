// Find and its highlights in headers, footers, notes and text boxes, without a node index.
//
// ECMA-376 Part 1: each w:hdr and w:ftr (CT_HdrFtr, §17.10.4, §17.10.3), and each notes part
// (CT_Footnotes, §17.11.15; CT_Endnotes, §17.11.8), is a separate part from w:body (CT_Body,
// §17.2.2). A header text box keeps its w:p (CT_P, §17.3.1.22) in w:txbxContent
// (CT_TxbxContent, ECMA-376 Part 4, 14.9.1.1). The shape around it uses an extension namespace.
// Nothing indexes such a part until its story opens or changes.
// A search that finds one word there must not visit every node of the part, on the first query,
// on the next query, or after an edit.
//
// The expected matches come from a plain scan of the authored strings, never from the engine.

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import type { TextMatch } from '../../contracts/editor.ts';
import * as edit from '../../store/package/ooxml-edit.ts';
import { partIndexes } from '../../store/package/ooxml-index-storage.ts';
import { createDocumentSearch, SEARCH_DEBOUNCE_MS } from '../document-search.ts';
import { mountAnchorEditor } from './scroll-to-anchor-fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** Paragraph text per story, in the order Find reports the stories. */
type Model = [story: string, paragraphs: string[]][];

/** One run per five characters, so matches start in and cross runs. Never splits a pair. */
function p(text: string, tail = ''): string {
  const runs: string[] = [];
  const points = [...text];
  for (let at = 0; at < points.length; at += 5) {
    const part = points.slice(at, at + 5).join('');
    runs.push(`<w:r><w:t xml:space="preserve">${part}</w:t></w:r>`);
  }
  return `<w:p>${runs.join('')}${tail}</w:p>`;
}

function textbox(text: string): string {
  return (
    '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
    'relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
    '<wp:simplePos x="0" y="0"/>' +
    '<wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
    '<wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
    '<wp:extent cx="1828800" cy="457200"/><wp:effectExtent l="0" t="0" r="0" b="0"/>' +
    '<wp:wrapNone/><wp:docPr id="1" name="Box"/>' +
    `<a:graphic><a:graphicData uri="${WPS}"><wps:wsp>` +
    '<wps:spPr><a:xfrm><a:ext cx="1828800" cy="457200"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>' +
    `<wps:txbx><w:txbxContent>${p(text)}</w:txbxContent></wps:txbx>` +
    '<wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'
  );
}

/** `notes` footnotes and `notes` more header paragraphs. Only their count changes per size. */
function fixture(notes: number): { bytes: Uint8Array; model: Model } {
  const body = [
    'Body Term one',
    ...Array.from({ length: notes }, (_, index) => `cite ${index}`),
    'cite end',
    'tail 😀 term, Terminal',
  ];
  const header = [
    'שלום Term 漢字',
    ...Array.from({ length: notes }, (_, index) => `head ${index}`),
  ];
  const footer = ['foot e\u0301 TERM term'];
  const footnotes = Array.from({ length: notes }, (_, index) =>
    index === notes - 1 ? '😀😀 term 漢字 zulu' : `note ${index}`
  );
  const model: Model = [
    ['body', body],
    ['headerFooter:rH', header],
    ['frame', ['box Term']],
    ['headerFooter:rF', footer],
    ...footnotes.map((text, index): Model[number] => [`note:footnote:${index + 1}`, [text]]),
    ['note:endnote:1', ['end term']],
  ];
  const reference = (kind: string, id: number) => `<w:r><w:${kind}Reference w:id="${id}"/></w:r>`;
  const bodyXml = body
    .map((text, index) => {
      if (index > 0 && index <= notes) return p(text, reference('footnote', index));
      return p(text, index === notes + 1 ? reference('endnote', 1) : '');
    })
    .join('');
  const relationships = [
    ['rH', 'header', 'header1.xml'],
    ['rF', 'footer', 'footer1.xml'],
    ['rN', 'footnotes', 'footnotes.xml'],
    ['rE', 'endnotes', 'endnotes.xml'],
  ] as const;
  const word = `xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}"`;
  const bytes = zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
        relationships
          .map(
            ([, kind, target]) =>
              `<Override PartName="/word/${target}" ContentType="${TYPE}.${kind}+xml"/>`
          )
          .join('') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        relationships
          .map(
            ([id, kind, target]) =>
              `<Relationship Id="${id}" Type="${R}/${kind}" Target="${target}"/>`
          )
          .join('') +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document ${word}><w:body>${bodyXml}` +
        '<w:sectPr><w:headerReference w:type="default" r:id="rH"/>' +
        '<w:footerReference w:type="default" r:id="rF"/></w:sectPr></w:body></w:document>'
    ),
    'word/header1.xml': strToU8(
      `<w:hdr ${word}>${header
        .map((text, index) => p(text, index === 0 ? textbox('box Term') : ''))
        .join('')}</w:hdr>`
    ),
    'word/footer1.xml': strToU8(`<w:ftr ${word}>${p(footer[0]!)}</w:ftr>`),
    'word/footnotes.xml': strToU8(
      `<w:footnotes ${word}>${footnotes
        .map((text, index) => `<w:footnote w:id="${index + 1}">${p(text)}</w:footnote>`)
        .join('')}</w:footnotes>`
    ),
    'word/endnotes.xml': strToU8(
      `<w:endnotes ${word}><w:endnote w:id="1">${p('end term')}</w:endnote></w:endnotes>`
    ),
  });
  return { bytes, model };
}

interface Flags {
  readonly matchCase?: boolean;
  readonly wholeWord?: boolean;
}

/** `story|paragraph|offset|text` for each occurrence in the authored strings. */
function expected(model: Model, query: string, flags: Flags = {}): string[] {
  const fold = (text: string) => (flags.matchCase ? text : text.toLowerCase());
  const letter = /[\p{L}\p{N}\p{M}_]/u;
  const found: string[] = [];
  for (const [story, paragraphs] of model) {
    paragraphs.forEach((text, paragraph) => {
      let at = fold(text).indexOf(fold(query));
      while (at >= 0) {
        const end = at + query.length;
        const alone = !letter.test(text[at - 1] ?? ' ') && !letter.test(text[end] ?? ' ');
        if (!flags.wholeWord || alone)
          found.push(`${story}|${paragraph}|${at}|${text.slice(at, end)}`);
        at = fold(text).indexOf(fold(query), end);
      }
    });
  }
  return found;
}

function storyOf(match: TextMatch): string {
  const scope = match.scope;
  if (!scope) return 'body';
  if (scope.kind === 'headerFooter') return `headerFooter:${scope.rId}`;
  return scope.kind === 'note' ? `note:${scope.id}` : scope.kind;
}

const keysOf = (matches: readonly TextMatch[]) =>
  matches.map((match) => `${storyOf(match)}|${match.paragraphIndex}|${match.start}|${match.text}`);

function open(bytes: Uint8Array) {
  const mounted = mountAnchorEditor(bytes);
  cleanups.push(mounted.destroy);
  const { editor } = mounted;
  const session = editor.surface!.session;
  return {
    editor,
    host: mounted.host,
    search: createDocumentSearch(editor),
    session,
    indexed: () =>
      ['header1', 'footer1', 'footnotes', 'endnotes'].filter((name) =>
        partIndexes.has(session.currentPackage().parts.get(`/word/${name}.xml`)!.root)
      ),
  };
}

/** The complete node indexes that `run` builds, and the nodes they visit. */
function indexWork<T>(run: () => T): { value: T; builds: number; visits: number } {
  const recorder = edit.nodeIndexTestRecorder();
  const { completeBuilds, completeVisits } = recorder;
  const value = run();
  return {
    value,
    builds: recorder.completeBuilds - completeBuilds,
    visits: recorder.completeVisits - completeVisits,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, SEARCH_DEBOUNCE_MS + 60));
const NONE = { builds: 0, visits: 0 };

describe('Find in stories without a node index', () => {
  for (const notes of [3, 60]) {
    test(`the first, the next and the edited search build no index with ${notes} notes`, async () => {
      const { bytes, model } = fixture(notes);
      const { editor, search, session, indexed } = open(bytes);
      expect(indexed()).toEqual([]);
      const lookup = spyOn(edit, 'findNode');
      try {
        const first = indexWork(() => search.find('term', { highlight: 'all' }));
        expect(first).toMatchObject(NONE);
        expect(keysOf(first.value)).toEqual(expected(model, 'term'));
        // Every scope has a match, so this proves the reads and not their absence.
        expect(new Set(first.value.map((match) => match.scope?.kind))).toEqual(
          new Set([undefined, 'headerFooter', 'frame', 'note'])
        );

        for (const [query, flags] of [
          ['Term', { matchCase: true }],
          ['term', { wholeWord: true }],
          ['漢字', {}],
          ['😀', {}],
          ['e\u0301', {}],
          ['שלום', {}],
          ['zulu', {}],
          ['absent', {}],
        ] as const) {
          const next = indexWork(() => search.find(query, { highlight: 'all', ...flags }));
          expect({ query, ...next }).toMatchObject({ query, ...NONE });
          expect(keysOf(next.value)).toEqual(expected(model, query, flags));
          search.setMatchCase(false);
          search.setWholeWord(false);
        }

        search.find('term', { highlight: 'all' });
        const caret = { paragraphId: session.paragraphIds()[0]!, offset: 0 };
        editor.exec({ type: 'setSelection', range: { anchor: caret, head: caret } });
        const recorder = edit.nodeIndexTestRecorder();
        const before = recorder.completeBuilds;
        expect(editor.exec({ type: 'insertText', text: 'term ' }).ok).toBe(true);
        model[0]![1][0] = `term ${model[0]![1][0]!}`;
        await settle();
        expect(keysOf(search.getState().matches)).toEqual(expected(model, 'term'));
        expect(keysOf(search.find('term', { matchCase: true }))).toEqual(
          expected(model, 'term', { matchCase: true })
        );
        expect(recorder.completeBuilds).toBe(before);
        expect(indexed()).toEqual([]);
        // Any lookup that remains is for a part that already has its index.
        for (const [part] of lookup.mock.calls) expect(part.name).toBe('/word/document.xml');
      } finally {
        lookup.mockRestore();
      }
    }, 30_000);
  }

  test('ranges outside the body paint, and wrong ranges do not', () => {
    const { bytes, model } = fixture(3);
    const { editor, search } = open(bytes);
    const matches = search.find('term');
    const work = indexWork(() => editor.setHighlights('terms', matches));
    expect(work).toMatchObject({ ...NONE, value: { applied: matches.length, unavailable: 0 } });
    expect(matches.length).toBe(expected(model, 'term').length);
    const note = matches.find((match) => match.scope?.kind === 'note')!;
    // The same place with other text, and an ID that no node has.
    const wrong = [
      { blockId: note.blockId, start: note.start, length: note.length, expectedText: 'other' },
      { blockId: `${note.blockId}.99`, start: 0, length: 1 },
      { blockId: '/word/footnotes.xml#0.999', start: 0, length: 1 },
    ];
    expect(editor.setHighlights('terms', wrong)).toEqual({ applied: 0, unavailable: 3 });
  });

  test('next and previous visit every story, and the edits after a jump keep the results', async () => {
    const { bytes, model } = fixture(3);
    const { editor, search } = open(bytes);
    const total = search.find('term', { highlight: 'all' }).length;
    const visited = (step: () => boolean) =>
      Array.from({ length: total }, () => {
        expect(step()).toBe(true);
        return keysOf([search.getState().activeMatch!])[0]!;
      });
    const forward = expected(model, 'term');
    expect(visited(() => search.next())).toEqual(forward);
    // The last match is current: previous visits the earlier matches, then wraps to the last.
    expect(visited(() => search.previous())).toEqual([
      ...forward.slice(0, -1).reverse(),
      forward.at(-1)!,
    ]);

    const replaceIn = (story: string) => {
      const match = search.getState().matches.find((hit) => storyOf(hit) === story)!;
      expect(editor.exec({ type: 'replaceMatch', match, text: 'term term' }).ok).toBe(true);
      const paragraphs = model.find(([name]) => name === story)![1];
      const old = paragraphs[match.paragraphIndex]!;
      paragraphs[match.paragraphIndex] =
        `${old.slice(0, match.start)}term term${old.slice(match.start + match.length)}`;
    };
    const check = async (label: string, want: Model) => {
      await settle();
      expect({ label, keys: keysOf(search.getState().matches) }).toEqual({
        label,
        keys: expected(want, 'term'),
      });
    };
    const original = structuredClone(model);
    replaceIn('headerFooter:rH');
    await check('header edit', model);
    const headerOnly = structuredClone(model);
    replaceIn('note:footnote:3');
    await check('note edit', model);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    await check('note undo', headerOnly);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    await check('header undo', original);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    await check('redo', model);

    const reopened = open(new Uint8Array(await editor.save()));
    const again = indexWork(() => reopened.search.find('term', { highlight: 'all' }));
    expect(again).toMatchObject(NONE);
    expect(keysOf(again.value)).toEqual(expected(model, 'term'));
  }, 30_000);
});
