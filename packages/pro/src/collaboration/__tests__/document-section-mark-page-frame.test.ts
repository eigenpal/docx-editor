/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two editors change a page-anchored text frame (w:framePr, CT_FramePr, ECMA-376 Part 1
// §17.3.1.11) and the empty section mark after it (w:sectPr, CT_SectPr, §17.6.18), before a
// continuous section (w:type, CT_SectType, §17.6.22). Whether the mark is empty decides where the
// next section starts, so both replicas and the saved file must give the same positions.
//
// Positions are page-content points. The labels take 0 to 24, and the frame 47 to 143.

import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { createFixedMeasurer, layoutSemanticDocument } from '@docx-editor.dev/core/layout';
import { writeOoxmlPackage, type OoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { loadPackage, packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;

const measurer = createFixedMeasurer(6, 10);
const harness = createPeerHarness('section-mark-page-frame', { offlineEditing: true });
const editors: Editor[] = [];

let now = 1_800_000_000_000;
/** Move past the shared undo manager's capture window, so the next edit is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
  setSystemTime();
});

const GEOMETRY =
  '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/>';
const spacing = (height: number) =>
  `<w:spacing w:before="0" w:after="0" w:line="${height * 20}" w:lineRule="exact"/>`;
const p = (text: string, properties = '') =>
  `<w:p><w:pPr>${properties}${spacing(12)}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const FRAME =
  '<w:framePr w:hSpace="180" w:wrap="around" w:vAnchor="page" w:hAnchor="margin" w:y="2380"/>';

const BODY =
  p('Label0') +
  p('Label1') +
  Array.from({ length: 8 }, (_, index) => p(`Frame${index}`, FRAME)).join('') +
  `<w:p><w:pPr>${spacing(30)}<w:sectPr>${GEOMETRY}</w:sectPr></w:pPr></w:p>` +
  p('Next') +
  `<w:sectPr><w:type w:val="continuous"/>${GEOMETRY}</w:sectPr>`;
const LAST_FRAME_PARAGRAPH = 9;
const SECTION_MARK = 10;
/** 99 characters of 6pt wrap to two lines in the 468pt column, so the frame grows by 12pt. */
const SECOND_LINE = ' word'.repeat(20).slice(1);

/** The top of the next section's first line, in compatibility mode 15. */
function nextSectionTop(pkg: OoxmlPackage): number {
  const part = pkg.parts.get(pkg.mainDocumentPart)!;
  const layout = layoutSemanticDocument(part, 0, { measurer, compatibilityMode: 15 });
  expect(layout.pages).toHaveLength(1);
  for (const fragment of layout.pages[0]!.fragments) {
    if (fragment.kind !== 'paragraph') continue;
    const line = fragment.lines[0];
    if (line?.spans.map((span) => span.text).join('') === 'Next') return line.box.y;
  }
  throw new Error('the next section has no line');
}

async function peers() {
  const pair = await harness.pair(zipDocument(BODY));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  /** Both replicas and the reopened file agree, and put the next section at `expected`. */
  const expectBoth = (expected: number) => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(left)).toBe(packageFingerprint(right));
    expect(nextSectionTop(left)).toBeCloseTo(expected, 0);
    expect(nextSectionTop(right)).toBe(nextSectionTop(left));
    expect(nextSectionTop(loadPackage(writeOoxmlPackage(left)))).toBe(nextSectionTop(left));
  };
  return { pair, alice, bob, flush, expectBoth };
}

function typeAt(editor: Editor, index: number, offset: number, text: string): void {
  const at = { paragraphId: editor.surface!.session.paragraphIds()[index]!, offset };
  editor.surface!.setSelection({ anchor: at, head: at });
  editor.surface!.type(text);
}

test('a peer’s frame edit moves the next section in both editors, with undo and redo', async () => {
  const { alice, expectBoth } = await peers();
  expectBoth(143);
  later();
  typeAt(alice, LAST_FRAME_PARAGRAPH, 0, SECOND_LINE);
  expectBoth(155);
  later();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth(143);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expectBoth(155);
});

test('concurrent frame and section mark edits give both editors the same positions', async () => {
  const { pair, alice, bob, flush, expectBoth } = await peers();
  later();
  pair.pause();
  typeAt(alice, LAST_FRAME_PARAGRAPH, 0, SECOND_LINE);
  // Text on the mark returns it to the ordinary flow: below the frame, with its 30pt line.
  typeAt(bob, SECTION_MARK, 0, 'Mark');
  flush();
  pair.resume();
  expectBoth(185);
  later();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth(173);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expectBoth(185);
});

test('undo of text on the section mark returns the next section to the frame bottom', async () => {
  const { bob, expectBoth } = await peers();
  later();
  typeAt(bob, SECTION_MARK, 0, 'Mark');
  expectBoth(173);
  later();
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth(143);
});
