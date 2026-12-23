// Paragraph highlights repaint on each selection change. Check the listener before use, while a
// highlight is active, and after it clears. The support file owns the counters.
import { expect, spyOn } from 'bun:test';
import {
  countHighlightWork,
  mountedPages,
  mountHighlightEditor,
  pagedDocx,
  paintedBands,
  paraId,
  refreshed,
  settle,
  SOURCE,
  STILL,
} from '../../packages/core/src/editor/__tests__/paragraph-highlight-pages-support.ts';
import { callerSite, checked, recordCaller } from './action-evidence.ts';

export async function verifyHighlightReads(pages: number) {
  const bytes = pagedDocx(pages);
  const { editor, container, destroy } = mountHighlightEditor(bytes);
  const registrations = new Set<string>();
  const subscribe = editor.on.bind(editor);
  const on = spyOn(editor, 'on').mockImplementation(((event: 'selectionChange', run: never) => {
    const site = event === 'selectionChange' && callerSite(new Error().stack, SOURCE);
    if (site) registrations.add(site);
    return subscribe(event, run);
  }) as typeof editor.on);
  const work = countHighlightWork(editor, container);
  try {
    const refresh = await refreshed(editor, bytes, [{ index: 1, text: 'Paragraph 1' }]);
    editor.focus();
    const move = async (offset: number, searches: number, bands: number) => {
      const point = { paragraphId: editor.surface!.session.paragraphIds()[0]!, offset };
      const { now } = await work.measure(() => {
        const range = { anchor: point, head: point };
        expect(editor.exec({ type: 'setSelection', range }).ok).toBe(true);
      });
      const mounted = mountedPages(container);
      const label = `${SOURCE} on a selection move (${pages} pages). Run bun run check:reads.`;
      expect(now.searches, label).toBe(searches);
      expect(now.pages, label).toBeLessThanOrEqual(searches * mounted);
      expect(editor.surface!.state().selection.head.offset).toBe(offset);
      expect(paintedBands(container, 'data-docx-refresh-highlight')).toHaveLength(bands);
    };
    await move(1, 0, 0);
    refresh.highlightChanges(STILL);
    await settle(5);
    await move(2, 1, 1);
    await move(3, 1, 1);
    refresh.clearHighlights({ animation: false });
    await settle(5);
    await move(4, 0, 0);
    expect(editor.highlightAnchor({ paraId: paraId(1) }, STILL)).toBe(true);
    await settle(5);
    await move(5, 1, 0);
    expect(paintedBands(container, 'data-docx-anchor-highlight')).toHaveLength(1);
    // Both owners register the same listener line.
    expect(registrations.size).toBe(1);
    for (const site of registrations) recordCaller(site, 'subscribe:selectionChange');
    checked('highlights-' + pages, ['command:setSelection']);
  } finally {
    work.restore();
    on.mockRestore();
    destroy();
  }
}
