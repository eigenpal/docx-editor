// A scripted write that would take a paragraph out while the editor suggests. `w:p` (CT_P,
// ECMA-376 Part 1 §17.3.1.22) has no tracked removal of its own: a suggestion strikes its text
// and its mark (`w:del`, CT_TrackChange, §17.13.5.15). A write with no such form refuses, so
// nothing leaves the document without a decision. The published module tests cover the writes that
// can be suggested; these tests cover the gate behind them.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import type { AutomationHost, AutomationOperation } from '../../automation/protocol.ts';
import type { TreeDocOp } from '../../store/store/tree-ops.ts';
import { createBrowserAutomationHost } from '../automation-host.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { beginEditorPreview } from '../editor-preview.ts';
import {
  SUGGESTING_PARAGRAPH_DELETE_REFUSAL,
  SUGGESTING_STORY_REPLACE_REFUSAL,
} from '../surface-suggesting-structure.ts';
import { stubReviewModule } from './review-test-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

const DOCUMENT = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body>${p('one')}${p('two')}${p('three')}</w:body></w:document>`
  ),
});

const mounted: (() => void)[] = [];
afterEach(() => mounted.splice(0).forEach((cleanup) => cleanup()));

function suggesting(review: boolean): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: DOCUMENT,
    author: 'Ada',
    fonts: [],
    ...(review ? { modules: [stubReviewModule()] } : {}),
  });
  mounted.push(() => {
    editor.destroy();
    container.remove();
  });
  editor.surface!.setEditingMode('suggest');
  return editor;
}

async function savedXml(editor: DocxEditorInstance): Promise<string> {
  const part = unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!;
  return new TextDecoder().decode(part);
}

type Value = { readonly kind: string };
function one<T extends Value>(host: AutomationHost, operation: AutomationOperation): T {
  const [result] = host.execute({ operations: [operation] }).results;
  if (result?.status !== 'ok') throw new Error(`${operation.op} failed`);
  return result.value as unknown as T;
}

/** The write that a host plans from handles, and why it refuses. */
function write(host: AutomationHost, plan: (body: never, paragraphs: never[]) => unknown) {
  const { handle: document } = one<Value & { handle: never }>(host, { op: 'getDocument' });
  const { handle: body } = one<Value & { handle: never }>(host, { op: 'getBody', document });
  const { handles } = one<Value & { handles: never[] }>(host, { op: 'getParagraphs', body });
  const response = host.execute({ operations: [plan(body, handles) as AutomationOperation] });
  const failed = response.results.find((result) => result.status === 'error');
  const error = failed?.status === 'error' ? failed.error : null;
  return { ok: response.ok, code: error?.code, detail: error?.detail };
}

const deleteSecond = (_: never, all: never[]) => ({ op: 'deleteParagraph', paragraph: all[1] });
const clear = (body: never) => ({ op: 'replaceSpan', span: { body }, text: '' });
const replaceBlocks = (body: never) => ({ op: 'replaceStoryBlocks', body, paragraphs: ['new'] });

describe('in suggesting mode, a write that removes paragraphs untracked', () => {
  test('refuses at the surface, whichever caller sends the op', async () => {
    const editor = suggesting(true);
    const surface = editor.surface!;
    const before = await savedXml(editor);
    const [first] = surface.session.paragraphIds();
    const storyRootId = surface.session.part().root.id;
    for (const [op, reason] of [
      [{ op: 'deleteBlock', blockId: first! }, SUGGESTING_PARAGRAPH_DELETE_REFUSAL],
      [
        { op: 'replaceStoryBlocks', storyRootId, paragraphs: ['new'] },
        SUGGESTING_STORY_REPLACE_REFUSAL,
      ],
    ] satisfies [TreeDocOp, string][]) {
      const outcome = surface.applyAutomationOps(() => [op]);
      expect(outcome).toMatchObject({ committed: false, rejected: true, reason });
    }
    expect(await savedXml(editor)).toBe(before);
  });

  test('refuses a replacement of every block, in the page and in a preview', async () => {
    const editor = suggesting(true);
    const before = await savedXml(editor);
    const live = write(createBrowserAutomationHost(editor), replaceBlocks);
    const preview = beginEditorPreview(editor);
    if (!preview.ok) throw new Error(preview.reason);
    const previewed = write(preview.fork.host, replaceBlocks);
    preview.fork.end();
    expect(live).toMatchObject({ ok: false, code: 'unsupported-capability' });
    expect(previewed).toEqual(live);
    expect(await savedXml(editor)).toBe(before);
  });

  test('refuses without a review module, which is what decides a suggestion', async () => {
    for (const plan of [deleteSecond, clear]) {
      const editor = suggesting(false);
      const before = await savedXml(editor);
      expect(write(createBrowserAutomationHost(editor), plan)).toEqual({
        ok: false,
        code: 'unsupported-capability',
        detail: 'review-module-required',
      });
      expect(await savedXml(editor)).toBe(before);
    }
  });

  test('strikes the paragraphs with a review module', async () => {
    for (const [plan, marks] of [
      [deleteSecond, 1],
      [clear, 2],
    ] as const) {
      const editor = suggesting(true);
      expect(write(createBrowserAutomationHost(editor), plan).ok).toBe(true);
      const xml = await savedXml(editor);
      expect(xml.match(/<w:rPr><w:del [^>]*"Ada"/g)).toHaveLength(marks);
      expect(editor.surface!.session.paragraphIds()).toHaveLength(3);
    }
  });

  test('removes the paragraphs again after suggesting stops', async () => {
    const editor = suggesting(true);
    editor.surface!.setEditingMode('edit');
    expect(write(createBrowserAutomationHost(editor), deleteSecond).ok).toBe(true);
    expect(editor.surface!.session.paragraphIds()).toHaveLength(2);
  });
});
