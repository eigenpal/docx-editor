// The review rail hears when pages laid out in background tasks move its cards.
//
// A card's place comes from the published layout. A large open publishes its pages over
// several tasks, and an edit publishes the pages on screen first and the later pages in a
// background pass. Those later publishes move no revision, no caret, and sometimes no page
// count. Unless the review revision follows the published layout, and a rail that read
// placements from older pages hears the publish that replaces them, a card on a late page
// stays where the first pages put it.
//
// The card anchors on an insertion, `ins` (CT_RunTrackChange; ECMA-376 Part 1, 17.13.5.18).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { publishedReviewLayout } from '../revision-author-visibility.ts';
import type { EditorModule } from '../../contracts/modules.ts';
import {
  collectReviewItems as engineCollectReviewItems,
  findNode,
  revisionItemsOf,
} from '@docx-editor.dev/core/store';
import { setDeferredLayoutForTest } from '../surface-deferred-layout.ts';
import { measureWith } from './note-display-mark-relayout.fixture.ts';
import { progressiveOpenPending } from '../surface-progressive-open.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

/** The last page holds about half a page, so one more line keeps the page count. */
const PARAGRAPHS = 890;
/** The paragraph that holds the insertion, many pages after the first screen. */
const CHANGED = 880;

function body(): string {
  const paragraphs: string[] = [];
  for (let index = 0; index < PARAGRAPHS; index += 1) {
    const change =
      index === CHANGED
        ? '<w:ins w:id="9" w:author="Reviewer" w:date="2026-01-02T03:04:05Z">' +
          '<w:r><w:t> late change</w:t></w:r></w:ins>'
        : '';
    paragraphs.push(`<w:p><w:r><w:t>Paragraph ${index} with some words</w:t></w:r>${change}</w:p>`);
  }
  return paragraphs.join('') + '<w:sectPr/>';
}

/** With `filler`, an unused part large enough that the open lays its pages out over tasks. */
function docx(filler: boolean, content = body()): Uint8Array {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${content}</w:body></w:document>`
    ),
  };
  if (filler) {
    const lines: string[] = [];
    for (let line = 1, total = 0; total < 700 * 1024; line += 1) {
      const text = `<l>filler line ${line} carrying a little ordinary sentence text.</l>`;
      lines.push(text);
      total += text.length;
    }
    files['customXml/item1.xml'] = strToU8(`<filler>${lines.join('')}</filler>`);
  }
  return zipSync(files);
}

function reviewModule(): EditorModule {
  return {
    id: 'review',
    review: {
      displayModes: ['all-markup', 'proposed', 'original'],
      collectReviewItems: engineCollectReviewItems,
      revisionItemsOfParagraph: (part, paragraphId) => {
        const paragraph = findNode(part, paragraphId);
        if (!paragraph || paragraph.kind !== 'paragraph') return [];
        return revisionItemsOf({ ...part, root: paragraph });
      },
    },
  };
}

interface Placement {
  readonly anchorY: number | null;
  readonly pageIndex: number | null;
}

/** The insertion card's place, or nulls while the document is not mounted yet. */
function placementOf(editor: DocxEditorInstance): Placement {
  const card = editor.getReviewItems().find((item) => item.kind === 'revision');
  return { anchorY: card?.anchorY ?? null, pageIndex: card?.pageIndex ?? null };
}

/**
 * A rail as the review hooks build it: it hears `change` and `selectionChange`, reads the
 * review revision in a later task, and reads placements again only when that revision moved.
 */
function rail(editor: DocxEditorInstance) {
  let revision = editor.getReviewRevision();
  let shown = placementOf(editor);
  let scheduled = false;
  const read = () => {
    const next = editor.getReviewRevision();
    if (next === revision) return;
    revision = next;
    shown = placementOf(editor);
  };
  const hear = () => {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      read();
    }, 0);
  };
  const offs = [editor.on('change', hear), editor.on('selectionChange', hear)];
  return {
    shown: () => shown,
    /** A read the host makes now, such as a render that another event started. */
    read,
    dispose: () => offs.forEach((off) => off()),
  };
}

async function until(check: () => boolean, timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not reached in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Lets the notices and the rail's own later-task read run. */
const drain = () => new Promise((resolve) => setTimeout(resolve, 30));

const disposers: (() => void)[] = [];
afterEach(() => {
  while (disposers.length > 0) disposers.pop()!();
});

function mount(
  filler: boolean,
  content?: string
): { editor: DocxEditorInstance; container: HTMLElement } {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    document: docx(filler, content),
    fonts: [],
    modules: [reviewModule()],
  });
  editor.attach(container);
  disposers.push(() => {
    editor.destroy();
    container.remove();
  });
  return { editor, container };
}

describe('review placements after pages laid out in background tasks', () => {
  test('a font change moves a card without an edit or a page count change', async () => {
    // rFonts (CT_Fonts, ECMA-376 Part 1, 17.3.2.26). A wider face wraps the first paragraph.
    const { editor } = mount(
      false,
      '<w:p><w:r><w:rPr><w:rFonts w:ascii="Example"/></w:rPr><w:t>' +
        'word '.repeat(24) +
        '</w:t></w:r></w:p><w:p><w:ins w:id="9" w:author="Reviewer"><w:r><w:t>change</w:t></w:r></w:ins></w:p><w:sectPr/>'
    );
    measureWith(editor, 3);
    await drain();
    const view = rail(editor);
    disposers.push(view.dispose);
    const before = view.shown();
    measureWith(editor, 6);
    await drain();
    const after = placementOf(editor);
    expect(after.pageIndex).toBe(before.pageIndex);
    expect(after.anchorY!).toBeGreaterThan(before.anchorY!);
    expect(view.shown()).toEqual(after);
  });

  test('a card on a late page moves beside its words when a large open finishes', async () => {
    const { editor } = mount(true);
    // The rail starts when the document mounts, while only the first pages are laid out.
    let view: ReturnType<typeof rail> | null = null;
    let openingAtMount = false;
    const off = editor.on('change', () => {
      if (view || !editor.surface) return;
      openingAtMount = progressiveOpenPending(editor.surface);
      view = rail(editor);
      disposers.push(view.dispose);
    });
    disposers.push(off);
    await until(() => view !== null);
    expect(openingAtMount).toBe(true);
    // The card has no page yet.
    expect(view!.shown().pageIndex).toBeNull();
    await until(() => editor.surface !== null && !progressiveOpenPending(editor.surface));
    await drain();
    const settled = placementOf(editor);
    expect(settled.pageIndex).toBeGreaterThan(5);
    expect(view!.shown()).toEqual(settled);
  });

  test('a card on a late page follows the layout of a commit made outside the pages', async () => {
    // A peer's edit, or another editor on the same store: no caret moves, and the host reads
    // only the review state, not the editor snapshot.
    const restore = setDeferredLayoutForTest(1, 0);
    disposers.push(restore);
    const { editor, container } = mount(false);
    const surface = editor.surface!;
    surface.layout();
    const pagesBefore = surface.publishedLayout().pages.length;
    const before = placementOf(editor);
    const view = rail(editor);
    disposers.push(view.dispose);
    const first = surface.publishedLayout().pages[0]!.fragments[0]!;
    if (first.kind === 'table') throw new Error('expected a paragraph first');
    surface.session.applyTreeOps([
      { op: 'splitParagraph', paragraphId: first.paragraphId, offset: 0 },
    ]);
    // The session schedules an outside edit first. The background flag is still absent
    // until the scheduled pass starts, so wait for both stages.
    await until(
      () =>
        surface.publishedLayout().revision === surface.session.packageRevision() &&
        !container.hasAttribute('data-docx-layout-pending')
    );
    await drain();
    const settled = placementOf(editor);
    expect(surface.publishedLayout().pages.length).toBe(pagesBefore);
    expect(settled.anchorY).not.toBe(before.anchorY);
    expect(view.shown()).toEqual(settled);
  });

  test('a card on a late page follows a background pass that keeps the page count', async () => {
    const restore = setDeferredLayoutForTest(1, 0);
    disposers.push(restore);
    const { editor, container } = mount(false);
    const surface = editor.surface!;
    surface.layout();
    const pagesBefore = surface.publishedLayout().pages.length;
    const before = placementOf(editor);
    const view = rail(editor);
    disposers.push(view.dispose);
    // A new paragraph at the top moves every later line down by one line.
    const first = surface.publishedLayout().pages[0]!.fragments[0]!;
    if (first.kind === 'table') throw new Error('expected a paragraph first');
    const start = { paragraphId: first.paragraphId, offset: 0 };
    surface.setSelection({ anchor: start, head: start });
    surface.splitParagraph();
    // The pages after the screen still show the layout before the edit, and the rail reads them.
    expect(container.hasAttribute('data-docx-layout-pending')).toBe(true);
    view.read();
    expect(view.shown()).toEqual(before);
    await until(() => !container.hasAttribute('data-docx-layout-pending'));
    await drain();
    const settled = placementOf(editor);
    expect(surface.publishedLayout().pages.length).toBe(pagesBefore);
    expect(settled.anchorY).not.toBe(before.anchorY);
    expect(view.shown()).toEqual(settled);
  });

  test('a placement read while pages still lay out is heard again when they publish', async () => {
    // On a bare surface nothing else reads, so only the review read can ask for the notice.
    const restore = setDeferredLayoutForTest(1, 0);
    disposers.push(restore);
    const container = document.createElement('div');
    document.body.append(container);
    const opened = mountPaginatedSurface(container, docx(false));
    if (!opened.ok) throw new Error(opened.reason);
    const surface = opened.surface;
    disposers.push(() => {
      surface.destroy();
      container.remove();
    });
    surface.layout();
    const first = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId: first, offset: 0 },
      head: { paragraphId: first, offset: 0 },
    });
    surface.splitParagraph();
    expect(container.hasAttribute('data-docx-layout-pending')).toBe(true);
    // The read answers from the published pages and runs no pending work.
    expect(publishedReviewLayout(surface)).toBe(surface.publishedLayout());
    expect(container.hasAttribute('data-docx-layout-pending')).toBe(true);
    expect(surface.takeSettledPublishedRead()).toBe(false);
    await until(() => !container.hasAttribute('data-docx-layout-pending'));
    expect(surface.takeSettledPublishedRead()).toBe(true);
    expect(publishedReviewLayout(null)).toBeNull();
  });
});
