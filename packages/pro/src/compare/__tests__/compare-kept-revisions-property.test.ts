/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Seeded random markups for `keepOriginalRevisions`: insertions and deletions of text,
// paragraph marks, links, table rows, and formatting records by another author, compared with
// random edits of their accepted text. Every compare either refuses with a stable reason or
// gives a result whose three views hold: accepting all gives the revised text, rejecting all
// gives the original's rejected text, and rejecting only the compare's changes, then accepting
// the rest, gives the original's accepted text.
import { expect, test } from 'bun:test';
import {
  applyTreeOp,
  readOoxmlPackage,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { buildDocx } from '../../../../../scripts/compare-corpus/docx-builder.ts';
import { compareDocuments } from '../index.ts';

const THEM = 'w:author="Them" w:date="2026-12-01T10:00:00Z"';
const WORDS = ['alpha', 'beta', 'gamma', 'delta', 'omega', 'term', 'fee', 'notice'];

type State = 'plain' | 'ins' | 'del' | 'fmt';
interface Para {
  readonly segments: readonly (readonly [string, State])[];
  mark: 'plain' | 'ins' | 'del';
  readonly centered: boolean;
  readonly link: boolean;
}
type Row = { readonly paragraph: Para; readonly state: 'plain' | 'ins' | 'del' };

/** A small deterministic generator, so a failure names its case. */
class Cases {
  #seed: number;
  #id = 1;
  constructor(seed: number) {
    this.#seed = seed;
  }
  next(): number {
    this.#seed = (this.#seed * 1103515245 + 12345) & 0x7fffffff;
    return this.#seed / 0x7fffffff;
  }
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)]!;
  }
  words(count: number): string {
    return `${Array.from({ length: count }, () => this.pick(WORDS)).join(' ')} `;
  }
  id(): number {
    return this.#id++;
  }
  paragraph(last: boolean, force?: State): Para {
    const segments = Array.from(
      { length: 1 + Math.floor(this.next() * 3) },
      () =>
        [
          this.words(1 + Math.floor(this.next() * 2)),
          force ?? this.pick<State>(['plain', 'plain', 'ins', 'del', 'fmt']),
        ] as const
    );
    const mark: Para['mark'] = last
      ? 'plain'
      : force === 'ins' || force === 'del'
        ? force
        : this.pick(['plain', 'plain', 'plain', 'ins', 'del'] as const);
    return { segments, mark, centered: this.next() < 0.15, link: this.next() < 0.15 };
  }
  edit(line: string): string {
    const words = line.trim().split(' ').filter(Boolean);
    for (let edits = Math.floor(this.next() * 3); edits > 0; edits--) {
      if (this.next() < 0.4 && words.length > 1)
        words.splice(Math.floor(this.next() * words.length), 1);
      else words.splice(Math.floor(this.next() * (words.length + 1)), 0, this.pick(WORDS));
    }
    return `${words.join(' ')} `;
  }
}

function runXml(cases: Cases, text: string, state: State): string {
  const t = `<w:t xml:space="preserve">${text}</w:t>`;
  switch (state) {
    case 'plain':
      return `<w:r>${t}</w:r>`;
    case 'fmt':
      return `<w:r><w:rPr><w:b/><w:rPrChange w:id="${cases.id()}" ${THEM}><w:rPr/></w:rPrChange></w:rPr>${t}</w:r>`;
    case 'ins':
      return `<w:ins w:id="${cases.id()}" ${THEM}><w:r>${t}</w:r></w:ins>`;
    case 'del':
      return `<w:del w:id="${cases.id()}" ${THEM}><w:r><w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`;
  }
}

function paragraphXml(cases: Cases, paragraph: Para): string {
  const mark =
    paragraph.mark === 'plain'
      ? ''
      : `<w:rPr><w:${paragraph.mark} w:id="${cases.id()}" ${THEM}/></w:rPr>`;
  const centered = paragraph.centered ? '<w:jc w:val="center"/>' : '';
  const record = paragraph.centered
    ? `<w:pPrChange w:id="${cases.id()}" ${THEM}><w:pPr/></w:pPrChange>`
    : '';
  const pPr = mark || centered ? `<w:pPr>${centered}${mark}${record}</w:pPr>` : '';
  let content = paragraph.segments.map(([text, state]) => runXml(cases, text, state)).join('');
  if (paragraph.link) content = `<w:hyperlink w:anchor="x">${content}</w:hyperlink>`;
  return `<w:p>${pPr}${content}</w:p>`;
}

/** The accepted text of paragraphs, one line per paragraph mark that stays. */
function acceptedLines(paragraphs: readonly Para[]): string[] {
  const out: string[] = [];
  let line = '';
  for (const paragraph of paragraphs) {
    for (const [text, state] of paragraph.segments) if (state !== 'del') line += text;
    if (paragraph.mark !== 'del') {
      out.push(line);
      line = '';
    }
  }
  return out;
}

/**
 * The paragraphs with every change of the original accepted, formatting kept, and a word added
 * at the end of some of them: a revised document that keeps the original's formatting.
 */
function acceptedXml(cases: Cases, paragraphs: readonly Para[]): string[] {
  const out: string[] = [];
  let runs = '';
  for (const paragraph of paragraphs) {
    let own = '';
    for (const [text, state] of paragraph.segments) {
      if (state === 'del') continue;
      const rPr = state === 'fmt' ? '<w:rPr><w:b/></w:rPr>' : '';
      own += `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r>`;
    }
    runs += paragraph.link && own ? `<w:hyperlink w:anchor="x">${own}</w:hyperlink>` : own;
    if (paragraph.mark === 'del') continue;
    if (cases.next() < 0.5) runs += `<w:r><w:t xml:space="preserve">${cases.words(1)}</w:t></w:r>`;
    const pPr = paragraph.centered ? '<w:pPr><w:jc w:val="center"/></w:pPr>' : '';
    out.push(`<w:p>${pPr}${runs}</w:p>`);
    runs = '';
  }
  return out;
}

const plainParagraph = (text: string) =>
  `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const table = (rows: readonly string[]) =>
  `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>${rows.join('')}</w:tbl>`;
const rowXml = (cases: Cases, inner: string, state: Row['state']) =>
  `<w:tr>${state === 'plain' ? '' : `<w:trPr><w:${state} w:id="${cases.id()}" ${THEM}/></w:trPr>`}<w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr>${inner}</w:tc></w:tr>`;

type Element = Exclude<OoxmlNode, { kind: 'textValue' }>;
const isElement = (node: OoxmlNode): node is Element => node.kind !== 'textValue';
const kids = (node: Element): Element[] => node.children.filter(isElement) as Element[];

function sitesBy(node: OoxmlNode, author: string, out: string[] = []): string[] {
  if (!isElement(node)) return out;
  if (node.attributes.some((item) => item.localName === 'author' && item.value === author))
    out.push(node.id);
  for (const child of node.children) sitesBy(child, author, out);
  return out;
}

function lines(part: OoxmlPart): string[] {
  const out: string[] = [];
  const visit = (node: Element) => {
    if (node.localName !== 'p') return kids(node).forEach(visit);
    let text = '';
    const walk = (child: Element) => {
      if (child.localName === 't')
        text += child.children.map((item) => (isElement(item) ? '' : item.value)).join('');
      kids(child).forEach(walk);
    };
    walk(node);
    out.push(text.replace(/\s+/g, ' ').trim());
  };
  visit(part.root as Element);
  return out.filter(Boolean);
}

/** Each revision of the other side as `name id: text`, with the text it holds or marks. */
function revisionsOf(part: OoxmlPart): string[] {
  const out = new Map<string, string>();
  const theirs = (node: Element) =>
    node.attributes.some((item) => item.localName === 'author' && item.value === 'Them');
  const keyOf = (node: Element) => {
    const key = `${node.localName} ${node.attributes.find((item) => item.localName === 'id')?.value}`;
    if (!out.has(key)) out.set(key, '');
    return key;
  };
  /** A run's format record marks its text; a paragraph's record marks the paragraph's text. */
  const records = (node: Element): Element[] => {
    const properties = kids(node).find((child) => child.localName === `${node.localName}Pr`);
    if (!properties) return [];
    return kids(properties).filter(
      (child) =>
        (child.localName === 'rPrChange' || child.localName === 'pPrChange') && theirs(child)
    );
  };
  const visit = (node: Element, open: readonly string[]) => {
    let next = open;
    if (node.localName !== 'rPrChange' && node.localName !== 'pPrChange' && theirs(node))
      next = [...next, keyOf(node)];
    if (node.localName === 'r' || node.localName === 'p')
      next = [...next, ...records(node).map(keyOf)];
    if (node.localName === 't' || node.localName === 'delText') {
      const text = node.children.map((item) => (isElement(item) ? '' : item.value)).join('');
      for (const key of open) out.set(key, out.get(key)! + text);
    }
    if (node.localName === 'rPrChange' || node.localName === 'pPrChange') return;
    kids(node).forEach((child) => visit(child, next));
  };
  visit(part.root as Element, []);
  return [...out].map(([key, text]) => `${key}: ${text}`).sort();
}

function decided(
  part: OoxmlPart,
  op: 'acceptAllRevisions' | 'rejectAllRevisions',
  author?: string
) {
  const sites = author === undefined ? undefined : sitesBy(part.root, author);
  if (sites?.length === 0) return part;
  const result = applyTreeOp(part, sites ? { op, siteNodeIds: sites } : { op });
  if (!result.ok && result.reason === 'unknown-revision') return part;
  if (!result.ok) throw new Error(`${op}: ${result.reason}`);
  return result.part;
}

function main(bytes: Uint8Array): OoxmlPart {
  const read = readOoxmlPackage(bytes);
  if (!read.ok) throw new Error(read.reason);
  return read.package.parts.get(read.package.mainDocumentPart)!;
}

/** Runs one case: the outcome name, and a description of any view that does not hold. */
function check(original: Uint8Array, revised: Uint8Array, detectFormatChanges: boolean) {
  const result = compareDocuments(original, revised, {
    authorName: 'Us',
    keepOriginalRevisions: true,
    detectFormatChanges,
    date: new Date('2026-12-12T00:00:00Z'),
  });
  if (!result.ok) return { outcome: `${result.code}:${result.reason}`, wrong: '' };
  if (!result.changed) return { outcome: 'unchanged', wrong: '' };
  const out = main(result.bytes);
  const before = main(original);
  const views: [string, string[], string[]][] = [
    ['accept', lines(decided(out, 'acceptAllRevisions')), lines(main(revised))],
    [
      'reject',
      lines(decided(out, 'rejectAllRevisions')),
      lines(decided(before, 'rejectAllRevisions')),
    ],
    [
      'original',
      lines(decided(decided(out, 'rejectAllRevisions', 'Us'), 'acceptAllRevisions')),
      lines(decided(before, 'acceptAllRevisions')),
    ],
    // Every revision of the original stays, with its id, and with the text it marks.
    ['records', revisionsOf(decided(out, 'rejectAllRevisions', 'Us')), revisionsOf(before)],
  ];
  const wrong = views
    .filter(([, got, want]) => JSON.stringify(got) !== JSON.stringify(want))
    .map(([name]) => name)
    .join(',');
  return { outcome: 'ok', wrong };
}

const ALLOWED = new Set(['ok', 'unchanged', 'unsupportedContent:originalRevisions']);

test('random markups of paragraphs and links: every result holds its three views', () => {
  const tally = new Map<string, number>();
  for (const seed of [7, 11]) {
    const cases = new Cases(seed);
    for (let index = 0; index < 60; index++) {
      const count = 2 + Math.floor(cases.next() * 5);
      const paragraphs = Array.from({ length: count }, (_, at) =>
        cases.paragraph(at === count - 1)
      );
      const plain = paragraphs.map((paragraph) => ({
        ...paragraph,
        segments: paragraph.segments.map(
          ([text, state]) => [text, state === 'fmt' ? 'plain' : state] as const
        ),
        centered: false,
      }));
      const original = buildDocx({
        body: plain.map((paragraph) => paragraphXml(cases, paragraph)).join(''),
      });
      const edited = acceptedLines(plain).map((line) => cases.edit(line));
      if (cases.next() < 0.3 && edited.length > 1)
        edited.splice(Math.floor(cases.next() * edited.length), 1);
      if (cases.next() < 0.3)
        edited.splice(Math.floor(cases.next() * edited.length), 0, cases.words(3));
      const revised = buildDocx({ body: edited.map(plainParagraph).join('') });
      const { outcome, wrong } = check(original, revised, true);
      expect({ seed, index, wrong }).toEqual({ seed, index, wrong: '' });
      expect(ALLOWED.has(outcome)).toBe(true);
      tally.set(outcome, (tally.get(outcome) ?? 0) + 1);
    }
  }
  // Refusals stay rare: only a whole link built from several insertions cannot be kept.
  expect((tally.get('ok') ?? 0) + (tally.get('unchanged') ?? 0)).toBeGreaterThanOrEqual(110);
}, 60_000);

test('random markups with tables, rows, and formatting records: every result holds', () => {
  const tally = new Map<string, number>();
  for (const seed of [3, 5]) {
    const cases = new Cases(seed);
    for (let index = 0; index < 50; index++) {
      const before = Array.from({ length: 1 + Math.floor(cases.next() * 3) }, () =>
        cases.paragraph(false)
      );
      before[before.length - 1]!.mark = 'plain';
      const rows: Row[] = Array.from({ length: 2 + Math.floor(cases.next() * 3) }, () => {
        const state = cases.pick<Row['state']>(['plain', 'plain', 'ins', 'del']);
        return { state, paragraph: cases.paragraph(true, state === 'plain' ? undefined : state) };
      });
      const after = [cases.paragraph(true)];
      const original = buildDocx({
        body:
          before.map((paragraph) => paragraphXml(cases, paragraph)).join('') +
          table(rows.map((row) => rowXml(cases, paragraphXml(cases, row.paragraph), row.state))) +
          after.map((paragraph) => paragraphXml(cases, paragraph)).join(''),
      });
      // Half of the revised documents keep the original's formatting and add words; the other
      // half are plain text with word edits, which drop the formatting the original records.
      const keepsLook = cases.next() < 0.5;
      const revisedParagraphs = (paragraphs: readonly Para[]) =>
        keepsLook
          ? acceptedXml(cases, paragraphs)
          : acceptedLines(paragraphs).map((line) => plainParagraph(cases.edit(line)));
      const keptRows = rows
        .filter((row) => row.state !== 'del')
        .map((row) => revisedParagraphs([row.paragraph])[0] ?? plainParagraph(''));
      if (cases.next() < 0.3 && keptRows.length > 1)
        keptRows.splice(Math.floor(cases.next() * keptRows.length), 1);
      const revised = buildDocx({
        body:
          revisedParagraphs(before).join('') +
          // A table whose rows the original all deletes is gone from the revised document.
          (keptRows.length > 0
            ? table(keptRows.map((paragraph) => rowXml(cases, paragraph, 'plain')))
            : '') +
          revisedParagraphs(after).join(''),
      });
      const { outcome, wrong } = check(original, revised, cases.next() < 0.5);
      expect({ seed, index, wrong }).toEqual({ seed, index, wrong: '' });
      expect(ALLOWED.has(outcome)).toBe(true);
      tally.set(outcome, (tally.get(outcome) ?? 0) + 1);
    }
  }
  // Plain revised documents drop the formatting that the original records a change on, so
  // most of them refuse when the original has a formatting record.
  expect(tally.get('ok') ?? 0).toBeGreaterThanOrEqual(45);
}, 60_000);
