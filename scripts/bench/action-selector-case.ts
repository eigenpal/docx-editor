import { expect } from 'bun:test';
import { docx } from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import type { DocxEditorInstance } from '../../packages/core/src/editor/docx-editor.ts';
import {
  properTailCalls,
  selectorLimits,
  type Adapter,
  type SelectorLimits,
  watchSelectors,
} from './action-selectors.ts';
import { checked } from './action-evidence.ts';

type Step = 'viewing mode' | 'editing mode';
// `runs` holds exact runs per instance for a measured defect in one mode.
type Limits = {
  host: SelectorLimits;
  controls: SelectorLimits;
  runs: Partial<Record<Step, SelectorLimits>>;
};

// Hook instances per action. `host` is the editor root, viewport, and
// content with the chrome that they mount. `controls` is
// one test component with one instance of each hook, measured on both
// adapters. useParagraphFormat and useParagraphIndent each add one
// useEditorCommand probe, so that site runs three instances per component.
// Both note hooks return useEditorState directly. A proper tail call
// leaves the two test callers in the stack. With full stacks, require
// both source sites. The runtime probe is independent of observed reads.
// A caret move, the switch to viewing mode, and the switch back each run
// every mounted instance once.
const controls = (test: string): SelectorLimits => ({
  'src/editor/useBookmarks.ts': [1, 1],
  'src/editor/useEditorCommand.ts': [3],
  'src/editor/usePageSetup.ts': [1, 1],
  'src/editor/useParagraphFormat.ts': [1, 1],
  'src/editor/useParagraphIndent.ts': [1, 1],
  'src/editor/useWatermark.ts': [1, 1],
  'src/editor/useZoom.ts': [1],
  [properTailCalls ? test : 'src/editor/useNoteScopeState.ts']: [1, 1],
});
export const selectionControlLimits: Record<Adapter, Limits> = {
  react: {
    host: {
      'src/editor/DocxEditorViewport.tsx': [1, 1],
      'src/editor/images/ImageInsert.tsx': [1],
      'src/editor/review-gutter.ts': [1],
      'src/editor/useContentControl.ts': [1],
      'src/editor/useHyperlinkPopup.ts': [1],
    },
    controls: controls('test/action-selectors.test.tsx'),
    // ImageInsertProvider passes an inline isEqual. When its slice changes,
    // the re-render rebuilds the memoized selection and runs it again.
    runs: {
      'viewing mode': { 'src/editor/images/ImageInsert.tsx': [2] },
      'editing mode': { 'src/editor/images/ImageInsert.tsx': [2] },
    },
  },
  vue: {
    host: {
      'src/editor/DocxEditorViewport.ts': [1, 1],
      'src/editor/dialog-host.ts': [1],
      'src/editor/images/ImageInsert.tsx': [1],
      'src/editor/review-gutter.ts': [1],
      'src/editor/useContentControl.ts': [1],
      'src/editor/useHyperlinkPopup.ts': [1],
    },
    controls: controls('test/action-selectors.test.ts'),
    runs: {},
  },
};

// The test mounts this many control components at once. Two components
// share module-level selectors, so a shared selector is not a duplicate read.
export const selectorControlCopies = 2;

// ECMA-376 Part 1 w:ind (CT_Ind, §17.3.1.12), w:jc (CT_Jc, §17.3.1.13),
// w:b (CT_OnOff, §17.3.2.1), w:bookmarkStart (CT_Bookmark, §17.13.6.2)
// and w:bookmarkEnd (CT_MarkupRange, §17.13.6.1).
export function selectorFixture() {
  return docx(
    '<w:p><w:r><w:t>Start</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:ind w:left="720"/><w:jc w:val="center"/></w:pPr>' +
      '<w:bookmarkStart w:name="Place" w:id="1"/><w:r><w:rPr><w:b/></w:rPr>' +
      '<w:t>Inside</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>'
  );
}

export const selectorRoutes = [
  'command:setSelection',
  'command:setEditingMode',
  'read:getSelectionRange',
];

export type SelectorHarness = {
  editor: DocxEditorInstance;
  recorder: ReturnType<typeof watchSelectors>;
  read: () => unknown;
  update: (fn: () => void) => Promise<void>;
  // Mount this many control components. Zero removes them all.
  show: (copies: number) => void;
};

// Move the caret into and out of the formatted bookmark, switch to viewing
// mode and back, remove the controls and move, then mount them again and
// move. Each action checks every selector site exactly.
export async function verifySelectorMoves(adapter: Adapter, harness: SelectorHarness) {
  const { editor, recorder, read, update, show } = harness;
  const limits = selectionControlLimits[adapter];
  const ids = editor.surface!.session.paragraphIds();
  let copies = selectorControlCopies;
  async function measure(label: string, fn: () => void) {
    recorder.reset();
    await update(fn);
    recorder.verify(
      adapter + ' ' + label,
      selectorLimits([limits.host, 1], [limits.controls, copies]),
      limits.runs[label as Step]
    );
  }
  async function move(label: string, index: number) {
    const at = { blockId: ids[index]!, offset: 1 };
    const range = { anchor: at, head: at };
    await measure(label, () => {
      expect(editor.exec({ type: 'setSelection', range }).ok).toBe(true);
    });
    expect(editor.getSelectionRange()).toMatchObject(range);
  }
  const mode = (label: Step, value: 'viewing' | 'editing') =>
    measure(label, () => {
      expect(editor.exec({ type: 'setEditingMode', mode: value }).ok).toBe(true);
    });
  const inside = {
    bold: true,
    alignment: 'center',
    indent: 720,
    bookmark: true,
    zoom: editor.getZoom(),
    note: null,
    section: 0,
    watermark: null,
    page: editor.getPageSetup(),
    enabled: [true, true, true, true, true, true],
  };

  await move('enter bookmark', 1);
  expect(read()).toMatchObject(inside);
  await move('leave bookmark', 0);
  expect(read()).toMatchObject({ bold: false, alignment: 'left', indent: 0, bookmark: false });
  await mode('viewing mode', 'viewing');
  expect(read()).toMatchObject({ enabled: [false, false, false, false, false, false] });
  await mode('editing mode', 'editing');
  expect(read()).toMatchObject({ enabled: [true, true, true, true, true, true] });

  copies = 0;
  await update(() => show(0));
  await move('after unmount', 1);

  copies = selectorControlCopies;
  await update(() => show(copies));
  await move('after remount leave', 0);
  expect(read()).toMatchObject({ bold: false, bookmark: false });
  await move('after remount enter', 1);
  expect(read()).toMatchObject(inside);

  recorder.record();
  checked('selectors-' + adapter, selectorRoutes);
}
