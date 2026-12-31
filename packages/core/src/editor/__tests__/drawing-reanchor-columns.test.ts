// A floating picture that moves on a page with several text columns (w:cols, CT_Columns,
// ECMA-376 Part 1, 17.6.4) takes its new anchor from the column where it lands.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { findNode } from '../../store/package/ooxml-edit.ts';
import type { OoxmlNode } from '../../store/package/ooxml-tree.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import {
  COLUMN_BREAK,
  TWO_COLUMNS,
  block,
  columnDocument,
  floatingPicture,
  section,
} from './column-picture-fixture.ts';

const EMU = 12_700;
const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function open(bytes: Uint8Array): DocxEditorInstance {
  const editor = createDocxEditor({ container: document.createElement('div'), document: bytes });
  editors.push(editor);
  return editor;
}

function picture(editor: DocxEditorInstance) {
  const records = editor.surface!.layout().pages.flatMap((page) => page.anchoredDrawings ?? []);
  expect(records).toHaveLength(1);
  return records[0]!;
}

/** The text of the paragraph that holds the picture. */
function anchorText(editor: DocxEditorInstance): string {
  const textOf = (node: OoxmlNode): string =>
    node.kind === 'textValue'
      ? node.value
      : node.children
          .filter((child) => child.kind === 'textValue' || child.localName !== 'drawing')
          .map(textOf)
          .join('');
  return textOf(findNode(editor.surface!.session.part(), picture(editor).anchorParagraphId)!);
}

function mount(body: string, settings = ''): DocxEditorInstance {
  const editor = open(columnDocument(body, settings));
  const { drawingNodeId, anchorParagraphId } = picture(editor);
  expect(editor.surface!.selectDrawing(drawingNodeId, anchorParagraphId)).toBe(true);
  return editor;
}

/** Moves the picture by `dx` and `dy` points, as a drag or an arrow key does. */
function moveBy(editor: DocxEditorInstance, dx: number, dy: number): void {
  const before = picture(editor);
  const result = editor.exec({
    type: 'setImagePosition',
    horizontalEmu: Math.round((before.x + dx - before.horizontalFrameOrigin) * EMU),
    verticalEmu: Math.round((before.y + dy - before.verticalFrameOrigin) * EMU),
  });
  expect(result.ok).toBe(true);
}

/** Moves the picture and checks that it is shown at the new place, with `anchor` as its anchor. */
function expectMove(editor: DocxEditorInstance, dx: number, dy: number, anchor: string): void {
  const { x, y } = picture(editor);
  moveBy(editor, dx, dy);
  expect(picture(editor).x).toBeCloseTo(x + dx, 3);
  expect(picture(editor).y).toBeCloseTo(y + dy, 3);
  expect(anchorText(editor)).toStartWith(anchor);
}

/** `left` paragraphs, a column break, then `right` paragraphs. `at` holds the picture. */
function columns(
  left: number,
  right: number,
  at: string,
  run: string,
  sectPr = section(TWO_COLUMNS)
): string {
  const side = (name: string, count: number, lead: string) =>
    Array.from({ length: count }, (_, i) =>
      block(`${name}${i + 1}`, {
        run: (i === 0 ? lead : '') + (at === `${name}${i + 1}` ? run : ''),
      })
    ).join('');
  return side('L', left, '') + side('R', right, COLUMN_BREAK) + sectPr;
}

describe('moving a floating picture between text columns', () => {
  test('an arrow-key step in the second column keeps the picture in that column', () => {
    const editor = mount(columns(8, 8, 'R4', floatingPicture({ x: 20, y: 5 })));
    expect(anchorText(editor)).toStartWith('R4');
    expectMove(editor, 1, 0, 'R4');
    expectMove(editor, 0, -10, 'R3');
    expectMove(editor, 0, 45, 'R6');
  });

  test('a drag to the other column takes a paragraph of that column', () => {
    const editor = mount(columns(8, 8, 'R4', floatingPicture({ x: 20, y: 5 })));
    expectMove(editor, -170, 20, 'L5');
    expectMove(editor, 170, -40, 'R3');
  });

  test('the column changes when the middle of the picture crosses the gap', () => {
    // The picture is 30 points wide. The gap between the columns is from 150 to 170.
    const editor = mount(columns(8, 8, 'L4', floatingPicture({ x: 100, y: 5 })));
    expectMove(editor, 40, 0, 'L4');
    expectMove(editor, 10, 0, 'R4');
  });

  test('a move below a shorter second column uses its last paragraph', () => {
    const editor = mount(columns(8, 3, 'R2', floatingPicture({ x: 20, y: 5 })));
    expectMove(editor, 0, 80, 'R3');
  });

  test('right-to-left columns and columns with different widths keep the place', () => {
    const rtl = mount(
      columns(8, 8, 'R4', floatingPicture({ x: 20, y: 5 }), section(`${TWO_COLUMNS}<w:bidi/>`))
    );
    expect(picture(rtl).x).toBeLessThan(150);
    expectMove(rtl, 1, 0, 'R4');
    expectMove(rtl, 170, 0, 'L4');
    const unequal = mount(
      columns(
        8,
        8,
        'R4',
        floatingPicture({ x: 20, y: 5 }),
        section(
          '<w:cols w:num="2" w:equalWidth="0"><w:col w:w="1600" w:space="400"/><w:col w:w="4400"/></w:cols>'
        )
      )
    );
    expect(picture(unequal).x).toBeCloseTo(120, 3);
    expectMove(unequal, 0, 20, 'R5');
    expectMove(unequal, -100, 0, 'L5');
  });

  for (const relativeToH of ['page', 'margin', 'leftMargin']) {
    test(`a picture placed from the ${relativeToH} keeps its place in the other column`, () => {
      const editor = mount(columns(8, 8, 'R4', floatingPicture({ x: 220, y: 5, relativeToH })));
      expectMove(editor, 1, 20, 'R5');
      expectMove(editor, -180, 0, 'L5');
    });
  }

  test('continuous sections with other columns and margins on one page keep the place', () => {
    const body = (at: string) => {
      const run = floatingPicture({ x: 20, y: 5 });
      const mark = (name: string) => (at === name ? run : '');
      return (
        block('A1', { run: mark('A1') }) +
        block('A2', { run: mark('A2'), sectPr: section('', { left: 60, right: 40 }) }) +
        [1, 2, 3, 4].map((n) => block(`L${n}`, { run: mark(`L${n}`) })).join('') +
        [1, 2, 3, 4]
          .map((n) => block(`R${n}`, { run: (n === 1 ? COLUMN_BREAK : '') + mark(`R${n}`) }))
          .join('') +
        section(`<w:type/>${TWO_COLUMNS}`)
      );
    };
    const down = mount(body('A1'));
    expectMove(down, 0, 60, 'L2');
    expectMove(down, 170, 0, 'R2');
    const up = mount(body('R3'));
    expectMove(up, 0, -60, 'A2');
  });

  for (const relativeToH of ['margin', 'leftMargin', 'rightMargin', 'insideMargin', 'page']) {
    test(`a picture placed from the ${relativeToH} keeps its place between sections`, () => {
      // The page keeps the margins of its first section for these bases (ST_RelFromH, 20.4.3.4).
      const run = floatingPicture({ x: 20, y: 5, relativeToH });
      const body = (at: string) => {
        const mark = (name: string) => ({ run: at === name ? run : '' });
        return (
          block('A1', mark('A1')) +
          block('A2', { ...mark('A2'), sectPr: section('', { left: 72, right: 60 }) }) +
          block('B1', mark('B1')) +
          block('B2', mark('B2')) +
          section('<w:type/>', { left: 36, right: 20 })
        );
      };
      expectMove(mount(body('A1')), 1, 40, 'B1');
      expectMove(mount(body('B1')), 1, -10, 'A2');
    });
  }

  /** Moves an aligned picture up by `dy` and keeps its alignment, as a vertical drag does. */
  function moveUp(editor: DocxEditorInstance, dy: number): void {
    const { x, y, verticalFrameOrigin } = picture(editor);
    const verticalEmu = Math.round((y - dy - verticalFrameOrigin) * EMU);
    expect(editor.exec({ type: 'setImagePosition', verticalEmu }).ok).toBe(true);
    expect(picture(editor).x).toBeCloseTo(x, 3);
    expect(picture(editor).y).toBeCloseTo(y - dy, 3);
  }

  // `inside` and `outside` align with the margins of the section (ST_AlignH, 20.4.3.1).
  for (const align of ['center', 'right', 'inside', 'outside']) {
    test(`a picture aligned to the ${align} keeps its place between sections`, () => {
      for (const relativeToH of ['column', 'margin', 'page', 'insideMargin', 'outsideMargin']) {
        const run = floatingPicture({ y: 5, relativeToH, align });
        const body = (first: string, second: string) =>
          block('A1') +
          block('A2', { sectPr: first }) +
          block('L1', { run }) +
          block('R1', { run: COLUMN_BREAK }) +
          second;
        moveUp(mount(body(section(''), section(`<w:type/>${TWO_COLUMNS}`))), 20);
        moveUp(
          mount(
            body(section('', { left: 49, right: 52 }), section('<w:type/>')).replace(
              COLUMN_BREAK,
              ''
            )
          ),
          20
        );
      }
    });
  }

  test('an aligned picture takes a new anchor between sections with equal columns', () => {
    for (const relativeToH of ['margin', 'page', 'insideMargin', 'outsideMargin']) {
      const editor = mount(
        block('A1') +
          block('A2', { sectPr: section(TWO_COLUMNS) }) +
          block('B1', { run: floatingPicture({ y: 5, relativeToH, align: 'center' }) }) +
          section(`<w:type/>${TWO_COLUMNS}`)
      );
      moveUp(editor, 20);
      expect(anchorText(editor)).toStartWith('A');
    }
  });

  test('paragraphs that reach far past their column still belong to it', () => {
    // Negative indents (w:ind, CT_Ind, 17.3.1.12) put the middle of the text in the other column.
    const cols = section(
      '<w:cols w:num="2" w:equalWidth="0"><w:col w:w="1600" w:space="400"/><w:col w:w="4400"/></w:cols>'
    );
    const run = floatingPicture({ x: 20, y: 5 });
    const wide = (name: string, indents: { left?: number; right?: number }) =>
      columns(8, 8, name, run, cols).replace(
        block(name, { run }),
        block(name, { run, ...indents })
      );
    const right = mount(wide('L4', { right: -110 }));
    expect(picture(right).x).toBeCloseTo(20, 3);
    expectMove(right, 0, 20, 'L5');
    const left = mount(wide('R4', { left: -100, right: 120 }));
    expectMove(left, 0, 20, 'R5');
    const onto = mount(
      columns(8, 8, 'L4', run, cols).replace(block('L5'), block('L5', { right: -110 }))
    );
    expectMove(onto, 0, 20, 'L5');
  });

  test('a picture in a paragraph that continues in the next column keeps its column', () => {
    const body =
      block('L1') +
      block('Long', { run: floatingPicture({ x: 20, y: 5 }), lines: 20 }) +
      block('R1') +
      section(TWO_COLUMNS);
    const editor = mount(body);
    expectMove(editor, 0, 10, 'Long');
    expectMove(editor, 0, -20, 'L1');
  });

  test('an even page with mirrored margins uses its own columns', () => {
    // w:mirrorMargins (CT_OnOff, ECMA-376 Part 1, 17.15.1.57) swaps the side margins there.
    const sectPr = section(TWO_COLUMNS, { left: 10, right: 70 });
    const second = columns(8, 8, 'R4', floatingPicture({ x: 5, y: 5 }), sectPr);
    const editor = mount(
      block('First') + second.replace('<w:spacing', '<w:pageBreakBefore/><w:spacing'),
      '<w:mirrorMargins/>'
    );
    const [odd, even] = editor.surface!.layout().pages;
    expect(odd!.contentBox.x - odd!.box.x).toBeCloseTo(10, 3);
    expect(even!.contentBox.x - even!.box.x).toBeCloseTo(70, 3);
    expect(even!.anchoredDrawings).toHaveLength(1);
    expectMove(editor, 1, 0, 'R4');
    expectMove(editor, -60, 0, 'L4');
    expectMove(editor, 100, 20, 'R5');
  });

  test('an even page keeps the place between sections with different mirrored margins', () => {
    const run = floatingPicture({ x: 5, y: 5 });
    for (const [first, second] of [
      [
        { left: 40, right: 40 },
        { left: 10, right: 70 },
      ],
      [
        { left: 10, right: 70 },
        { left: 70, right: 10 },
      ],
    ] as const) {
      const editor = mount(
        block('First') +
          block('A1').replace('<w:spacing', '<w:pageBreakBefore/><w:spacing') +
          block('A2', { sectPr: section('', first) }) +
          block('B1') +
          block('B2', { run }) +
          section('<w:type/>', second),
        '<w:mirrorMargins/>'
      );
      expect(editor.surface!.layout().pages).toHaveLength(2);
      expectMove(editor, 0, -40, 'A2');
      expectMove(editor, 0, 20, 'B1');
    }
  });

  test('a move into an empty column keeps the anchor and the place', () => {
    const editor = mount(
      block('L1') +
        block('L2', { run: floatingPicture({ x: 20, y: 5 }) }) +
        block('L3') +
        section(TWO_COLUMNS)
    );
    expectMove(editor, 170, 20, 'L2');
  });

  test('one undo step restores the picture, and the new anchor survives a save', async () => {
    const editor = mount(columns(8, 8, 'R4', floatingPicture({ x: 20, y: 5 })));
    const before = picture(editor);
    expectMove(editor, -170, 20, 'L5');
    const after = picture(editor);
    const reopened = open(new Uint8Array(await editor.save()));
    expect(anchorText(reopened)).toStartWith('L5');
    expect(picture(reopened).x).toBeCloseTo(after.x, 3);
    expect(picture(reopened).y).toBeCloseTo(after.y, 3);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(anchorText(editor)).toStartWith('R4');
    expect(picture(editor).x).toBeCloseTo(before.x, 3);
    expect(picture(editor).y).toBeCloseTo(before.y, 3);
    expect(editor.can({ type: 'undo' }).ok).toBe(false);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(anchorText(editor)).toStartWith('L5');
    expect(picture(editor).x).toBeCloseTo(after.x, 3);
  });
});
