import { lay, table, row, styleCascade, SECT } from './table-row-keep-fixtures.ts';
import { load, squareAnchorAtLeft, layoutContext } from './anchored-drawing-test-fixtures.ts';
import { readTableStructure } from '../semantic-table.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { applyTreeOp } from '../../store/index.ts';
import { tablePageRestartTestRecorder } from '../table-page-restart.ts';
import { expect, test } from 'bun:test';
import type { OoxmlElement } from '../../store/index.ts';

for (const at of [0, 36, 51, 'after'] as const)
  for (const wraps of [true, false]) {
    test(`a table restart before drawing ${at} preserves the anchor (wrap ${wraps})`, () => {
      const anch = squareAnchorAtLeft({ text: 'A' });
      const xml = wraps ? anch : anch.replace(/<wp:wrapSquare [^>]*\/>/, '<wp:wrapNone/>');
      const anchor = xml.split('<w:body>')[1]!.split('</w:body>')[0]!;
      const rows = Array.from({ length: 65 }, (_, i) =>
        row('r' + i, i === at ? { first: anchor } : {})
      );
      const part = load(
        xml.replace(anchor, table(rows) + (at === 'after' ? anchor : '') + '<w:p/>' + SECT)
      );
      const target = part.root.children
        .find((n) => n.kind === 'body')!
        .children.find((n) => n.kind === 'table')! as OoxmlElement;
      const structure = readTableStructure(target, 310, 0, styleCascade)!;
      const paragraphId = structure.rows[42]!.cells[1]!.blocks[0]!.id;
      const opt = {
        session: createLayoutSession(),
        cache: createParagraphLayoutCache(),
        inlineDrawingLayout: layoutContext(part),
        drawingLayoutEpoch: 'constant',
        projectionEpoch: 'constant',
      };
      const initial = lay(part, 15, opt);

      const edit = applyTreeOp(part, {
        op: 'insertText',
        paragraphId,
        offset: 1,
        text: 'grows '.repeat(34),
      });
      if (!edit.ok) throw Error(edit.reason);
      const rec = tablePageRestartTestRecorder();
      let warm;
      try {
        warm = lay(edit.part, 15, opt);
      } finally {
        rec.dispose();
      }
      const expected = lay(edit.part, 15, {
        inlineDrawingLayout: layoutContext(edit.part),
        drawingLayoutEpoch: 'constant',
        projectionEpoch: 'constant',
      });
      expect(warm.pages).toEqual(expected.pages);
      expect(warm.pages.length).toBeGreaterThan(initial.pages.length);
      const firstDrawingPage = initial.pages.findIndex((page) => page.anchoredDrawings?.length);
      expect(firstDrawingPage).toBeGreaterThanOrEqual(0);
      expect(rec.keptPages).toBeLessThanOrEqual(firstDrawingPage);
      expect(rec.restarts).toBe(wraps || at === 0 ? 0 : 1);
      expect(rec.fallbacks).toBe(0);
    });
  }
