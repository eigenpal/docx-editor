// Deterministic gate for whole-document formatting on a document full of content controls.
//
// Toolbar state, Select All, and Bold must not read every content control once per selected
// paragraph (`w:sdt`, §17.5.2.29 and §17.5.2.31; `w:sdtPr`, `CT_SdtPr`, §17.5.2.38). That
// scan answered "does a control lock or bind content" (`w:lock`, §17.5.2.23; `ST_Lock`,
// §17.18.49; `w:dataBinding`, §17.5.2.6). On the 243-page controls fixture, it kept one
// keypress busy for more than five minutes in a browser. The fixtures without controls could
// not show it.
//
// Wall-clock time stays in `bun run bench:format:browser`. This gate counts content control
// property reads, which does not depend on the machine. It uses the same generator as
// `e2e/fixtures/synthetic-long-proposal-controls.docx` with fewer sections. Under happy-dom,
// the full fixture lays out every page at Select All, which takes gigabytes. A regression reads
// about paragraphs × controls times for each toolbar slot: about 2.3 million reads on this
// 6-section document, against a limit of about 300.

import { checked } from './action-evidence.ts';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { buildSyntheticProposal } from '../create-synthetic-long-proposal-fixture.mjs';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { CHROME_GROUPS, chromeSlotId } from '../../packages/core/src/editor/chrome-controls.ts';
import { toolbarCommandStates } from '../../packages/core/src/editor/toolbar-commands.ts';
import {
  contentControlsIn,
  countContentControlPropertyReadsForTest,
} from '../../packages/core/src/store/package/content-control-nodes.ts';

const SECTIONS = 6;

/** Wait for `check`, giving the open its macrotasks: a long document opens in slices. */
async function until(check: () => boolean, timeoutMs = 60_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('the document did not finish opening');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('whole-document format commands read each content control a bounded number of times', async () => {
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    document: new Uint8Array(await buildSyntheticProposal({ controls: true, sections: SECTIONS })),
  });
  await until(() => !!editor.surface && editor.snapshot().editable);
  const surface = editor.surface!;
  const slots = CHROME_GROUPS.flatMap((group) =>
    group.controls.map((control) => chromeSlotId(group, control))
  );

  // Select All lays out the whole document first; keep that out of the measured steps.
  expect(editor.exec({ type: 'selectAll' })).toMatchObject({ ok: true });
  const controls = contentControlsIn(surface.session.part().root).length;
  const ids = surface.session.paragraphIds();
  const paragraphs = ids.length;
  const last = ids[paragraphs - 1]!;
  const whole: ReturnType<typeof editor.getSelectionRange> = {
    anchor: { blockId: ids[0]!, offset: 0 },
    head: { blockId: last, offset: editor.getParagraphText(last)!.text.length },
    scope: { kind: 'body' },
  };
  // One control per section, the table of contents, and ten insured-name controls and two
  // table-note controls per section.
  expect(controls).toBe(1 + SECTIONS * 13);
  expect(paragraphs).toBeGreaterThan(130 * SECTIONS);

  // Toolbar state reads each control a few times. Bold checks the controls around each run it
  // writes, so its reads follow the paragraphs, not the controls.
  const toolbarLimit = 4 * controls;
  const formatLimit = 16 * paragraphs;
  const reads = countContentControlPropertyReadsForTest;

  expect(reads(() => editor.exec({ type: 'selectAll' }))).toBeLessThanOrEqual(toolbarLimit);
  expect(reads(() => toolbarCommandStates(editor, slots))).toBeLessThanOrEqual(toolbarLimit);
  expect(editor.getSelectionRange()).toEqual(whole);
  expect(editor.getSelectionFormatting()?.bold).toBe(false);
  let bold: ReturnType<typeof editor.exec> | undefined;
  expect(
    reads(() => {
      bold = editor.exec({ type: 'toggleMark', mark: 'bold' });
    })
  ).toBeLessThanOrEqual(formatLimit);
  expect(bold).toEqual({ ok: true, changed: true });
  expect(editor.getSelectionRange()).toEqual(whole);
  expect(editor.getSelectionFormatting()?.bold).toBe(true);
  expect(reads(() => toolbarCommandStates(editor, slots))).toBeLessThanOrEqual(toolbarLimit);
  let undo: ReturnType<typeof editor.exec> | undefined;
  expect(
    reads(() => {
      undo = editor.exec({ type: 'undo' });
    })
  ).toBeLessThanOrEqual(formatLimit);
  expect(undo).toMatchObject({ ok: true, changed: true });
  expect(editor.getSelectionRange()).toEqual(whole);
  expect(editor.getSelectionFormatting()?.bold).toBe(false);
  checked('format', ['command:selectAll', 'command:toggleMark', 'command:undo']);
  editor.destroy();
}, 120_000);
