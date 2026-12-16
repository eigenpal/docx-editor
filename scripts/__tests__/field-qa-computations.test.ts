// Check the actual generated file through the editor. The field parser and
// formula evaluator do not generate the expected values.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import {
  createDocxEditor,
  type DocxEditorInstance,
} from '../../packages/core/src/editor/docx-editor.ts';
import { progressiveOpenPending } from '../../packages/core/src/editor/surface-progressive-open.ts';

interface Case {
  id: string;
  code: string;
  expected: string;
  saved: string;
  title: string;
  page: number;
}

function values(bytes: Uint8Array) {
  const xml = strFromU8(unzipSync(bytes)['word/document.xml']!);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const found = new Map<string, string>();
  for (const p of doc.getElementsByTagName('w:p')) {
    const texts = Array.from(p.getElementsByTagName('w:t'), (t) => t.textContent ?? '');
    const id = texts[0]?.trim();
    if (!id || !/^C\d{3}$/.test(id)) continue;
    found.set(id, texts.length > 2 ? texts.at(-1)! : '');
  }
  return found;
}

function tableValues(bytes: Uint8Array) {
  const xml = strFromU8(unzipSync(bytes)['word/document.xml']!);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  return Array.from(doc.getElementsByTagName('w:tr'), (row) =>
    Array.from(row.getElementsByTagName('w:tc'), (cell) =>
      Array.from(cell.getElementsByTagName('w:t'), (t) => t.textContent ?? '').join('')
    )
  );
}

interface ReferenceCase {
  id: string;
  group: string;
  code: string;
  variant: string;
  saved: string;
}

// Independent answer key for the five editable variants of each group.
// The sixth variant locks all twelve results. The fixed page labels come
// from explicit page breaks in the full document, not the editor's layout.
function primaryResult(row: ReferenceCase) {
  if (row.variant === 'locked') return row.saved;
  const index = Number(row.id) - 1,
    variant = Math.floor(index / 12) % 6,
    example = index % 12;
  const label = ['harbor light', 'Blue PORT', 'école nord', 'quay seven', 'river bend'][variant]!;
  const upper = label.toUpperCase(),
    lower = label.toLowerCase(),
    first = label[0]!.toUpperCase() + label.slice(1);
  const title = lower
    .split(' ')
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(' ');
  switch (row.group) {
    case 'text':
      return [label, upper, lower, first, title, upper, lower, upper, title, first, label, label][
        example
      ]!;
    case 'pages': {
      const n = String(13 + variant),
        roman = ['XIII', 'XIV', 'XV', 'XVI', 'XVII'][variant]!;
      const alpha = 'MNOPQ'[variant]!;
      return [
        n,
        roman,
        roman.toLowerCase(),
        alpha,
        alpha.toLowerCase(),
        n,
        '0' + n,
        roman,
        roman.toLowerCase(),
        '- ' + n + ' -',
        roman,
        n,
      ][example]!;
    }
    case 'links':
      return (
        [label, String(19 + variant), 'above', 'above', 'above', 'above'][example] ?? row.saved
      );
    case 'legacy': {
      const counter = variant === 0 ? '1' : '7';
      return [counter, counter, '5', 'VI'][example - 6] ?? row.saved;
    }
    case 'calculation':
      return ['5', '42', '2.50', '4', '5', null, 'yes', 'no', '1'][example] ?? row.saved;
    case 'metadata':
      // Count the authored body text, excluding instructions and results.
      return ['5499', '29632'][example - 9] ?? row.saved;
    case 'dates': {
      const date = '2026-03-05',
        time = '14:07:09';
      return (
        [date, time, null, null, null, date, '14:07', 'March', null, null, date, time][example] ??
        row.saved
      );
    }
    case 'forward': {
      const page = String(68 + 2 * variant);
      const roman = ['lxviii', 'lxx', 'lxxii', 'lxxiv', 'lxxvi'][variant]!;
      const alpha = ['PPP', 'RRR', 'TTT', 'VVV', 'XXX'][variant]!;
      return [
        'north jetty',
        page,
        'north jetty',
        page,
        roman,
        'North Jetty',
        'below',
        'on page ' + page,
        'NORTH JETTY',
        'north jetty',
        '0' + page,
        alpha,
      ][example]!;
    }
    default:
      return row.saved;
  }
}

const storyResults = [
  'OPEN WATER',
  'below',
  'on page 7',
  'VII',
  '007',
  '1',
  'viii',
  '- 8 -',
  'Open Water',
  'above',
  'on page 7',
  '27',
  'AA',
  '28',
  'Signed copy',
  'Approved',
  'OLDS17',
  '7',
  'Open Water',
  'below',
  'above',
  'on page 7',
  '7',
  'Edition 7',
];
const linkResults = [
  'outer harbor',
  'outer harbor',
  '8',
  'Outer Harbor',
  'below',
  'on page 8',
  'VIII',
  'Outer harbor',
  'OUTER HARBOR',
  'viii',
  '008',
  'Fixed link',
];

function referenceValues(input: Uint8Array) {
  const zip = unzipSync(input);
  const values = new Map<string, string>();
  for (const part of ['word/document.xml', 'word/footnotes.xml', 'word/footer1.xml']) {
    if (!zip[part]) continue;
    const xml = new DOMParser().parseFromString(strFromU8(zip[part]!), 'application/xml');
    const paragraphs = Array.from(xml.getElementsByTagName('w:p'), (p) => {
      // A drawing's text box has its own paragraphs. Read each paragraph once.
      if (p.getElementsByTagName('w:p').length) return '';
      return Array.from(p.getElementsByTagName('w:t'), (t) => t.textContent ?? '').join('');
    });
    for (const [index, text] of paragraphs.entries()) {
      // These generated paragraphs put a field after its label and arrow.
      // Tables put the result in the next cell. Two story cases share a line.
      for (const m of text.matchAll(/(?:^| {3})(\d{3}|[SL]\d{2})   [^→]*?   →   /g)) {
        const id = m[1]!;
        const trailing = text.slice(m.index! + m[0].length);
        const table = /^\d/.test(id) && Math.floor((Number(id) - 1) / 12) % 6 === 3;
        const actual = (table ? paragraphs[index + 1] : trailing.split(/ {3,}/)[0])?.trim();
        if (actual === undefined || values.has(id)) throw Error('Missing or repeated result ' + id);
        values.set(id, actual);
      }
    }
  }
  return values;
}

test('1,200 field cases survive update, undo, redo, save, reopen, and another update', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'field-computations-'));
  const dispose: (() => void)[] = [];
  async function open(bytes: Uint8Array, pageCount: number) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      document: bytes,
      fonts: [],
      fieldDate: new Date(2026, 2, 5, 14, 7, 9),
    });
    dispose.push(() => {
      editor.destroy();
      container.remove();
    });
    const deadline = Date.now() + 15000;
    while (!editor.surface || progressiveOpenPending(editor.surface)) {
      if (Date.now() > deadline) throw new Error('Opening the field document timed out');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(editor.surface.layout().pages.length).toBe(pageCount);
    return editor;
  }
  const dates: Record<string, string> = {
    '@date': '2026-03-05',
    '@time': '14:07:09',
    '@year': '2026',
    '@minute': '14:07',
  };
  const all = { type: 'updateFields', scope: 'document' } as const;
  const save = async (editor: DocxEditorInstance) => new Uint8Array(await editor.save());
  const exercise = async (
    name: string,
    pages: number,
    verify: (data: Uint8Array, original?: boolean) => void
  ) => {
    const bytes = Uint8Array.from(await readFile(join(folder, 'fields-' + name + '.docx')));
    verify(bytes, true);
    const editor = await open(bytes, pages);
    expect(editor.can(all).ok, name).toBe(true);
    expect(editor.exec(all).ok, name).toBe(true);
    verify(await save(editor));
    expect(editor.exec({ type: 'undo' }).ok, name).toBe(true);
    verify(await save(editor), true);
    expect(editor.exec({ type: 'redo' }).ok, name).toBe(true);
    const saved = await save(editor);
    verify(saved);
    const reopened = await open(saved, pages);
    verify(await save(reopened));
    expect(reopened.exec(all).ok, name).toBe(true);
    verify(await save(reopened));
    for (const close of dispose.splice(0)) close();
  };
  try {
    execFileSync(process.execPath, [resolve(import.meta.dir, '../create-field-qa.mjs'), folder]);
    const rows: Case[] = JSON.parse(await readFile(join(folder, 'computations.json'), 'utf8'));
    expect(rows).toHaveLength(240);
    function check(output: Uint8Array, initial = false) {
      const result = values(output);
      expect(result.size).toBe(rows.length);
      const diffs = [];
      for (const row of rows) {
        const actual = result.get(row.id);
        const expected = initial ? row.saved : (dates[row.expected] ?? row.expected);
        if (actual !== expected) diffs.push([row.id, row.code, expected, actual]);
      }
      expect(diffs).toEqual([]);
    }
    await exercise('computed', 20, check);

    const tables: (Case & { resultIndex: number })[] = JSON.parse(
      await readFile(join(folder, 'tables.json'), 'utf8')
    );
    function checkTables(output: Uint8Array, initial = false) {
      const values = tableValues(output);
      expect(values).toHaveLength(60);
      expect(
        tables.flatMap(({ id, resultIndex, code, saved, expected }, i) => {
          const value = values[i]![resultIndex];
          const target = initial ? saved : expected;
          return value === target ? [] : [[id, code, target, value]];
        })
      ).toEqual([]);
    }
    await exercise('tables', 5, checkTables);

    for (const [name, indexName, pages, count] of [
      ['all', 'cases', 78, 864],
      ['stories', 'stories', 3, 24],
      ['navigation', 'navigation', 2, 12],
    ] as const) {
      const index: ReferenceCase[] = JSON.parse(
        await readFile(join(folder, indexName + '.json'), 'utf8')
      );
      expect(index).toHaveLength(count);
      const verify = (data: Uint8Array, original = false) => {
        const result = referenceValues(data);
        const answers =
          name === 'all'
            ? index.map(primaryResult)
            : name === 'stories'
              ? storyResults
              : linkResults;
        expect(answers).toHaveLength(count);
        const diffs = index.flatMap((row, i) => {
          const expected = original ? row.saved : answers[i];
          const actual = result.get(row.id);
          return actual === expected ? [] : [[row.id, row.code, expected, actual]];
        });
        expect(diffs, name).toEqual([]);
        expect(result.size, name).toBe(count);
      };
      await exercise(name, pages, verify);
    }
  } finally {
    for (const close of dispose) close();
    await rm(folder, { recursive: true, force: true });
  }
}, 60000);
