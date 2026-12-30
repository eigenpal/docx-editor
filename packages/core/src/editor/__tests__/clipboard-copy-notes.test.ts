// A copy ships the footnotes and endnotes that its range cites. A reference
// (`w:footnoteReference`, `w:endnoteReference`, CT_FtnEdnRef, ECMA-376 Part 1 §17.11.14,
// §17.11.7) names a definition (`w:footnote`, `w:endnote`, CT_FtnEdn, §17.11.10, §17.11.2) by
// `w:id`. These tests count the definitions that a copy reads, and pin which one an id names.

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { writeOoxmlPackage, type OoxmlPackage } from '../../store/package/ooxml-package.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../../store/package/ooxml-tree.ts';
import { findElement, readXml, textContent, type XmlNode } from '../../store/package/xml-reader.ts';
import { attributeValueOf } from '../../store/store/tree-op-nodes.ts';
import {
  canonicalNoteId,
  noteDefinitionLookup,
} from '../../store/store/clipboard-fragment-closure.ts';
import {
  finishFragmentSteps,
  prepareFragmentSteps,
  type FragmentCoverage,
} from '../../store/store/clipboard-fragment-extract.ts';
import {
  CT,
  R,
  REL,
  W,
  bodyOf,
  fullBodyCoverage,
  loadPackage,
  openStore,
  paragraphIdsUnder,
} from '../../store/__tests__/clipboard-fragment-fixtures.ts';
import { buildCopyFlavours, DEFERRED_COPY_PARAGRAPHS } from '../clipboard-copy-payload.ts';
import { fragmentCellLayout } from '../cell-rectangle-paste.ts';
import { fragmentFromHtml } from '../clipboard-fragment-codec.ts';
import { interopHtmlSteps } from '../clipboard-html-write.ts';
import { noteDefinitionsOf } from '../clipboard-html-write-notes.ts';

type Kind = 'footnote' | 'endnote';
const KINDS = ['footnote', 'endnote'] as const;
const partNameOf = (kind: Kind) => `/word/${kind}s.xml`;

const p = (content: string) => `<w:p>${content}</w:p>`;
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const ref = (kind: Kind, id: string | number) => `<w:r><w:${kind}Reference w:id="${id}"/></w:r>`;
const def = (kind: Kind, id: string | number | null, text: string, extra = '', attrs = '') =>
  `<w:${kind}${attrs}${id === null ? '' : ` w:id="${id}"`}>${p(run(text) + extra)}</w:${kind}>`;

function open(body: string, footnotes = '', endnotes = ''): OoxmlPackage {
  const main = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  return loadPackage(
    zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT}">` +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          `<Override PartName="/word/document.xml" ContentType="${main}.document.main+xml"/>` +
          `<Override PartName="/word/footnotes.xml" ContentType="${main}.footnotes+xml"/>` +
          `<Override PartName="/word/endnotes.xml" ContentType="${main}.endnotes+xml"/></Types>`
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/footnotes" Target="footnotes.xml"/>` +
          `<Relationship Id="rId2" Type="${R}/endnotes" Target="endnotes.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
      ),
      'word/footnotes.xml': strToU8(`<w:footnotes xmlns:w="${W}">${footnotes}</w:footnotes>`),
      'word/endnotes.xml': strToU8(`<w:endnotes xmlns:w="${W}">${endnotes}</w:endnotes>`),
    })
  );
}

/** The package with note definitions that report each read of their attributes. */
function countingDefinitions(pkg: OoxmlPackage, onRead: () => void): OoxmlPackage {
  const parts = new Map(pkg.parts);
  for (const kind of KINDS) {
    const part = parts.get(partNameOf(kind))!;
    const children = part.root.children.map((child) => {
      if (child.kind === 'textValue') return child;
      const { attributes, ...rest } = child;
      return Object.defineProperty({ ...rest }, 'attributes', {
        enumerable: true,
        get() {
          onRead();
          return attributes;
        },
      }) as OoxmlElement;
    });
    parts.set(part.name, { ...part, root: { ...part.root, children } } as OoxmlPart);
  }
  return { ...pkg, parts };
}

interface Work {
  /** Definition reads in each phase. */
  readonly prepare: number;
  readonly finish: number;
  readonly html: number;
}

/** Advance `steps` to the end, and call `after` when each step stops. */
function drain<T>(steps: Generator<void, T>, after: () => void = () => {}): T {
  for (;;) {
    const next = steps.next();
    after();
    if (next.done) return next.value;
  }
}

function copyWork(source: OoxmlPackage, coverage = fullBodyCoverage(source)): Work {
  let reads = 0;
  const pkg = countingDefinitions(source, () => (reads += 1));
  const phase = <T>(steps: Generator<void, T>) => {
    reads = 0;
    return { value: drain(steps), reads };
  };
  const prepared = phase(prepareFragmentSteps(pkg, coverage));
  if (!prepared.value.ok) throw new Error(prepared.value.reason);
  const full = phase(finishFragmentSteps(prepared.value.fragment));
  if (!full.value.ok) throw new Error(full.value.reason);
  const html = phase(interopHtmlSteps(full.value.package));
  return { prepare: prepared.reads, finish: full.reads, html: html.reads };
}

/**
 * The reads of node children inside the note bodies, for each step of the HTML build. The scan
 * for the definitions reads no body, so these steps are the closure and the note lists.
 */
function noteBodySteps(source: OoxmlPackage): { readonly html: string; readonly steps: number[] } {
  const prepared = drain(prepareFragmentSteps(source, fullBodyCoverage(source)));
  if (!prepared.ok) throw new Error(prepared.reason);
  const full = drain(finishFragmentSteps(prepared.fragment));
  if (!full.ok) throw new Error(full.reason);
  let reads = 0;
  const counted = (node: OoxmlNode): OoxmlNode => {
    if (node.kind === 'textValue') return node;
    const { children, ...rest } = node;
    const inner = children.map(counted);
    return Object.defineProperty({ ...rest }, 'children', {
      enumerable: true,
      get() {
        reads += 1;
        return inner;
      },
    }) as OoxmlElement;
  };
  const parts = new Map(full.package.parts);
  for (const kind of KINDS) {
    const part = parts.get(partNameOf(kind))!;
    const root = { ...part.root, children: part.root.children.map(counted) };
    parts.set(part.name, { ...part, root } as OoxmlPart);
  }
  const steps: number[] = [];
  const html = drain(interopHtmlSteps({ ...full.package, parts }), () => {
    steps.push(reads);
    reads = 0;
  });
  expect(html).toBe(drain(interopHtmlSteps(full.package)));
  return { html, steps };
}

/** `count` footnotes and `count` endnotes, each cited once from the body. */
function mixedNotes(count: number): OoxmlPackage {
  const ids = Array.from({ length: count }, (_, index) => index + 1);
  return open(
    ids.map((id) => p(run(`Text ${id}`) + ref('footnote', id) + ref('endnote', id))).join(''),
    ids.map((id) => def('footnote', id, `Foot ${id}`)).join(''),
    ids.map((id) => def('endnote', id, `End ${id}`)).join('')
  );
}

const noteText = (node: OoxmlNode): string =>
  node.kind === 'textValue' ? node.value : node.children.map(noteText).join('');

type XmlElement = Extract<XmlNode, { type: 'element' }>;

/** Every element of `markup` in document order. The HTML of these documents is also XML. */
function elementsOf(markup: string): XmlElement[] {
  const read = readXml(markup);
  if (!read.ok) throw new Error(`The copied markup does not parse: ${read.reason}`);
  const within = (nodes: readonly XmlNode[]): XmlElement[] =>
    nodes.flatMap((node) => (node.type === 'text' ? [] : [node, ...within(node.children)]));
  return within(read.nodes);
}

const textsOf = (xml: Uint8Array | undefined) =>
  xml
    ? elementsOf(strFromU8(xml))
        .filter((element) => element.name === 'w:t')
        .map(textContent)
    : null;

/** What a copy puts on the clipboard: the notes of the fragment, and the notes of the HTML. */
function copied(pkg: OoxmlPackage, coverage = fullBodyCoverage(pkg)) {
  const { html } = buildCopyFlavours({ text: 'text', pkg, coverage });
  const fragment = html === null ? null : fragmentFromHtml(html);
  if (html === null || !fragment) throw new Error('no fragment');
  const parts = unzipSync(fragment.bytes);
  const elements = elementsOf(html);
  return {
    elements,
    bytes: fragment.bytes,
    footnotes: textsOf(parts['word/footnotes.xml']),
    endnotes: textsOf(parts['word/endnotes.xml']),
    cited: elements
      .filter((element) => element.name === 'a')
      .flatMap((link) => /^#_((?:ftn|edn)\d+)$/.exec(link.attributes.href ?? '')?.[1] ?? []),
    listed: elements
      .filter((element) => /^mso-element:(?:foot|end)note$/.test(element.attributes.style ?? ''))
      .map((note) => `${note.attributes.id}: ${textContent(note)}`),
  };
}

describe('the definitions that a copy reads', () => {
  test('grow with the notes, not with the notes times the references', () => {
    const [small, large] = [copyWork(mixedNotes(64)), copyWork(mixedNotes(128))];
    for (const phase of ['prepare', 'finish', 'html'] as const) {
      // Every phase reads the definitions, so a counter that stops working fails here.
      expect(small[phase], phase).toBeGreaterThanOrEqual(128);
      expect(large[phase], phase).toBeLessThanOrEqual(small[phase] * 2);
    }
    // Definitions: 256. The lookup reads each id once, and the filter its id and its type.
    expect(large.prepare).toBeLessThanOrEqual(256 * 5);
    expect(large.html).toBeLessThanOrEqual(256 * 9);
  });

  test('leave each step of the HTML build with the body of one note', () => {
    const [small, large] = [noteBodySteps(mixedNotes(64)), noteBodySteps(mixedNotes(128))];
    const longest = Math.max(...large.steps);
    expect(longest).toBe(Math.max(...small.steps));
    expect(longest).toBeLessThanOrEqual(24);
    for (const { html, steps } of [small, large]) {
      const notes = html.match(/id="(?:ftn|edn)\d+"/g)!.length;
      // The closure and the lists each stop at every note, so each has its own busy steps.
      expect(steps.filter((reads) => reads > 0).length).toBeGreaterThanOrEqual(notes * 2);
      expect(steps[0]).toBe(0);
    }
  });

  test('stop at the note that one reference names', () => {
    const ids = Array.from({ length: 128 }, (_, index) => index + 1);
    const definitions = ids.map((id) => def('footnote', id, `Foot ${id}`)).join('');
    const none = copyWork(open(p(run('No note')), definitions));
    expect(none).toEqual({ prepare: 0, finish: 0, html: 0 });
    const first = copyWork(open(p(ref('footnote', 1)), definitions)).prepare;
    const last = copyWork(open(p(ref('footnote', 128)), definitions)).prepare;
    expect(last - first).toBe(127);
  });

  test('are read once for all the references that name no note', () => {
    const definitions = Array.from({ length: 128 }, (_, index) => def('footnote', index + 1, 'x'));
    const missing = (count: number) =>
      copyWork(
        open(
          p(Array.from({ length: count }, (_, index) => ref('footnote', 500 + index)).join('')),
          definitions.join('')
        )
      ).prepare;
    expect(missing(1)).toBeGreaterThanOrEqual(128);
    expect(missing(64)).toBe(missing(1));
  });

  test('a scan for each reference breaks the same limit', () => {
    let reads = 0;
    const pkg = countingDefinitions(mixedNotes(128), () => (reads += 1));
    for (const kind of KINDS) {
      const { children } = pkg.parts.get(partNameOf(kind))!.root;
      for (let id = 1; id <= 128; id += 1) {
        children.find((child) => attributeValueOf(child as OoxmlElement, 'id') === String(id));
      }
    }
    expect(reads).toBeGreaterThan(256 * 5);
  });
});

describe('the definition that a copied reference names', () => {
  // Spellings of a number, ids that are no number, and names that an object inherits.
  const SPELLINGS =
    '9 07 7 007 7 0 00 -1 +3 3 abc abc 1x 2147483648 __proto__ constructor 5 5'.split(' ');

  test('is the first one, in any order of lookups', () => {
    const definitions =
      def('footnote', null, 'no id') +
      def('endnote', '5', 'wrong kind') +
      SPELLINGS.map((id, index) => def('footnote', id, `n${index}`)).join('');
    const pkg = open(p(run('x')), definitions, def('endnote', '7', 'other part'));
    const part = pkg.parts.get(partNameOf('footnote'))!;
    const firstOf = (id: string) =>
      part.root.children.find(
        (child): child is OoxmlElement =>
          child.kind !== 'textValue' &&
          child.localName === 'footnote' &&
          canonicalNoteId(attributeValueOf(child, 'id') ?? 'none') === id
      ) ?? null;
    const queries = [...new Set([...SPELLINGS, 'missing', 'toString'].map(canonicalNoteId))];
    for (let turn = 0; turn < queries.length; turn += 1) {
      const order = [...queries.slice(turn), ...queries.slice(0, turn)];
      for (const ids of [order, [...order].reverse()]) {
        const lookup = noteDefinitionLookup((kind) => pkg.parts.get(partNameOf(kind)) ?? null);
        for (const id of [...ids, ...ids]) expect(lookup('footnote', id), id).toBe(firstOf(id));
      }
    }
    const lookup = noteDefinitionLookup((kind) => pkg.parts.get(partNameOf(kind)) ?? null);
    expect(lookup('footnote', '7')).not.toBe(lookup('endnote', '7'));
    expect(noteDefinitionLookup(() => null)('footnote', '7')).toBeNull();
  });

  test('has an id from 1 to 2147483647 in the HTML, and is never a separator', () => {
    // ST_DecimalNumber (§17.18.10) allows leading zeros. ST_FtnEdn (§17.18.33) names separators.
    const pkg = open(
      p(run('x')),
      def('footnote', 7, 'rule', '', ' w:type="separator"') +
        def('footnote', 3, 'rule', '', ' w:type="continuationSeparator"') +
        def('endnote', 4, 'wrong kind') +
        def('footnote', '07', 'first seven') +
        def('footnote', 7, 'second seven') +
        def('footnote', 5, 'notice', '', ' w:type="continuationNotice"') +
        def('footnote', '0002147483', 'padded') +
        def('footnote', 2147483647, 'largest') +
        // Valid decimal numbers that the HTML does not support as a note id.
        ['0', '-1', '+6', ' 6', '2147483648', '00000000006']
          .map((id) => def('footnote', id, 'unsupported id'))
          .join('') +
        // No id, or a value that is no decimal number.
        [null, '', '6x', 'abc'].map((id) => def('footnote', id, 'invalid id')).join('')
    );
    const found = noteDefinitionsOf(pkg.parts.get(partNameOf('footnote'))!.root, 'footnote');
    expect([...found].map(([id, note]) => [id, noteText(note)])).toEqual([
      [7, 'first seven'],
      [5, 'notice'],
      [2147483, 'padded'],
      [2147483647, 'largest'],
    ]);
    expect(noteDefinitionsOf(null, 'footnote').size).toBe(0);
  });

  test('decides which further notes a duplicate id brings', () => {
    // §17.11.10 allows one note for each id. A file can still hold two: the first one counts.
    const notes = copied(
      open(
        p(ref('footnote', 7)),
        def('footnote', 9, 'nine') +
          def('footnote', '07', 'first', ref('endnote', 2)) +
          def('footnote', 7, 'second', ref('endnote', 3)),
        def('endnote', 3, 'three') + def('endnote', 2, 'two')
      )
    );
    expect(notes.footnotes).toEqual(['first', 'second']);
    expect(notes.endnotes).toEqual(['two']);
    expect(notes.cited).toEqual(['ftn7', 'edn2']);
    expect(notes.listed).toEqual(['ftn7: first[1]', 'ftn7: second', 'edn2: two']);
  });

  test('keeps the note marks, text, and formatting inside the note', () => {
    // Bold is `w:b` (CT_OnOff, §17.3.2.1). A mark shows the order of the first references.
    const bold = '<w:r><w:rPr><w:b/></w:rPr><w:t>strong</w:t></w:r>';
    const notes = copied(
      open(
        p(ref('footnote', 8) + ref('footnote', 3) + ref('endnote', 4)),
        def('footnote', 3, 'three', bold + ref('endnote', 4)) +
          def('footnote', 8, 'eight', ref('footnote', 3)),
        def('endnote', 4, 'four')
      )
    );
    expect(notes.footnotes).toEqual(['three', 'strong', 'eight']);
    expect(notes.listed).toEqual(['ftn3: threestrong[1]', 'ftn8: eight[2]', 'edn4: four']);
    expect(notes.cited).toEqual(['ftn8', 'ftn3', 'edn4', 'edn4', 'ftn3']);
    const boldHtml = notes.elements.filter((element) =>
      element.attributes.style?.split(';').includes('font-weight:bold')
    );
    expect(boldHtml.map(textContent)).toEqual(['strong']);
    const footnotes = strFromU8(unzipSync(notes.bytes)['word/footnotes.xml']!);
    const boldRuns = elementsOf(footnotes).filter(
      (element) => element.name === 'w:r' && findElement(element.children, 'w:b')
    );
    expect(boldRuns.map(textContent)).toEqual(['strong']);
  });

  test('can be a separator in the fragment and never in the HTML', () => {
    // `w:type` (ST_FtnEdn, §17.18.33). The fragment follows the first shape with the id.
    const notes = copied(
      open(
        p(ref('footnote', 5)),
        def('footnote', 5, 'rule', ref('endnote', 1), ' w:type="separator"') +
          def('footnote', 5, 'five', ref('endnote', 2)),
        def('endnote', 1, 'one') + def('endnote', 2, 'two')
      )
    );
    expect(notes.footnotes).toEqual(['rule', 'five']);
    expect(notes.endnotes).toEqual(['one']);
    expect(notes.listed).toEqual(['ftn5: five']);
  });

  test('is found through chains of both kinds, and only for references that render', () => {
    const hidden = `<w:r><w:rPr><w:vanish/></w:rPr><w:footnoteReference w:id="8"/></w:r>`;
    const deleted = `<w:del w:id="1" w:author="A">${ref('footnote', 9)}</w:del>`;
    const pkg = open(
      p(ref('footnote', 1) + ref('footnote', 40) + hidden + deleted) +
        `<w:tbl><w:tblPr/><w:tblGrid/><w:tr><w:tc>${p(ref('endnote', '03'))}</w:tc></w:tr></w:tbl>` +
        p(run('End')),
      def('footnote', 2, 'two', ref('endnote', 1)) +
        def('footnote', 1, 'one', ref('endnote', 1)) +
        def('footnote', 8, 'hidden') +
        def('footnote', 9, 'deleted') +
        def('footnote', 6, 'uncited'),
      def('endnote', 3, 'three') +
        def('endnote', 1, 'odd type', ref('footnote', 2), ' w:type="other"') +
        def('footnote', 40, 'wrong part')
    );
    const notes = copied(pkg);
    // The fragment keeps hidden text and tracked deletions. The HTML shows neither.
    expect(notes.footnotes).toEqual(['two', 'one', 'hidden', 'deleted']);
    expect(notes.endnotes).toEqual(['three', 'odd type']);
    expect(notes.listed.map((entry) => entry.split(':')[0])).toEqual([
      'ftn2',
      'ftn1',
      'edn3',
      'edn1',
    ]);
  });

  test('ships only with the part of the text that cites it', () => {
    const pkg = open(
      p(ref('footnote', 1) + run('ab')) + p(run('cd') + ref('endnote', 1)),
      def('footnote', 1, 'foot'),
      def('endnote', 1, 'end')
    );
    const ids = paragraphIdsUnder(bodyOf(pkg.parts.get(pkg.mainDocumentPart)!));
    const range = (over: Partial<FragmentCoverage>) =>
      copied(pkg, { ...fullBodyCoverage(pkg), ...over });
    const withoutFoot = range({ startOffset: 1, coveredParagraphIds: [ids[1]!] });
    expect([withoutFoot.footnotes, withoutFoot.endnotes]).toEqual([null, ['end']]);
    const withoutEnd = range({
      endOffset: 2,
      coveredParagraphIds: [ids[0]!],
      lastMarkCovered: false,
    });
    expect([withoutEnd.footnotes, withoutEnd.endnotes]).toEqual([['foot'], null]);
  });
});

describe('pasted notes', () => {
  /** The text of the note behind each reference in the body. */
  const cited = (pkg: OoxmlPackage) => {
    const found: string[] = [];
    const visit = (node: OoxmlNode): void => {
      if (node.kind === 'textValue') return;
      if (node.kind === 'noteReference') {
        const kind = node.localName === 'footnoteReference' ? 'footnote' : 'endnote';
        const notes = pkg.parts
          .get(partNameOf(kind))!
          .root.children.filter(
            (child) =>
              child.kind !== 'textValue' &&
              attributeValueOf(child, 'id') === attributeValueOf(node, 'id')
          );
        found.push(notes.map(noteText).join('|'));
      } else node.children.forEach(visit);
    };
    visit(bodyOf(pkg.parts.get(pkg.mainDocumentPart)!));
    return found;
  };

  /** Paste a fragment into a document that has one footnote and one endnote of its own. */
  const pasted = (fragmentBytes: Uint8Array): OoxmlPackage => {
    const target = open(p(''), def('footnote', 1, 'mine'), def('endnote', 1, 'mine too'));
    const store = openStore(target);
    const [paragraphId] = paragraphIdsUnder(bodyOf(target.parts.get(target.mainDocumentPart)!));
    const result = store.applyFragmentPaste(
      { kind: 'body' },
      { paragraphId: paragraphId!, offset: 0, fragmentBytes, lastMarkCovered: true }
    );
    expect(result.ok).toBe(true);
    return store.currentPackage();
  };

  test('keep their own text through paste, save, and reopen', () => {
    const ids = Array.from({ length: 12 }, (_, index) => index + 1);
    const expected = ids.flatMap((id) => [`Foot ${id}`, `End ${id}`]);
    const pkg = pasted(copied(mixedNotes(12)).bytes);
    expect(cited(pkg)).toEqual(expected);
    expect(cited(loadPackage(writeOoxmlPackage(pkg)))).toEqual(expected);
  });

  test('come from the first definition of a duplicate id, with the notes that it cites', () => {
    // This fragment holds every definition, so the paste lookup alone decides.
    const pkg = pasted(
      writeOoxmlPackage(
        open(
          p(ref('footnote', 7)),
          def('footnote', '07', 'first', ref('endnote', 2)) +
            def('footnote', 7, 'second', ref('endnote', 3)),
          def('endnote', 3, 'three') + def('endnote', 2, 'two')
        )
      )
    );
    expect(cited(pkg)).toEqual(['first']);
    const textsIn = (kind: Kind) => pkg.parts.get(partNameOf(kind))!.root.children.map(noteText);
    expect(textsIn('footnote')).toEqual(['mine', 'first']);
    expect(textsIn('endnote')).toEqual(['mine too', 'two']);
  });
});

for (const kind of KINDS) {
  test('a long copy finishes a drawing in its referenced ' + kind + ' during the event', () => {
    const body = p(run('Body')).repeat(DEFERRED_COPY_PARAGRAPHS) + p(ref(kind, 1));
    const picture =
      '<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
      '<wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="Note drawing"/></wp:inline></w:drawing></w:r>';
    const note = def(kind, 1, 'In note', picture);
    const pkg = kind === 'footnote' ? open(body, note) : open(body, '', note);
    const copy = buildCopyFlavours({
      text: 'Body',
      cellRectangle: false,
      pkg,
      coverage: fullBodyCoverage(pkg),
      deferHtml: async () => {},
    });
    expect(copy.pendingHtml).toBeUndefined();
    const bytes = fragmentFromHtml(copy.html!)!.bytes;
    expect(strFromU8(unzipSync(bytes)['word/' + kind + 's.xml']!)).toContain('Note drawing');
  });
}

test('cell paste follows only referenced note drawings and stops at cycles', () => {
  const body = p(ref('footnote', 1) + ref('footnote', 1));
  const foot = def('footnote', 1, 'First', ref('endnote', 2));
  const drawing = '<w:r><w:drawing/></w:r>';
  const end = (extra: string) => def('endnote', 2, 'Second', ref('footnote', 1) + extra);
  const layout = (other: string) => fragmentCellLayout(writeOoxmlPackage(open(body, foot, other)));
  expect(layout(end('') + def('endnote', 3, 'Unused', drawing))).toBeNull();
  expect(layout(end(drawing))).toMatchObject({ shape: null, hasDrawing: true });
});

test('a note cited only in the replaced result of a SYMBOL field does not ship', () => {
  // The field (ECMA-376 Part 1 §17.16.5.61) shows its symbol, so the citation has no anchor.
  const mark = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
  const code = 'SYMBOL 176 \\f Symbol';
  const complex =
    mark('begin') +
    `<w:r><w:instrText>${code}</w:instrText></w:r>` +
    mark('separate') +
    ref('footnote', 3) +
    mark('end');
  const simple = `<w:fldSimple w:instr="${code}">${ref('footnote', 4)}</w:fldSimple>`;
  const { html } = noteBodySteps(
    open(
      p(run('body') + ref('footnote', 2) + ref('endnote', 2)),
      def('footnote', 2, 'cited', complex + simple + ref('footnote', 5)) +
        def('footnote', 3, 'complex') +
        def('footnote', 4, 'simple') +
        def('footnote', 5, 'nested'),
      def('endnote', 2, 'end')
    )
  );
  expect(html).toContain('°');
  expect(html).toContain('cited');
  expect(html).toContain('nested');
  expect(html).not.toContain('complex');
  expect(html).not.toContain('simple');
});
