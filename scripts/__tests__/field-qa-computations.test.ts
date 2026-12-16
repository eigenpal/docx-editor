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

test('300 calculation and table cases survive update, undo, redo, save, reopen, and another update', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'field-computations-'));
  const dispose: (() => void)[] = [];
  async function open(bytes: Uint8Array, pageCount = 20) {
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
      if (Date.now() > deadline) throw new Error('Opening the calculation file timed out');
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
  try {
    execFileSync(process.execPath, [resolve(import.meta.dir, '../create-field-qa.mjs'), folder]);
    const rows: Case[] = JSON.parse(await readFile(join(folder, 'computations.json'), 'utf8'));
    expect(rows).toHaveLength(240);
    const bytes = Uint8Array.from(await readFile(join(folder, 'fields-computed.docx')));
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
    check(bytes, true);
    const editor = await open(bytes);
    expect(editor.can(all).ok).toBe(true);
    expect(editor.exec(all).ok).toBe(true);
    check(await save(editor));
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    check(await save(editor), true);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    const saved = await save(editor);
    check(saved);
    const reopened = await open(saved);
    check(await save(reopened));
    expect(reopened.exec(all).ok).toBe(true);
    check(await save(reopened));

    const tables: (Case & { resultIndex: number })[] = JSON.parse(
      await readFile(join(folder, 'tables.json'), 'utf8')
    );
    const tableInput = Uint8Array.from(await readFile(join(folder, 'fields-tables.docx')));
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
    checkTables(tableInput, true);
    const tableEditor = await open(tableInput, 5);
    expect(tableEditor.exec(all).ok).toBe(true);
    checkTables(await save(tableEditor));
    expect(tableEditor.exec({ type: 'undo' }).ok).toBe(true);
    checkTables(await save(tableEditor), true);
    expect(tableEditor.exec({ type: 'redo' }).ok).toBe(true);
    const tableOutput = await save(tableEditor);
    checkTables(tableOutput);
    const tableReopened = await open(tableOutput, 5);
    expect(tableReopened.exec(all).ok).toBe(true);
    checkTables(await save(tableReopened));
  } finally {
    for (const close of dispose) close();
    await rm(folder, { recursive: true, force: true });
  }
}, 60000);
