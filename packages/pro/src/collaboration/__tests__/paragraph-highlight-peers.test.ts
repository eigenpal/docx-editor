/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A paragraph highlight belongs to one reader. Two peers type, undo, redo, and delete around
// it on generated pages (w:pageBreakBefore, CT_OnOff, ECMA-376 Part 1, §17.3.1.23). The band
// stays on its paragraph, the other peer sees none, and the saved text has no trace of it.
import { expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const TARGET = '0000000A';
const PAGES = 24;
const paragraphs = Array.from({ length: PAGES * 2 }, (_, i) => `Paragraph ${i}`);

async function until(check: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error('The shared text and the highlight did not settle');
}

test('two peers edit around a highlight that only one of them shows', async () => {
  const harness = createPeerHarness('paragraph-highlight');
  const views: { editor: DocxEditorInstance; scroller: HTMLElement }[] = [];
  const mount = (peer: Peer) => {
    peer.detach();
    // State a viewport, so only the pages near it mount.
    const scroller = document.createElement('div');
    scroller.className = 'docx-editor__scroll-container';
    Object.defineProperty(scroller, 'clientHeight', { value: 800 });
    const container = scroller.appendChild(document.createElement('div'));
    document.body.append(scroller);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    views.push({ editor, scroller });
    return editor;
  };
  const bands = (view: number) => [
    ...views[view]!.scroller.querySelectorAll<HTMLElement>('[data-docx-anchor-highlight]'),
  ];
  try {
    const pair = await harness.pair(
      zipDocument(
        paragraphs
          .map(
            (text, i) =>
              `<w:p xmlns:w14="${W14}"${i === 1 ? ` w14:paraId="${TARGET}"` : ''}>` +
              (i && i % 2 === 0 ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : '') +
              `<w:r><w:t>${text}</w:t></w:r></w:p>`
          )
          .join('')
      )
    );
    const left = mount(pair.alice);
    const right = mount(pair.bob);
    await until(() => views.every(({ editor }) => !!editor.surface));
    expect(left.surface!.layout().pages).toHaveLength(PAGES);
    expect(
      views[0]!.scroller.querySelectorAll('.docx-page[data-materialized="true"]').length
    ).toBeLessThan(PAGES / 2);
    const [first, target] = left.surface!.session.paragraphIds();
    const select = (editor: DocxEditorInstance, id: string, start: number, end = start) =>
      editor.exec({
        type: 'setSelection',
        range: {
          anchor: { paragraphId: id, offset: start },
          head: { paragraphId: id, offset: end },
        },
      });
    /** The band covers the lines of its paragraph on the first page, with 4px of padding. */
    const placed = () => {
      // Reading the layout paints a pending remote edit, which can replace the page. Read it first.
      const { pages } = left.surface!.layout();
      const painted = bands(0);
      if (painted.length !== 1) return false;
      const block = pages[0]!.fragments.find(
        (item) => item.kind === 'paragraph' && item.paragraphId === target
      );
      if (block?.kind !== 'paragraph') return false;
      const scale = left.getRenderScale();
      const line = block.lines[0]!.box;
      return (
        Math.abs(parseFloat(painted[0]!.style.top) - (line.y * scale - 4)) < 0.01 &&
        painted[0]!.closest('[data-page-index]')!.getAttribute('data-page-index') === '0'
      );
    };
    const settled = async (expected: readonly string[], highlighted = true) => {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
      await until(() =>
        views.every(({ editor }) => editor.surface!.session.bodyText() === expected.join('\n'))
      );
      await until(() => (highlighted ? placed() : bands(0).length === 0));
      expect(bands(1)).toHaveLength(0);
    };
    const withText = (a: string, b: string) => [a, b, ...paragraphs.slice(2)];

    expect(left.highlightAnchor({ paraId: TARGET }, { animation: false, timeoutMs: null })).toBe(
      true
    );
    await settled(paragraphs);

    // Concurrent typing: one peer before the highlight, the other inside it.
    pair.pause();
    select(left, first!, 0);
    select(right, target!, 0);
    expect(left.exec({ type: 'insertText', text: 'Long '.repeat(40) }).ok).toBe(true);
    expect(right.exec({ type: 'insertText', text: 'New ' }).ok).toBe(true);
    pair.resume();
    const typed = withText('Long '.repeat(40) + 'Paragraph 0', 'New Paragraph 1');
    await settled(typed);
    expect(left.exec({ type: 'undo' }).ok).toBe(true);
    await settled(withText('Paragraph 0', 'New Paragraph 1'));
    expect(left.exec({ type: 'redo' }).ok).toBe(true);
    await settled(typed);

    // One peer deletes the highlighted text while the other types in the paragraph before.
    pair.pause();
    select(right, target!, 0, 'New Paragraph 1'.length);
    select(left, first!, 0);
    expect(right.exec({ type: 'deleteText' }).ok).toBe(true);
    expect(left.exec({ type: 'insertText', text: 'A' }).ok).toBe(true);
    pair.resume();
    const edited = withText('A' + 'Long '.repeat(40) + 'Paragraph 0', '');
    await settled(edited);

    const saved = new Uint8Array(await left.save());
    left.clearAnchorHighlight({ animation: false });
    await settled(edited, false);
    expect(new Uint8Array(await left.save())).toEqual(saved);
    const container = document.createElement('div');
    const cold = createDocxEditor({ container, document: saved });
    try {
      await until(() => !!cold.surface);
      expect(cold.surface!.session.bodyText()).toBe(edited.join('\n'));
    } finally {
      cold.destroy();
    }
  } finally {
    for (const { editor, scroller } of views) {
      editor.destroy();
      scroller.remove();
    }
    harness.cleanup();
  }
}, 30000);
