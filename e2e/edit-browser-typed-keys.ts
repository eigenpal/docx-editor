// Press each editing key in Chromium and check the document that it leaves.
// A route gets credit only from the trusted keydown and the result of that key.
import { expect, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { loadHarness, twoFrames } from './edit-browser-bench-harness.ts';
import { bodyCompositionFixture } from './empty-line-composition-fixture.ts';

const FIXTURE = 'editing-keys.docx';
const TEXT = ['first', 'word beta gamma', 'last'];
/** The caret starts inside "beta", so a wrong direction or distance changes the result. */
const START = { paragraph: 1, offset: 7 };

// Expected text, written by hand. Each entry is one w:p (CT_P, ECMA-376 Part 1 §17.3.1.22).
// "\n" is a w:br (CT_Br, §17.3.3.1) and "\f" is a w:br of type "page" (ST_BrType, §17.18.4).
// No formatting is queued. The result shows what each key does, not that pendingBreak ran.
const EDITS = [
  {
    press: 'Enter',
    name: 'Enter',
    action: 'pendingBreak["splitParagraph",true]',
    text: ['first', 'word be', 'ta gamma', 'last'],
    caret: { paragraph: 2, offset: 0 },
  },
  {
    press: 'Shift+Enter',
    name: 'Shift+Enter',
    action: 'pendingBreak["insertLineBreak",true]',
    text: ['first', 'word be\nta gamma', 'last'],
    caret: { paragraph: 1, offset: 8 },
  },
  {
    press: 'Control+Enter',
    name: 'Ctrl+Enter',
    action: 'pendingBreak["insertPageBreak",true]',
    text: ['first', 'word be', '\f', 'ta gamma', 'last'],
    caret: { paragraph: 3, offset: 0 },
  },
  {
    press: 'Backspace',
    name: 'Backspace',
    action: 'deleteBackward',
    text: ['first', 'word bta gamma', 'last'],
    caret: { paragraph: 1, offset: 6 },
  },
  {
    press: 'Delete',
    name: 'Delete',
    action: 'deleteForward',
    text: ['first', 'word bea gamma', 'last'],
    caret: { paragraph: 1, offset: 7 },
  },
  {
    press: 'Control+Backspace',
    name: 'Ctrl+Backspace',
    action: 'deleteWordBackward',
    text: ['first', 'word ta gamma', 'last'],
    caret: { paragraph: 1, offset: 5 },
  },
  {
    press: 'Control+Delete',
    name: 'Ctrl+Delete',
    action: 'deleteWordForward',
    text: ['first', 'word be gamma', 'last'],
    caret: { paragraph: 1, offset: 7 },
  },
];
const UNDO = { press: 'Control+z', name: 'Ctrl+z', action: 'undo' };
const REDO = { press: 'Control+y', name: 'Ctrl+y', action: 'redo' };

/** Read the text of a saved word/document.xml without the editor's own reader. */
function savedText(xml: string): string[] {
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const part = new DOMParser().parseFromString(xml, 'application/xml');
  return Array.from(part.getElementsByTagNameNS(w, 'p'), (paragraph) => {
    let text = '';
    for (const node of paragraph.getElementsByTagNameNS(w, '*')) {
      if (node.localName === 't') text += node.textContent;
      if (node.localName === 'br') text += node.getAttributeNS(w, 'type') === 'page' ? '\f' : '\n';
    }
    return text;
  });
}

async function readDocument(page: Page) {
  const { saved, ...state } = await page.evaluate(async () => {
    const hook = window.__DOCX_EDITOR_E2E__!;
    const ids = (hook.getEditor() as DocxEditorInstance).surface!.session.paragraphIds();
    const at = (point: { paragraphId: string; offset: number }) => ({
      paragraph: ids.indexOf(point.paragraphId),
      offset: point.offset,
    });
    const selection = hook.benchmarkSelection()!;
    // Join the text of each paragraph in page order. A break has no visible character.
    const painted = new Map<string, string>();
    for (const span of document.querySelectorAll<HTMLElement>(
      '.docx-page [data-paragraph-id][data-start]:not([data-docx-hf] *)'
    )) {
      const id = span.dataset.paragraphId!;
      painted.set(id, (painted.get(id) ?? '') + span.textContent!.replace(/[\n\f]/g, ''));
    }
    return {
      anchor: at(selection.anchor),
      caret: at(selection.head),
      painted: [...painted.values()].filter(Boolean),
      fingerprint: hook.fingerprint(),
      canUndo: hook.canUndo(),
      canRedo: hook.canRedo(),
      saved: Array.from((await hook.saveBytes())!),
    };
  });
  const xml = strFromU8(unzipSync(Uint8Array.from(saved))['word/document.xml']!);
  return { ...state, text: await page.evaluate(savedText, xml) };
}

/** Record what the browser delivered, so a claim never depends on what the test sent. */
async function recordKeys(page: Page) {
  return page.evaluateHandle(() => {
    const keys: { name: string; trusted: boolean; onPages: boolean; prevented: boolean }[] = [];
    const inputs: string[] = [];
    const modifier = (event: KeyboardEvent) =>
      ['Control', 'Shift', 'Alt', 'Meta'].includes(event.key);
    window.addEventListener(
      'keydown',
      (event) => {
        if (modifier(event)) return;
        const held = [
          event.ctrlKey && 'Ctrl',
          event.metaKey && 'Meta',
          event.altKey && 'Alt',
          event.shiftKey && 'Shift',
        ].filter(Boolean);
        keys.push({
          name: [...held, event.key].join('+'),
          trusted: event.isTrusted,
          onPages: !!(event.target as Element).closest?.('.docx-pages'),
          prevented: false,
        });
      },
      true
    );
    window.addEventListener('keydown', (event) => {
      if (!modifier(event)) keys.at(-1)!.prevented = event.defaultPrevented;
    });
    window.addEventListener('beforeinput', (event) => inputs.push(event.inputType), true);
    return () => ({ keys: keys.splice(0), inputs: inputs.splice(0) });
  });
}

/** Put the caret at START. This also focuses the pages. */
async function placeCaret(page: Page, mode: 'edit' | 'view') {
  const placed = await page.evaluate(
    ({ mode, fraction }) =>
      window.__DOCX_EDITOR_E2E__!.prepareEditBenchmark(0.5, mode, fraction)?.offset,
    { mode, fraction: START.offset / TEXT[START.paragraph]!.length }
  );
  expect(placed).toBe(START.offset);
  await twoFrames(page);
}

/** Wait for the loaded document. The old one differs in its history or its text. */
async function waitForDocument(page: Page, text: string[]) {
  await page.waitForFunction((expected) => {
    const hook = window.__DOCX_EDITOR_E2E__!;
    const surface = (hook.getEditor() as DocxEditorInstance | null)?.surface;
    if (!surface || hook.canUndo() || hook.canRedo()) return false;
    if (document.querySelector('[data-docx-opening-preview], [data-docx-layout-pending]'))
      return false;
    const actual = surface.session.paragraphIds().map((id) => hook.benchmarkParagraphModelText(id));
    return JSON.stringify(actual) === JSON.stringify(expected);
  }, text);
  await twoFrames(page);
}

async function openAgain(page: Page) {
  await page.evaluate(async (name) => {
    const response = await fetch('/' + name);
    window.__DOCX_EDITOR_E2E__!.getEditor()!.load(await response.arrayBuffer());
  }, FIXTURE);
  await waitForDocument(page, TEXT);
  await placeCaret(page, 'edit');
}

/** Returns the routes that the browser delivered and whose complete result is correct. */
export async function exerciseEditingKeys(page: Page): Promise<string[]> {
  const body = bodyCompositionFixture(
    TEXT.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')
  );
  await page.route('**/' + FIXTURE, (route) => route.fulfill({ body }));
  await loadHarness(page, async () => {}, false, FIXTURE);
  const recorder = await recordKeys(page);
  const send = async (press: string) => {
    await page.keyboard.press(press);
    await twoFrames(page);
    const { keys, inputs } = await recorder.evaluate((take) => take());
    expect(keys, press).toHaveLength(1);
    return { ...keys[0]!, inputs };
  };
  // The beforeinput handler can make the same edit. An empty list shows that the keydown made it.
  const handled = async ({ press, name }: { press: string; name: string }) => {
    const key = await send(press);
    expect(key).toEqual({ name, trusted: true, onPages: true, prevented: true, inputs: [] });
    return key.name;
  };
  await placeCaret(page, 'edit');
  const opened = await readDocument(page);
  expect(opened).toMatchObject({
    text: TEXT,
    painted: TEXT,
    anchor: START,
    caret: START,
    canUndo: false,
    canRedo: false,
  });

  // An empty history accepts both keys and changes nothing. This earns no credit.
  for (const key of [UNDO, REDO]) {
    await handled(key);
    expect(await readDocument(page), 'empty history: ' + key.name).toEqual(opened);
  }

  // A key for another control never reaches the pages. This earns no credit.
  const word = EDITS.find(({ action }) => action === 'deleteWordBackward')!;
  await page.evaluate(() => {
    const input = document.body.appendChild(document.createElement('input'));
    input.id = 'other-control';
    input.focus();
  });
  expect(await send(word.press)).toMatchObject({ name: word.name, onPages: false });
  expect(await readDocument(page), 'other focus').toEqual(opened);
  await page.evaluate(() => document.getElementById('other-control')!.remove());

  // A host can cancel a key that does reach the pages. The next press works without a new focus.
  await placeCaret(page, 'edit');
  await page.evaluate(() =>
    window.addEventListener(
      'keydown',
      function cancel(event) {
        if (event.key !== 'Backspace') return;
        event.preventDefault();
        window.removeEventListener('keydown', cancel, true);
      },
      true
    )
  );
  await handled(word);
  expect(await readDocument(page), 'canceled key').toEqual(opened);
  await handled(word);
  expect((await readDocument(page)).text).toEqual(word.text);

  const proved = new Set<string>();
  for (const edit of EDITS) {
    await openAgain(page);
    const before = await readDocument(page);
    expect(before).toMatchObject({ text: TEXT, caret: START, canUndo: false, canRedo: false });

    const edited = await handled(edit);
    const after = await readDocument(page);
    const visible = edit.text.map((text) => text.replace(/[\n\f]/g, '')).filter(Boolean);
    expect(after, edit.name).toMatchObject({
      text: edit.text,
      painted: visible,
      anchor: edit.caret,
      caret: edit.caret,
      canUndo: true,
      canRedo: false,
    });
    expect(after.fingerprint).not.toBe(before.fingerprint);

    // One Undo empties the history, so the key made one edit.
    const undone = await handled(UNDO);
    expect(await readDocument(page), 'undo ' + edit.name).toEqual({ ...before, canRedo: true });
    const redone = await handled(REDO);
    expect(await readDocument(page), 'redo ' + edit.name).toEqual(after);

    const reopened = await page.evaluate(() => window.__DOCX_EDITOR_E2E__!.saveAndReopen());
    expect(reopened).toEqual({ ok: true });
    await waitForDocument(page, edit.text);
    expect(await readDocument(page), 'reopen ' + edit.name).toMatchObject({
      text: edit.text,
      painted: visible,
    });

    proved.add('key:edit:' + edited + ':' + edit.action);
    proved.add('key:edit:' + undone + ':' + UNDO.action);
    proved.add('key:edit:' + redone + ':' + REDO.action);
  }

  // Viewing refuses each key, with an edit to undo and an edit to redo. This earns no credit.
  const [first, second] = [EDITS[3]!, EDITS[4]!];
  await openAgain(page);
  await handled(first);
  const kept = await readDocument(page);
  await handled(second);
  await handled(UNDO);
  await placeCaret(page, 'view');
  const viewed = await readDocument(page);
  expect(viewed).toMatchObject({ text: first.text, canUndo: true, canRedo: true });
  for (const { press, name } of [...EDITS, UNDO, REDO]) {
    // The pages leave a refused key to the browser. The browser must not edit either.
    expect(await send(press), 'viewing key ' + name).toEqual({
      name,
      trusted: true,
      onPages: true,
      prevented: false,
      inputs: [],
    });
    expect(await readDocument(page), 'viewing ' + name).toEqual(viewed);
  }
  // Editing works again with the same history.
  await page.evaluate(() => window.__DOCX_EDITOR_E2E__!.getEditor()!.setEditingMode('editing'));
  await handled(UNDO);
  expect(await readDocument(page)).toMatchObject({ text: TEXT, canUndo: false, canRedo: true });
  await handled(REDO);
  expect(await readDocument(page)).toMatchObject({
    text: kept.text,
    fingerprint: kept.fingerprint,
    canUndo: true,
  });
  return [...proved];
}
