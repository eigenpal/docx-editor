import { lay, load, row, table, para } from './table-row-keep-fixtures.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { observeExclusionLayoutPassesForTest } from '../semantic-layout.ts';
import { expect, test } from 'bun:test';
const floating = (s: string) =>
  table([row(s)], '<w:tblpPr w:horzAnchor="margin" w:vertAnchor="text" w:tblpX="0" w:tblpY="0"/>')
    .replaceAll('3000', '1200')
    .replace('6000', '2400');
// Stop before the second w:tblpPr (CT_TblPPr, §17.4.57). A cut
// wholly inside a saved page or on a pending table needs another pass.
// Changed reserves above the cut can reuse earlier, settled wrap zones.
for (const [limit, expected] of [
  [6, 2],
  [14, 1],
  [26, 2],
] as const)
  test(`footnote probe through block ${limit} uses ${expected} wrap passes`, () => {
    const part = load(
      floating('A') +
        para('lead') +
        para('regular', 5).repeat(23) +
        floating('B') +
        para('after') +
        para('last', 2)
    );

    const session = createLayoutSession(),
      cache = createParagraphLayoutCache();
    const opts = {
      session,
      cache,
      pageBottomReserves: new Map([
        [1, 28],
        [3, 42],
      ]),
    };
    const partial = { pageBottomReserves: new Map([[1, 28]]), noteRoundBlockLimit: limit };
    const before = lay(part, 15, opts);
    let passes = 0;
    const stop = observeExclusionLayoutPassesForTest(() => passes++);
    let layout;
    try {
      layout = lay(part, 15, { ...opts, ...partial });
    } finally {
      stop();
    }
    expect(passes).toBe(expected);
    const fresh = lay(part, 15, partial);
    const next = lay(part, 15, opts);
    expect(layout.pages.length).toBeLessThan(before.pages.length);
    expect(layout.pages).toEqual(fresh.pages);
    expect(next.pages).toEqual(before.pages);
  });
