// `useSelectedShape`: the hook reads the selected shape once for each editor change, keeps
// its value across re-renders that change nothing, and follows a replaced editor.
//
// The fixture shape sits in w:drawing (CT_Drawing, ECMA-376 Part 1 §17.3.3.9) through
// wp:inline (CT_Inline, §20.4.2.8). Its shape properties (CT_ShapeProperties, §20.1.2.2.35)
// hold a:solidFill (CT_SolidColorFillProperties, §20.1.8.54) and a:ln (CT_LineProperties,
// §20.1.2.2.24). `can` answers for the setShapeFill and setShapeOutline edits of them.

import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, expect, spyOn, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { DocxEditorContext } from '../src/editor/context.ts';
import {
  useSelectedShape,
  type UseSelectedShapeReturn,
} from '../src/editor/shapes/useSelectedShape.ts';
import {
  documentBytes,
  EMU,
  p,
  SHAPE_URI,
  SOLID,
  text,
  wsp,
} from '../../core/src/editor/__tests__/shape-selection-fixture.ts';

function drawingFixture() {
  const shape = wsp(100 * EMU, 36 * EMU, 'rect', SOLID('C00000'));
  const run =
    '<w:r><w:drawing><wp:inline>' +
    `<wp:extent cx="${100 * EMU}" cy="${36 * EMU}"/><wp:docPr id="1" name="Box"/>` +
    `<a:graphic><a:graphicData uri="${SHAPE_URI}">${shape}</a:graphicData></a:graphic>` +
    '</wp:inline></w:drawing></w:r>';
  return documentBytes(p(text('Plain')) + p(run + text('Shape')));
}

afterEach(() => cleanup());

// Stable bytes: new bytes make the Root load the document again.
const FIRST = drawingFixture();
const SECOND = drawingFixture();
const TEXT = 0;
const SHAPE = 1;

let latest: UseSelectedShapeReturn | null = null;
let renders = 0;

function Probe(_: { tick: number }) {
  latest = useSelectedShape();
  renders += 1;
  return null;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 3; i += 1)
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

function editorRoot(onReady: (editor: DocxEditorInstance) => void, probe?: number, bytes = FIRST) {
  return (
    <DocxEditorRoot
      document={bytes}
      fonts={[]}
      onReady={(ready) => onReady(ready as DocxEditorInstance)}
    >
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
      {probe !== undefined && <Probe tick={probe} />}
    </DocxEditorRoot>
  );
}

function caret(editor: DocxEditorInstance, index: number) {
  const at = { blockId: editor.surface!.session.paragraphIds()[index]!, offset: 0 };
  act(() => {
    expect(editor.exec({ type: 'setSelection', range: { anchor: at, head: at } }).ok).toBe(true);
  });
}

/** Count the shape permission checks: one read asks for fill, outline, and transparency. */
function countShapeChecks(editor: DocxEditorInstance) {
  const can = editor.can.bind(editor);
  let count = 0;
  const spy = spyOn(editor, 'can').mockImplementation((command) => {
    if (command.type === 'setShapeFill' || command.type === 'setShapeOutline') count += 1;
    return can(command);
  });
  return {
    take() {
      const n = count;
      count = 0;
      return n;
    },
    restore: () => spy.mockRestore(),
  };
}

test('one shape read for each selection and mode change, none for a re-render', async () => {
  let editor: DocxEditorInstance | undefined;
  const ready = (next: DocxEditorInstance) => {
    editor = next;
  };
  const view = render(editorRoot(ready, 0));
  await settle();
  const checks = countShapeChecks(editor!);
  try {
    caret(editor!, SHAPE);
    await settle();
    expect(checks.take()).toBe(3);
    expect(latest!.drawingNodeId).toBe(editor!.snapshot().image!.id);
    expect(latest!.format?.fill).toMatchObject({ type: 'solid' });
    expect(latest).toMatchObject({
      canEditFill: true,
      canEditOutline: true,
      canEditTransparency: true,
      fillDisabledReason: null,
      outlineDisabledReason: null,
      transparencyDisabledReason: null,
    });

    // A parent re-render with no editor change reads nothing and keeps the same value.
    const before = latest;
    const rendersBefore = renders;
    view.rerender(editorRoot(ready, 1));
    await settle();
    expect(renders).toBeGreaterThan(rendersBefore);
    expect(checks.take()).toBe(0);
    expect(latest).toBe(before);

    // Viewing mode refuses every edit, with translated reasons, after one read.
    act(() => {
      expect(editor!.exec({ type: 'setEditingMode', mode: 'viewing' }).ok).toBe(true);
    });
    await settle();
    // A refused fill also refuses the transparency, so the read skips that check.
    expect(checks.take()).toBe(2);
    expect(latest!.drawingNodeId).toBe(before!.drawingNodeId);
    expect(latest).toMatchObject({
      canEditFill: false,
      canEditOutline: false,
      canEditTransparency: false,
    });
    for (const reason of [
      latest!.fillDisabledReason,
      latest!.outlineDisabledReason,
      latest!.transparencyDisabledReason,
    ]) {
      expect(reason).toBeTruthy();
      expect(reason).not.toContain('errors.');
    }
    // The callbacks of the current value see the mode: the engine refuses the edit.
    expect(latest!.execute({ type: 'setShapeFill', color: '0070C0' }).ok).toBe(false);

    act(() => {
      expect(editor!.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
    });
    await settle();
    expect(checks.take()).toBe(3);
    expect(latest!.canEditFill).toBe(true);

    // A caret in text shows no shape. The current callbacks refuse with a translated reason.
    caret(editor!, TEXT);
    await settle();
    expect(checks.take()).toBe(0);
    expect(latest).toMatchObject({ drawingNodeId: null, format: null, canEditFill: false });
    const refused = latest!.execute({ type: 'setShapeFill', color: '0070C0' });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).not.toBe('this drawing has no fill or outline to set');
  } finally {
    checks.restore();
  }
});

test('a replaced editor gives a new read, and the callbacks follow the new editor', async () => {
  let first: DocxEditorInstance | undefined;
  let second: DocxEditorInstance | undefined;
  const roots = (current: DocxEditorInstance | null) => (
    <>
      {editorRoot((editor) => {
        first = editor;
      })}
      {editorRoot(
        (editor) => {
          second = editor;
        },
        undefined,
        SECOND
      )}
      <DocxEditorContext.Provider value={current}>
        <Probe tick={0} />
      </DocxEditorContext.Provider>
    </>
  );
  const view = render(roots(null));
  await settle();
  expect(first).toBeDefined();
  expect(second).toBeDefined();
  expect(first).not.toBe(second);
  caret(first!, SHAPE);
  caret(second!, TEXT);
  await settle();

  view.rerender(roots(first!));
  await settle();
  const shapeId = first!.snapshot().image!.id;
  expect(latest!.drawingNodeId).toBe(shapeId);
  const staleExecute = latest!.execute;

  const firstChecks = countShapeChecks(first!);
  const secondChecks = countShapeChecks(second!);
  try {
    view.rerender(roots(second!));
    await settle();
    // The new editor has no selected shape, so it needs no check. The old editor gets none.
    expect(firstChecks.take()).toBe(0);
    expect(secondChecks.take()).toBe(0);
    expect(latest).toMatchObject({ drawingNodeId: null, format: null, canEditFill: false });
    expect(latest!.execute).not.toBe(staleExecute);
    expect(latest!.execute({ type: 'setShapeFill', color: '0070C0' }).ok).toBe(false);
    expect(first!.snapshot().image?.shapeFormat?.fill).toMatchObject({ type: 'solid' });

    // A shape selected in the new editor reaches the hook after one read of that editor.
    caret(second!, SHAPE);
    await settle();
    expect(firstChecks.take()).toBe(0);
    expect(secondChecks.take()).toBe(3);
    expect(latest!.drawingNodeId).toBe(second!.snapshot().image!.id);
    expect(latest!.canEditFill).toBe(true);
  } finally {
    firstChecks.restore();
    secondChecks.restore();
  }
});
