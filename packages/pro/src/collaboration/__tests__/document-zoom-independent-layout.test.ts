/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two participants at different zoom levels lay out the same pages. The browser canvas
// reports font boxes and advances in whole pixels; measured at the painted size, that put the
// line and page breaks of one shared revision in different places for each participant. The
// layout stays the same through concurrent edits, a zoom change mid-session, undo and redo,
// and a save and reopen. A face that the host page loads during the session is measured again
// by both participants, at their own zoom levels.

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { linesOf, type SemanticLayout } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('zoom-independent-layout', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
const originalGetContext = HTMLCanvasElement.prototype.getContext;

/** Every Carlito font shorthand the canvas measured with: proof the canvas path is in use. */
const measuredFonts = new Set<string>();
/** Whether the host page has loaded its own Carlito face, which is wider than the fallback. */
let hostFaceLoaded = false;
const fontSet = new EventTarget();
const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');

/** A 2d context that rounds to whole pixels, as browsers round `fontBoundingBox*`. */
function wholePixelContext(): CanvasRenderingContext2D {
  let font = '';
  return {
    get font() {
      return font;
    },
    set font(value: string) {
      font = value;
    },
    measureText(text: string) {
      if (font.includes('Carlito')) measuredFonts.add(font);
      const match = /(\d+(?:\.\d+)?)px/.exec(font);
      const sizePx = match ? Number(match[1]) : 11;
      return {
        width: Math.round(
          text.length * sizePx * (hostFaceLoaded && font.includes('Carlito') ? 0.61 : 0.53)
        ),
        fontBoundingBoxAscent: Math.round((sizePx * 1950) / 2048),
        fontBoundingBoxDescent: Math.round((sizePx * 550) / 2048),
      };
    },
  } as CanvasRenderingContext2D;
}

beforeEach(() => {
  measuredFonts.clear();
  hostFaceLoaded = false;
  Object.defineProperty(document, 'fonts', { configurable: true, value: fontSet });
  HTMLCanvasElement.prototype.getContext = (() =>
    wholePixelContext()) as unknown as typeof originalGetContext;
});
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
  HTMLCanvasElement.prototype.getContext = originalGetContext;
  if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
  else Reflect.deleteProperty(document, 'fonts');
});

function mount(options: Parameters<typeof createDocxEditor>[0]) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ ...options, container });
  editors.push(editor);
  return editor;
}

const SENTENCE = 'The parties agree to the terms set out in this agreement and its schedules';
const paragraphs = Array.from(
  { length: 60 },
  (_, index) =>
    `<w:p><w:r><w:rPr><w:rFonts w:ascii="Carlito" w:hAnsi="Carlito"/><w:sz w:val="22"/></w:rPr>` +
    `<w:t xml:space="preserve">${index + 1}. ${SENTENCE} ${SENTENCE}</w:t></w:r></w:p>`
).join('');

/** Line and page breaks, by paragraph index so the ids of each replica do not matter. */
function breaks(editor: Editor): string {
  const layout: SemanticLayout = editor.surface!.layout();
  const order = new Map(editor.surface!.session.paragraphIds().map((id, index) => [id, index]));
  return layout.pages
    .map((page) =>
      linesOf({ ...layout, pages: [page] })
        .map((line) => {
          const first = line.spans[0];
          const at = first ? `${order.get(first.range.paragraphId)}:${first.range.start}` : '-';
          return `${at}@${line.box.y.toFixed(3)}+${line.box.height.toFixed(3)}`;
        })
        .join(' ')
    )
    .join(' / ');
}

test('participants at different zoom levels lay out the same pages through edits', async () => {
  const pair = await harness.pair(zipDocument(paragraphs));
  const open = (peer: Peer, author: string, zoom: number) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      author,
      zoom,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  };
  const alice = open(pair.alice, 'Alice', 0.75);
  const bob = open(pair.bob, 'Bob', 1.5);
  const converge = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
    expect(breaks(alice)).toBe(breaks(bob));
  };
  expect(alice.surface!.layout().pages.length).toBeGreaterThan(1);
  // The text was measured by the canvas fallback (no font file for Carlito), and only at the
  // fixed measurement sizes, never at either participant's painted size.
  expect(measuredFonts.size).toBeGreaterThan(0);
  for (const font of measuredFonts) {
    expect(font).not.toMatch(/\b11px\b|\b22px\b/);
  }
  converge();

  // Concurrent edits: Alice types in paragraph 2, Bob deletes words in paragraph 5.
  const ids = () => alice.surface!.session.paragraphIds();
  const bobIds = () => bob.surface!.session.paragraphIds();
  alice.surface!.setSelection({
    anchor: { paragraphId: ids()[1]!, offset: 3 },
    head: { paragraphId: ids()[1]!, offset: 3 },
  });
  bob.surface!.setSelection({
    anchor: { paragraphId: bobIds()[4]!, offset: 3 },
    head: { paragraphId: bobIds()[4]!, offset: 40 },
  });
  alice.surface!.type('Additional words that move the line breaks of this paragraph. ');
  bob.surface!.deleteBackward();
  await Promise.resolve();
  converge();

  // A zoom change mid-session keeps the shared layout.
  expect(alice.setZoom(1.25).ok).toBe(true);
  expect(bob.setZoom(0.5).ok).toBe(true);
  converge();

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await Promise.resolve();
  converge();
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await Promise.resolve();
  converge();

  // The host page finishes loading its own face for the family. Both participants measure
  // again and agree, and edits after it still converge.
  const beforeFace = breaks(alice);
  hostFaceLoaded = true;
  fontSet.dispatchEvent(new Event('loadingdone'));
  expect(breaks(alice)).not.toBe(beforeFace);
  converge();
  alice.surface!.type('More words after the face arrived. ');
  await Promise.resolve();
  converge();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await Promise.resolve();
  converge();

  const expected = breaks(alice);
  for (const [editor, zoom] of [
    [alice, 2],
    [bob, 0.75],
  ] as const) {
    const reopened = mount({ document: new Uint8Array(await editor.save()), zoom });
    expect(breaks(reopened)).toBe(expected);
  }
});
