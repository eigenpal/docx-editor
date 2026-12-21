import { expect, test } from 'bun:test';
import {
  caretAt,
  type CaretGeometry,
  type SemanticSelection,
} from '../../layout/semantic-interaction.ts';
import { linesOf } from '../../layout/semantic-records.ts';
import { applySelectionToDom } from '../dom-selection.ts';
import { paintedCaretLine } from '../painted-caret-line.ts';
import { mount, paragraph } from './paginated-surface-fixtures.ts';

// Compare the actual DOM node and character offset. Both sides of a
// soft wrap can map to the same offset in w:p (CT_P, ECMA-376 Part 1 §17.3.1.22).
function compare(
  root: HTMLElement,
  selection: SemanticSelection,
  geometry: CaretGeometry,
  preferredPageIndex: number,
  preferredLineId?: string
) {
  const native = document.getSelection()!;
  const options = { preferredPageIndex, ...(preferredLineId ? { preferredLineId } : {}) };
  function write(paintedCaret?: CaretGeometry) {
    native.removeAllRanges();
    const wrote = applySelectionToDom(root, selection, native, {
      ...options,
      ...(paintedCaret ? { paintedCaret } : {}),
    });
    return {
      wrote,
      anchor: native.anchorNode,
      focus: native.focusNode,
      start: native.anchorOffset,
      end: native.focusOffset,
    };
  }
  const full = write();
  const actual = write(geometry);
  const label = 'offset ' + selection.head.offset + ', preferred page ' + preferredPageIndex;
  expect(actual.anchor === full.anchor && actual.focus === full.focus, label).toBe(true);
  expect([actual.wrote, actual.start, actual.end], label).toEqual([
    full.wrote,
    full.start,
    full.end,
  ]);
}

const text = (value: string) => '<w:r><w:t>' + value + '</w:t></w:r>';
const words = 'long text '.repeat(16);
const ends = text('tail');
// ECMA-376 Part 1 defines w:r (CT_R, §17.3.2.25), w:t (CT_Text, §17.3.3.31),
// w:br (CT_Br, §17.3.3.1), w:vanish (CT_OnOff, §17.3.2.41), and
// w:fldSimple (CT_SimpleField, §17.16.19).
const cases = {
  wrapped: paragraph(words),
  mixed: '<w:p>' + text('אחד abc 🐾 ') + text('text אבג '.repeat(15)) + ends + '</w:p>',
  breaks:
    '<w:p><w:r><w:t>start</w:t><w:br/><w:t>middle</w:t><w:br w:type="page"/></w:r>' +
    ends +
    '</w:p>',
  hidden:
    '<w:p>' +
    text('first') +
    '<w:r><w:rPr><w:vanish/></w:rPr><w:t>hidden</w:t></w:r>' +
    ends +
    '</w:p>',
  field:
    '<w:p>' +
    text('left') +
    '<w:fldSimple w:instr="AUTHOR">' +
    text(words) +
    '</w:fldSimple>' +
    ends +
    '</w:p>',
  // Nested decorations exercise w:u (CT_Underline, §17.3.2.40) and w:strike (CT_OnOff, §17.3.2.37).
  decorated:
    '<w:p><w:r><w:rPr><w:strike/><w:u w:val="single"/></w:rPr><w:t>nested</w:t></w:r>' +
    ends +
    '</w:p>',
  empty: '<w:p/>',
};

for (const [label, body] of Object.entries(cases)) {
  test('native endpoints match a complete search for ' + label, () => {
    const { surface, container } = mount(body);
    document.body.append(container);
    try {
      const root = container.querySelector<HTMLElement>('.docx-pages')!;
      const layout = surface.layout();
      const paragraphId = surface.session.paragraphIds()[0]!;
      const end = Math.max(...linesOf(layout).map((line) => line.range.end));
      let tested = 0;
      for (let offset = 0; offset <= end; offset++) {
        const head = { paragraphId, offset };
        const geometry = caretAt(layout, head);
        if (!geometry) continue;
        tested++;
        const selection = { anchor: head, head };
        compare(root, selection, geometry, 0);
        if (geometry.pageIndex !== 0) compare(root, selection, geometry, geometry.pageIndex);
      }
      expect(tested).toBeGreaterThan(0);
    } finally {
      document.getSelection()?.removeAllRanges();
      surface.destroy();
      container.remove();
    }
  });
}

test('line choices, ranges, and stale placements keep the complete lookup', () => {
  const { surface, container } = mount(paragraph(words));
  document.body.append(container);
  try {
    const root = container.querySelector<HTMLElement>('.docx-pages')!;
    const layout = surface.layout();
    const lines = linesOf(layout);
    const { paragraphId, end } = lines[0]!.range;
    const at = (offset: number) => ({ paragraphId, offset });
    for (const offset of [0, 1, lines.at(-1)!.range.end]) {
      const line = paintedCaretLine(root, at(offset), caretAt(layout, at(offset))!);
      expect(line?.classList.contains('docx-line')).toBe(true);
    }
    const head = at(end);
    const wrap = caretAt(layout, head)!;
    expect(lines[1]!.range.start).toBe(end);
    expect(paintedCaretLine(root, head, wrap)).toBeUndefined();
    compare(root, { anchor: head, head }, wrap, 0, lines[0]!.id);
    compare(root, { anchor: at(1), head: at(end + 1) }, caretAt(layout, at(end + 1))!, 0);
    const caret = caretAt(layout, at(1))!;
    expect(paintedCaretLine(root, at(2), caret)).toBeUndefined();
    expect(paintedCaretLine(root, at(1), { ...caret, pageIndex: 5 })).toBeUndefined();
    const original = paintedCaretLine(root, at(1), caret)!;
    original.removeAttribute('data-line-id');
    expect(paintedCaretLine(root, at(1), caret)).toBeUndefined();
    compare(root, { anchor: at(1), head: at(1) }, caret, 0);
  } finally {
    document.getSelection()?.removeAllRanges();
    surface.destroy();
    container.remove();
  }
});
