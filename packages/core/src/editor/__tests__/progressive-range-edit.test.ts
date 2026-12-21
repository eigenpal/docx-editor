// A range that automation selects while a large document opens in slices can end in a w:p
// (CT_P, ECMA-376 Part 1 §17.3.1.22) past the laid-out prefix. The edit must replace the whole
// range: typed text, Backspace, and a w:drawing (CT_Drawing, §17.3.3.9) that replaces it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { paragraphTextOf } from '../../store/store/paragraph-model-text.ts';
import { documentOrder } from '../../layout/document-order.ts';
import { PNG_1X1 as PNG } from './drawing-image-paste-fixture.ts';
import {
  closeOpeningRanges,
  mountOpeningRange as mount,
} from './progressive-range-edit-fixture.ts';
import { completeProgressiveOpen, progressiveOpenPending } from '../surface-progressive-open.ts';
import { docx } from './paginated-surface-fixtures.ts';

afterEach(closeOpeningRanges);

// The picture's object replacement character in the body text.
const OBJECT = '\uFFFC';

// Formatted runs and proofing marks (w:proofErr, CT_ProofErr, §17.13.8.1) in each paragraph.
const line = (i: number) =>
  i % 2
    ? `<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Line ${i}</w:t></w:r></w:p>`
    : `<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Li</w:t></w:r><w:proofErr w:type="spellStart"/>` +
      `<w:r><w:t xml:space="preserve">ne ${i}</w:t></w:r><w:proofErr w:type="spellEnd"/></w:p>`;
const BYTES = docx(
  Array.from({ length: 128 }, (_, i) => line(i)).join('') +
    '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">end tail</w:t></w:r></w:p><w:sectPr/>'
);

/** Open, then select from inside the first paragraph to inside the last, which is not laid out. */
function openWithRange(reversed: boolean) {
  const surface = mount(BYTES);
  expect(progressiveOpenPending(surface)).toBe(true);
  const ids = surface.session.paragraphIds();
  const last = ids.at(-1)!;
  expect(documentOrder(surface.layout())).not.toContain(last);
  const from = { paragraphId: ids[0]!, offset: 1 };
  const to = { paragraphId: last, offset: 3 };
  surface.setSelection(reversed ? { anchor: to, head: from } : { anchor: from, head: to });
  return { surface, before: serializeOoxmlPart(surface.session.part()), ids };
}

for (const reversed of [false, true]) {
  const label = reversed ? ' (reversed)' : '';

  test('a picture replaces a range that ends past the opening prefix' + label, async () => {
    const { surface, before, ids } = openWithRange(reversed);
    const result = await surface.insertImage({
      paragraphId: ids[0]!,
      offset: 1,
      bytes: PNG,
      mime: 'image/png',
      widthPoints: 10,
      heightPoints: 10,
      expectedPackageRevision: surface.session.packageRevision(),
      replaceSelection: true,
    });
    expect(result.ok).toBe(true);
    expect(surface.session.paragraphIds()).toEqual([ids[0]]);
    expect(surface.session.bodyText()).toBe(`L${OBJECT} tail`);
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml).toContain('<w:drawing ');
    expect(xml).not.toContain('Line 1');

    // Save and reopen: one paragraph with the text on both sides of the picture.
    const reopened = mount(surface.session.save());
    completeProgressiveOpen(reopened);
    expect(reopened.session.paragraphIds()).toHaveLength(1);
    expect(reopened.session.bodyText()).toBe(`L${OBJECT} tail`);
    expect(serializeOoxmlPart(reopened.session.part())).toContain('<w:drawing ');

    surface.undo();
    expect(serializeOoxmlPart(surface.session.part())).toBe(before);
    surface.redo();
    expect(surface.session.paragraphIds()).toEqual([ids[0]]);
  });

  test('typing replaces a range that ends past the opening prefix' + label, () => {
    const { surface, before, ids } = openWithRange(reversed);
    surface.type('X');
    expect(surface.session.paragraphIds()).toEqual([ids[0]]);
    expect(surface.session.bodyText()).toBe('LX tail');
    surface.undo();
    expect(serializeOoxmlPart(surface.session.part())).toBe(before);
  });

  test('Backspace removes a range that ends past the opening prefix' + label, () => {
    const { surface, before, ids } = openWithRange(reversed);
    surface.deleteBackward();
    // Removal keeps the first and last paragraphs apart; their marks stay.
    expect(surface.session.paragraphIds()).toEqual([ids[0]!, ids.at(-1)!]);
    expect(surface.session.bodyText()).toBe('L\n tail');
    surface.undo();
    expect(serializeOoxmlPart(surface.session.part())).toBe(before);
  });
}

// With no selection to replace, typing does not need the end of the layout.
// w:caps (CT_OnOff, ECMA-376 Part 1 §17.3.2.5) changes the displayed text.
for (const suggest of [true, false]) {
  const name = suggest ? 'Suggesting mode' : 'a capitalized run';
  test('typing at an unplaced caret keeps the opening pending in ' + name, () => {
    const properties = suggest ? '' : '<w:rPr><w:caps/></w:rPr>';
    const surface = mount(
      docx(
        Array.from({ length: 128 }, (_, i) => line(i)).join('') +
          `<w:p><w:r>${properties}<w:t>end tail</w:t></w:r></w:p><w:sectPr/>`
      ),
      suggest
    );
    const paragraphId = surface.session.paragraphIds().at(-1)!;
    expect(documentOrder(surface.layout())).not.toContain(paragraphId);
    const caret = { paragraphId, offset: 1 };
    surface.setSelection({ anchor: caret, head: caret });
    expect(progressiveOpenPending(surface)).toBe(true);
    surface.type('X');
    surface.flushPendingInput();
    expect(paragraphTextOf(surface.session.part(), paragraphId)).toBe('eXnd tail');
    expect(progressiveOpenPending(surface)).toBe(true);
  });
}
