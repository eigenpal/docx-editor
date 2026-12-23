import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { storyParagraphOrder } from '../../packages/core/src/editor/surface-scope.ts';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
import { textboxDrawingsOnPage } from '../../packages/core/src/layout/textbox-drawing-records.ts';
import { monitorPages, pageFixture, type PageBudget } from './action-gesture-pages.ts';

const PX_PER_PT = 96 / 72;
const TARGET_PAGE = 7;
export const PAGE_COUNT = TARGET_PAGE + 1;

// The monitor watches each list that the editor caches under the body root as a
// paragraph order. Opening a box also caches its frozen list of text box stories
// there, and the monitor cannot watch a frozen list. A right-click edits nothing,
// so no new order may appear. This key matches no root. The monitor still counts
// reads of the order from before the step, and it fails if the step caches a new one.
const NO_ROOT = {};

// The right-click opens the box, finds the field in the layout of the open box,
// and sets the selection again. These limits cover all of that work.
// They include a repeated search: placementOf() in surface-textbox-editing.ts
// looks for the box on every page four times. A pass does not show that the
// repeated search is necessary.
export const FIELD_BUDGET: PageBudget = {
  targetPage: TARGET_PAGE,
  targetReads: 21,
  perOtherPage: 10,
  maxOtherReads: 63,
};

// A w:fldSimple (CT_SimpleField, ECMA-376 Part 1 §17.16.19) in the
// w:txbxContent (CT_TxbxContent, §20.4.2.38) of an inline box on page eight.
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const EXTENT = 'cx="4114800" cy="457200"';
const BOX =
  '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:drawing>' +
  '<wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
  `<wp:extent ${EXTENT}/><wp:docPr id="1" name="Text Box 1"/>` +
  '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
  `<a:graphicData uri="${WPS}"><wps:wsp xmlns:wps="${WPS}"><wps:cNvSpPr txBox="1"/>` +
  `<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${EXTENT}/></a:xfrm>` +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr><wps:txbx><w:txbxContent>' +
  '<w:p><w:r><w:t xml:space="preserve">Field: </w:t></w:r>' +
  '<w:fldSimple w:instr=" REF Target "><w:r><w:t>result</w:t></w:r></w:fldSimple></w:p>' +
  '</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic>' +
  '</wp:inline></w:drawing></w:r></w:p>';

/** An editor with the box on the last page, and the events of a right-click on its field. */
export function mountFieldBox() {
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({
    container,
    document: pageFixture(TARGET_PAGE * 8, BOX),
    mode: 'edit',
    fonts: [],
  });
  const surface = editor.surface!;
  const layout = surface.layout();
  const page = layout.pages[TARGET_PAGE]!;
  const drawing = textboxDrawingsOnPage(page)[0]!;
  const story = drawing.textboxStory;
  const text = story.fragments[0]!;
  if (text.kind !== 'paragraph') throw new Error('Expected a paragraph in the text box');
  const line = text.lines[0]!;
  const field = line.spans.find((span) => span.fieldAtom)!;
  const { contentBox } = page;
  const { contentOffset } = story;
  // In the test DOM, the unstyled rectangle starts at (0, 0).
  const init: PointerEventInit = {
    bubbles: true,
    cancelable: true,
    button: 2,
    pointerId: 1,
    pointerType: 'mouse',
    clientX:
      (contentBox.x + drawing.x + contentOffset.x + field.box.x + field.box.width / 2) * PX_PER_PT,
    clientY:
      (contentBox.y + drawing.y + contentOffset.y + line.box.y + line.box.height / 2) * PX_PER_PT,
  };
  const target = container.querySelector<HTMLElement>('.docx-drawing-textbox')!;
  const model = () => storyParagraphOrder(surface.session, { kind: 'body' });
  let close: (() => void) | undefined;
  /** The page list of each layout that the editor derived for the open box. */
  const boxPages: (readonly unknown[])[] = [];

  /** Watch the pages and orders. Without `follow`, only the ones from before the right-click. */
  function watch(test: 'pointer' | 'gesture-witness', follow = true) {
    const { pages } = layout;
    const monitor = monitorPages(
      test,
      pages,
      documentOrder(layout),
      model(),
      follow
        ? {
            layout: () => surface.publishedLayout(),
            display: (shown) => documentOrder(shown as typeof layout),
            model,
            modelKey: () => NO_ROOT,
          }
        : undefined
    );
    // The open box has its own layout. The editor derives it from the pages with
    // map(), and no surface method returns it. The monitor follows a layout from
    // its first WeakMap lookup, so look it up here, before the editor reads it.
    const seen = new WeakMap<object, unknown>();
    const map = pages.map;
    Object.defineProperty(pages, 'map', {
      configurable: true,
      value(this: unknown, ...args: Parameters<typeof map>) {
        const derived = map.apply(this as typeof pages, args) as unknown[];
        const first = derived[0];
        if (typeof first === 'object' && first !== null && 'fragments' in first) {
          boxPages.push(derived);
          seen.has({ revision: layout.revision, pages: derived });
        }
        return derived;
      },
    });
    close = () => {
      delete (pages as { map?: unknown }).map;
      monitor.close();
    };
    return monitor;
  }

  return {
    editor,
    surface,
    container,
    layout,
    root: container.querySelector<HTMLElement>('.docx-pages')!,
    drawingNodeId: drawing.drawingNodeId,
    /** The position range of the field in the text of the box. */
    field: field.range,
    boxPages,
    watch,
    press: () => target.dispatchEvent(new PointerEvent('pointerdown', init)),
    menu: () => target.dispatchEvent(new MouseEvent('contextmenu', init)),
    destroy() {
      close?.();
      editor.destroy();
      container.remove();
    },
  };
}
