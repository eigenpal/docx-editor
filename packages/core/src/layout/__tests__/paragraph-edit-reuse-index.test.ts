// The index of earlier revisions of long w:p (CT_P, ECMA-376 Part 1
// §17.3.1.22) on one editing surface. Edits insert text into a run (w:r,
// CT_R, §17.3.2.25) through tree ops, so Undo gives back the earlier nodes.
// The index must keep the lines after Undo, while edits alternate between
// paragraphs, and when many other paragraphs take entries. It must stay at
// 257 entries. After each edit the layout must equal a fresh layout.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import { layoutSemanticDocument, type PageGeometry } from '../index.ts';
import { createSessionBreakCache } from '../layout-cache.ts';
import {
  editedParagraphIndexTestState,
  editedParagraphTestRecorder,
} from '../paragraph-edit-reuse.ts';
import type { TextMeasurer } from '../semantic-records.ts';
import { storyBlocks } from '../story-roots.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const GEOMETRY: PageGeometry = {
  width: 420,
  height: 360,
  margin: { top: 30, right: 30, bottom: 30, left: 30 },
};
const measurer: TextMeasurer = {
  measure(text, style) {
    let width = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      width += code === 32 ? 2.5 : 3 + (code % 7) * 0.75;
    }
    return width * (style.fontSizePt / 11) + text.length * style.characterSpacingPt;
  },
  lineMetrics(style) {
    const height = 14 * (style.fontSizePt / 11);
    return { height, baseline: height * 0.8 };
  },
};

const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
// About fifteen lines, so each one takes an entry.
const filler = (i: number, tail = '') =>
  paragraph(`item ${i} ` + 'filler words here '.repeat(60) + tail);
const LONG = 'service level credit notice of the period report '.repeat(60);

function documentOf(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'application/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function type(part: OoxmlPart, paragraphId: string, offset: number): OoxmlPart {
  const edit = applyTreeOp(part, { op: 'insertText', paragraphId, offset, text: 'q' });
  if (!edit.ok) throw new Error(edit.reason);
  return edit.part;
}

/** A surface that lays out each revision and counts the lines it keeps. */
function surface() {
  const cache = createSessionBreakCache<never>();
  const log = editedParagraphTestRecorder();
  return {
    cache,
    /** Lays out `part` on the surface, checks it, and returns the lines kept. */
    layout(part: OoxmlPart, label: string): number {
      const before = log.kept;
      expect(
        layoutSemanticDocument(part, 0, { measurer, geometry: GEOMETRY, cache }).pages,
        label
      ).toEqual(layoutSemanticDocument(part, 0, { measurer, geometry: GEOMETRY }).pages);
      return log.kept - before;
    },
    dispose: () => log.dispose(),
  };
}

describe('the index of edited long paragraphs', () => {
  test('the first key after Undo keeps the earlier lines', () => {
    const view = surface();
    try {
      let part = documentOf(paragraph('opening') + paragraph(LONG) + paragraph('closing'));
      const id = storyBlocks(part)[1]!.id;
      const history = [part];
      view.layout(part, 'open');
      // Three keys on the third line.
      for (let i = 0; i < 3; i++) {
        part = type(part, id, 200 + i);
        history.push(part);
        view.layout(part, `key ${i}`);
      }
      // Undo three times: each pass reads the earlier lines from the cache.
      for (let i = 2; i >= 0; i--) view.layout(history[i]!, `undo to ${i}`);
      // A key near the end compares with the revision after Undo, not with
      // the revision that has the keys on the third line.
      expect(
        view.layout(type(history[0]!, id, LONG.length - 10), 'key after Undo')
      ).toBeGreaterThan(30);
      expect(editedParagraphIndexTestState(view.cache).consistent).toBe(true);
    } finally {
      view.dispose();
    }
  });

  test('each key keeps lines when garbage collection drops the earlier revisions', () => {
    const view = surface();
    try {
      // A paste gives a short paragraph its long text. No history keeps the
      // earlier revisions, and a collection runs before each layout.
      const start = documentOf(paragraph('start ') + paragraph('closing'));
      const id = storyBlocks(start)[0]!.id;
      const pasted = applyTreeOp(start, {
        op: 'insertText',
        paragraphId: id,
        offset: 6,
        text: LONG,
      });
      if (!pasted.ok) throw new Error(pasted.reason);
      let part = pasted.part;
      view.layout(part, 'paste');
      const kept: number[] = [];
      for (let i = 0; i < 5; i++) {
        part = type(part, id, 6 + LONG.length - 10 + i);
        Bun.gc(true);
        kept.push(view.layout(part, `key ${i}`));
      }
      // The first key can find the paste collected. Each key after it compares
      // with the edited slot, which holds the previous revision.
      expect(kept.slice(1).every((count) => count > 30)).toBe(true);
      expect(editedParagraphIndexTestState(view.cache).consistent).toBe(true);
    } finally {
      view.dispose();
    }
  });

  test('edits that alternate between two long paragraphs keep lines on each key', () => {
    const view = surface();
    try {
      let part = documentOf(
        paragraph(LONG) +
          Array.from({ length: 300 }, (_, i) => filler(i)).join('') +
          // Other text, so the first paragraph's lines never serve this one.
          paragraph('other ' + LONG)
      );
      const blocks = storyBlocks(part);
      const ids = [blocks[0]!.id, blocks.at(-1)!.id];
      view.layout(part, 'open');
      const kept: number[] = [];
      for (let i = 0; i < 8; i++) {
        part = type(part, ids[i % 2]!, LONG.length - 30 + i);
        kept.push(view.layout(part, `key ${i}`));
      }
      // The opening pass can evict the first paragraph. Each later key keeps lines.
      expect(kept.slice(1).every((count) => count > 0)).toBe(true);
      expect(editedParagraphIndexTestState(view.cache)).toEqual({
        entries: 257,
        consistent: true,
      });
    } finally {
      view.dispose();
    }
  }, 120_000);

  test('the index keeps the edited paragraph and the 256 newest others', () => {
    const view = surface();
    // Paragraph ids are positions, so a document read again keeps them.
    const page = (tail: string, fillers: number) =>
      documentOf(
        paragraph(LONG + tail) + Array.from({ length: fillers }, (_, i) => filler(i)).join('')
      );
    // A key at `offset` in the paragraph at `at`, as a tree op: the editor
    // keeps the nodes of every other paragraph, so only that one breaks again.
    const typeIn = (part: OoxmlPart, at: number, offset: number) =>
      type(part, storyBlocks(part)[at]!.id, offset);
    const fillerEnd = (i: number) => filler(i).length - paragraph('').length;
    try {
      view.layout(page('', 0), 'open');
      expect(view.layout(page('q', 0), 'first key')).toBeGreaterThan(0);
      // The document is read again with 400 new long paragraphs and a key in
      // the edited one. They take entries in one pass.
      let part = page('qq', 400);
      expect(view.layout(part, 'churn')).toBeGreaterThan(0);
      expect(editedParagraphIndexTestState(view.cache)).toEqual({ entries: 257, consistent: true });
      // The limit: the oldest new paragraphs have no entry, so an edit there keeps no lines.
      part = typeIn(part, 1, fillerEnd(0));
      expect(view.layout(part, 'key in an evicted paragraph')).toBe(0);
      part = typeIn(part, 400, fillerEnd(399));
      expect(view.layout(part, 'key in a kept paragraph')).toBeGreaterThan(0);
      // Only the first edited paragraph changes, so the kept lines are its own.
      // Its edited slot kept it through the 400 entries of the churn pass.
      part = typeIn(part, 0, LONG.length + 2);
      expect(view.layout(part, 'key in the first edited paragraph')).toBeGreaterThan(30);
      expect(editedParagraphIndexTestState(view.cache)).toEqual({ entries: 257, consistent: true });
    } finally {
      view.dispose();
    }
  }, 120_000);
});
