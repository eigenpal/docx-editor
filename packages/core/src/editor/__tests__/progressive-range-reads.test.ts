// A selection can end past the laid-out part of w:body (CT_Body, ECMA-376 Part 1 §17.2.2).
// The store supplies the missing w:p (CT_P, §17.3.1.22) text for one command.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { documentOrder, indexPositions } from '../../layout/document-order.ts';
import { createBodySelection } from '../surface-body-selection.ts';
import { pendingRangeTexts } from '../surface-pending-range.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { closeOpeningRanges, mountOpeningRange } from './progressive-range-edit-fixture.ts';

afterEach(closeOpeningRanges);

for (const count of [128, 1024]) {
  test(`one opening range reads only the prefix and selected paragraphs of ${count}`, () => {
    const body = Array.from(
      { length: count },
      (_, i) => `<w:p><w:r><w:t>Line ${i}</w:t></w:r></w:p>`
    ).join('');
    const surface = mountOpeningRange(docx(body + '<w:sectPr/>'));
    const { session } = surface;
    const ids = session.paragraphIds();
    const prefix = documentOrder(surface.layout());
    const from = count - 5;
    expect(prefix.length).toBeLessThan(from);
    const anchor = { paragraphId: ids[from]!, offset: 1 };
    const head = { paragraphId: ids[from + 2]!, offset: 3 };
    const expected = [from, from + 1, from + 2].map((i): [string, string] => [
      ids[i]!,
      'Line ' + i,
    ]);
    const visits: number[] = [];
    const order = new Proxy(ids, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) visits.push(Number(key));
        return Reflect.get(target, key, receiver);
      },
    });
    indexPositions(order);
    visits.length = 0;
    const result = pendingRangeTexts({
      part: session.part(),
      styles: undefined,
      storeOrder: order,
      layoutOrder: prefix,
      anchorId: head.paragraphId,
      headId: anchor.paragraphId,
    });
    expect([...result!]).toEqual(expected);
    expect(visits).toEqual([...prefix.keys(), from, from + 1, from + 2]);

    const selection = createBodySelection({
      session,
      shared: false,
      owner: document.body,
      directBody: () => true,
      bodyStory: () => true,
      layout: () => surface.layout(),
      selection: () => ({ anchor, head }),
      order: () => prefix,
      select: () => {},
      flush: () => {},
      limit: () => prefix.length,
      complete: () => {
        throw new Error('unexpected complete layout');
      },
      snapshot: () => null,
      resume: () => {},
      visible: () => undefined,
    });
    expect(selection.storeRangeTexts()).toBeNull();
    const first = selection.storeOrderedEdit(() => {
      const texts = selection.storeRangeTexts();
      expect([...texts!]).toEqual(expected);
      expect(selection.order()).toEqual(ids);
      selection.settleSelectionLayout();
      expect(selection.storeOrderedEdit(() => selection.storeRangeTexts())).toBe(texts);
      expect(selection.storeRangeTexts()).toBe(texts);
      return texts;
    });
    expect(selection.storeRangeTexts()).toBeNull();
    expect(selection.storeOrderedEdit(() => selection.storeRangeTexts())).not.toBe(first);
  });
}
