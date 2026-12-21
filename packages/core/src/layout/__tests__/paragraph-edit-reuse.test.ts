// Small edits in long w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) on one editing
// surface. The surface keeps the lines that close before an edit and breaks
// the rest again. Generated paragraphs mix runs (w:r, CT_R, §17.3.2.25) with
// other properties (w:rPr, CT_RPr, §17.3.2.28), text (w:t, CT_Text, §17.3.3.31),
// tabs (w:tab, CT_Empty, §17.3.3.32), breaks (w:br, CT_Br, §17.3.3.1),
// alignment (w:jc, CT_Jc, §17.3.1.13), indents (w:ind, CT_Ind, §17.3.1.12)
// and many scripts. After each edit, Undo and Redo, the layout must equal a
// fresh layout without a cache.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { layoutSemanticDocument, type PageGeometry } from '../index.ts';
import { createSessionBreakCache } from '../layout-cache.ts';
import { editedParagraphTestRecorder } from '../paragraph-edit-reuse.ts';
import type { TextMeasurer } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/**
 * Widths differ for each character and pair of characters, so a break that
 * reads its neighbours differently gives another layout.
 */
const measurer: TextMeasurer = {
  measure(text, style) {
    let width = 0;
    let previous = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      width += code === 32 ? 2.5 : 3 + (code % 7) * 0.75;
      if ((previous * 31 + code) % 5 === 0) width -= 0.4;
      previous = code;
    }
    const size = style.fontSizePt / 11;
    return (
      width * size * (style.horizontalScalePercent / 100) + text.length * style.characterSpacingPt
    );
  },
  lineMetrics(style) {
    const height = 14 * (style.fontSizePt / 11);
    return { height, baseline: height * 0.8 };
  },
};

const GEOMETRY: PageGeometry = {
  width: 420,
  height: 360,
  margin: { top: 30, right: 30, bottom: 30, left: 30 },
};

/** Deterministic generator (mulberry32). */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
  };
}
type Random = ReturnType<typeof random>;

const WORDS: Record<string, readonly string[]> = {
  latin: ['service', 'level', 'credit', 'notice', 'a', 'of', 'period', 'report', 'measure'],
  accented: ['naïve', 'café', 'Straße', 'żółw', 'Ångström', 'façade', 'e\u0301te\u0301'],
  cyrillic: ['привет', 'мир', 'договор', 'срок', 'и'],
  greek: ['λόγος', 'και', 'χρόνος'],
  cjk: ['漢字', 'かな', 'カナ', '中文文本', '、', '。', '「引用」'],
  arabic: ['مرحبا', 'بالعالم', 'عقد'],
  hebrew: ['שלום', 'עולם'],
  thai: ['สวัสดี', 'ภาษาไทย'],
  symbols: ['42', '3.14', '(note)', '—', '“quoted”', '👍🏽', 'a\u00a0b', '-', 'x/y'],
  long: ['x'.repeat(140), 'supercalifragilistic'.repeat(4)],
};
const MIXES: readonly (readonly string[])[] = [
  ['latin'],
  ['latin'],
  ['latin', 'accented', 'symbols'],
  ['latin', 'cyrillic', 'greek'],
  ['latin', 'cjk'],
  ['latin', 'arabic', 'hebrew'],
  ['latin', 'thai'],
  ['latin', 'long'],
  ['latin', 'accented', 'cjk', 'arabic', 'symbols', 'long'],
];
const RUN_PROPERTIES = [
  '',
  '',
  '<w:b/>',
  '<w:sz w:val="28"/>',
  '<w:i/><w:sz w:val="18"/>',
  '<w:spacing w:val="10"/>',
  '<w:caps/>',
  '<w:vertAlign w:val="superscript"/>',
];
const PARAGRAPH_PROPERTIES = [
  '',
  '',
  '<w:jc w:val="both"/>',
  '<w:jc w:val="center"/>',
  '<w:jc w:val="right"/>',
  '<w:jc w:val="distribute"/>',
  '<w:ind w:firstLine="720"/>',
  '<w:ind w:left="720" w:hanging="360"/>',
  '<w:spacing w:line="300" w:lineRule="exact"/>',
  '<w:bidi/>',
];

/** A run's text uses \t for w:tab and \n for w:br. */
type Run = { readonly props: string; readonly text: string; readonly wrap?: 'ins' | 'del' };

function words(rng: Random, mix: readonly string[], count: number): string {
  let text = '';
  for (let i = 0; i < count; i++) {
    const word = rng.pick(WORDS[rng.pick(mix)]!);
    const gap = rng.next();
    text += word + (gap < 0.02 ? '\t' : gap < 0.03 ? '\n' : gap < 0.06 ? '  ' : ' ');
  }
  return text;
}

function generate(rng: Random): { runs: Run[]; paragraphProps: string; mix: readonly string[] } {
  const mix = rng.pick(MIXES);
  const runs: Run[] = [];
  const count = 1 + rng.int(5);
  const total = 150 + rng.int(250);
  for (let i = 0; i < count; i++) {
    const plain = i === 0 || rng.next() < 0.5;
    const wrap = i > 0 && rng.next() < 0.3 ? rng.pick(['ins', 'del'] as const) : undefined;
    runs.push({
      props: plain ? '' : rng.pick(RUN_PROPERTIES),
      text: words(rng, mix, Math.ceil(total / count)),
      ...(wrap ? { wrap } : {}),
    });
  }
  return { runs, paragraphProps: rng.pick(PARAGRAPH_PROPERTIES), mix };
}

const escape = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// w:ins (CT_RunTrackChange, §17.13.5.18), w:del (§17.13.5.14) and
// w:delText (CT_Text, §17.3.3.7).
function runXml(run: Run, index: number): string {
  const tag = run.wrap === 'del' ? 'w:delText' : 'w:t';
  let content = '';
  for (const part of run.text.split(/([\t\n])/)) {
    if (part === '\t') content += '<w:tab/>';
    else if (part === '\n') content += '<w:br/>';
    else if (part) content += `<${tag} xml:space="preserve">${escape(part)}</${tag}>`;
  }
  const xml = `<w:r>${run.props ? `<w:rPr>${run.props}</w:rPr>` : ''}${content}</w:r>`;
  return run.wrap
    ? `<w:${run.wrap} w:id="${index + 1}" w:author="Reviewer" w:date="2020-01-01T00:00:00Z">${xml}</w:${run.wrap}>`
    : xml;
}

const paragraphXml = (runs: readonly Run[], props: string) =>
  `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${runs.map((run, i) => runXml(run, i)).join('')}</w:p>`;

const short = (text: string) => paragraphXml([{ props: '', text }], '');

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

/** One random edit: insert, delete, replace, a new run boundary, or new run properties. */
function edit(rng: Random, runs: readonly Run[], mix: readonly string[]): Run[] {
  const next = runs.map((run) => ({ ...run }));
  const index = rng.next() < 0.6 ? next.length - 1 : rng.int(next.length);
  const run = next[index]!;
  // Most edits are near the end of the run, where most lines are kept.
  const at =
    rng.next() < 0.7
      ? Math.max(0, run.text.length - 1 - rng.int(Math.min(run.text.length, 80)))
      : rng.int(run.text.length + 1);
  const kind = rng.int(8);
  const insert = (text: string) =>
    (next[index] = { ...run, text: run.text.slice(0, at) + text + run.text.slice(at) });
  if (kind === 0) insert(rng.pick(['q', 'Q', ' ', 'é', '中', 'ש', '\t', '👍🏽', '\u00a0']));
  else if (kind === 1) insert(words(rng, mix, 1 + rng.int(3)));
  else if (kind === 2)
    next[index] = { ...run, text: run.text.slice(0, at) + run.text.slice(at + 1 + rng.int(6)) };
  else if (kind === 3) {
    const removed = 1 + rng.int(4);
    next[index] = {
      ...run,
      text: run.text.slice(0, at) + rng.pick(['x', ' ', 'longer']) + run.text.slice(at + removed),
    };
  } else if (kind === 4 && at > 0 && at < run.text.length)
    next.splice(
      index,
      1,
      { ...run, text: run.text.slice(0, at) },
      { props: rng.pick(RUN_PROPERTIES), text: run.text.slice(at) }
    );
  else if (kind === 5) next[index] = { ...run, props: rng.pick(RUN_PROPERTIES) };
  else if (kind === 6) insert('\n');
  else insert(' '.repeat(1 + rng.int(3)));
  // A cut can split a surrogate pair. Keep the XML well formed.
  return next.filter((r) => r.text.length > 0).map((r) => ({ ...r, text: r.text.toWellFormed() }));
}

const FIRST_SEED = 1;
const SEEDS = 40;

describe('edited long paragraphs', () => {
  test('a key near the end keeps the earlier lines and the same pages', () => {
    const text = 'word '.repeat(2000) + 'ALPHA';
    const page = (inserted: string) =>
      load(
        short('before') +
          paragraphXml([{ props: '', text: text + inserted + 'original' }], '') +
          short('after')
      );
    const cache = createSessionBreakCache<never>();
    const first = page('');
    expect(layoutSemanticDocument(first, 0, { measurer, geometry: GEOMETRY, cache }).pages).toEqual(
      layoutSemanticDocument(first, 0, { measurer, geometry: GEOMETRY }).pages
    );
    const log = editedParagraphTestRecorder();
    try {
      for (const state of ['q', 'qq', 'q', '']) {
        const part = page(state);
        expect(
          layoutSemanticDocument(part, 0, { measurer, geometry: GEOMETRY, cache }).pages
        ).toEqual(layoutSemanticDocument(part, 0, { measurer, geometry: GEOMETRY }).pages);
      }
      // The paragraph has about 140 lines. Each edit breaks only the last few.
      expect(log.kept).toBeGreaterThan(400);
      expect(log.broken).toBeLessThan(40);
    } finally {
      log.dispose();
    }
  });

  test('an edit near the start breaks the whole paragraph', () => {
    const text = 'word '.repeat(600);
    const page = (head: string) => load(paragraphXml([{ props: '', text: head + text }], ''));
    const cache = createSessionBreakCache<never>();
    layoutSemanticDocument(page(''), 0, { measurer, geometry: GEOMETRY, cache });
    const log = editedParagraphTestRecorder();
    try {
      const part = page('q');
      expect(
        layoutSemanticDocument(part, 0, { measurer, geometry: GEOMETRY, cache }).pages
      ).toEqual(layoutSemanticDocument(part, 0, { measurer, geometry: GEOMETRY }).pages);
      expect(log.kept).toBe(0);
    } finally {
      log.dispose();
    }
  });

  test('generated edits, Undo and Redo match a fresh layout', () => {
    const log = editedParagraphTestRecorder();
    let kept = 0;
    try {
      for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed++) {
        const rng = random(seed);
        const { runs, paragraphProps, mix } = generate(rng);
        const columns =
          seed % 6 === 0 ? '<w:sectPr><w:cols w:num="2" w:space="360"/></w:sectPr>' : '';
        const body = (paragraph: readonly Run[]) =>
          short('opening') + paragraphXml(paragraph, paragraphProps) + short('closing') + columns;
        const history: Run[][] = [runs];
        const cache = createSessionBreakCache<never>();
        const check = (state: readonly Run[], label: string) => {
          const part = load(body(state));
          const fresh = layoutSemanticDocument(part, 0, { measurer, geometry: GEOMETRY }).pages;
          const cached = layoutSemanticDocument(part, 0, { measurer, geometry: GEOMETRY, cache });
          expect(cached.pages, `seed ${seed} ${label}`).toEqual(fresh);
        };
        check(runs, 'open');
        for (let step = 0; step < 6; step++) {
          history.push(edit(rng, history.at(-1)!, mix));
          check(history.at(-1)!, `edit ${step}`);
        }
        // Undo twice, then Redo twice.
        check(history[history.length - 2]!, 'undo 1');
        check(history[history.length - 3]!, 'undo 2');
        check(history[history.length - 2]!, 'redo 1');
        check(history[history.length - 1]!, 'redo 2');
      }
      kept = log.kept;
    } finally {
      log.dispose();
    }
    // The generated edits must also exercise the kept lines, not only the fallback.
    expect(kept).toBeGreaterThan(500);
  }, 60_000);

  test('a long paragraph in a table cell matches a fresh layout', () => {
    const text = 'cell text '.repeat(500);
    const page = (tail: string) =>
      load(
        '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr>' +
          '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
          `<w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${short(text + tail)}</w:tc>` +
          `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${short('beside')}</w:tc></w:tr></w:tbl>` +
          short('after')
      );
    const cache = createSessionBreakCache<never>();
    for (const tail of ['', 'q', 'qq', 'q']) {
      const part = page(tail);
      expect(
        layoutSemanticDocument(part, 0, { measurer, geometry: GEOMETRY, cache }).pages
      ).toEqual(layoutSemanticDocument(part, 0, { measurer, geometry: GEOMETRY }).pages);
    }
  });
});
