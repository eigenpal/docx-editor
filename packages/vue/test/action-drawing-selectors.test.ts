import './dom-setup.ts';
import { expect, test } from 'bun:test';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { sourceMapper } from './helpers/action-location.ts';
import { watchDrawingSelectors } from '../../../scripts/bench/action-drawing-selectors.ts';
import * as state from '../src/editor/useEditorState.ts';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.ts';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.ts';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.ts';
import {
  DocxEditorChartTitle,
  DocxEditorChartType,
  DocxEditorShapeFill,
} from '../src/editor/objects/index.ts';
import { DocxEditorChartPane } from '../src/editor/charts/ChartPane';
import { useSelectedChart } from '../src/editor/charts/useSelectedChart';
import { ImagePropertiesTrigger } from '../src/editor/images/index.ts';
import { createApp, h, nextTick, ref } from 'vue';

test('drawing selection read limits for controls that subscribe in setup', async () => {
  const recorder = watchDrawingSelectors('vue', state, () => ({}), sourceMapper());
  let editor: DocxEditorInstance | undefined;
  const visible = ref(true);
  const pane = ref<'built-in' | 'host'>();
  const HostChart = {
    setup: function HostChartSetup() {
      const view = useSelectedChart();
      return () => h('output', [view.format.value?.title, ' ', view.data.value?.series[0]?.name]);
    },
  };
  const root = document.body.appendChild(document.createElement('div'));
  const app = createApp({
    render: () =>
      h(
        DocxEditorRoot,
        {
          document: recorder.bytes,
          fonts: [],
          onReady: (ready: Editor) => {
            editor = ready as DocxEditorInstance;
          },
        },
        {
          default: () => [
            h(DocxEditorViewport, null, { default: () => h(DocxEditorContent) }),
            visible.value &&
              h('div', null, [
                h(DocxEditorChartType),
                h(DocxEditorChartType, { variant: 'compact' }),
                h(DocxEditorChartTitle, { variant: 'compact' }),
                h(DocxEditorShapeFill),
                h(ImagePropertiesTrigger),
              ]),
            pane.value === 'built-in' && h(DocxEditorChartPane),
            pane.value === 'host' && h(HostChart),
          ],
        }
      ),
  });
  const flush = async (fn: () => void) => {
    fn();
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  };
  try {
    app.mount(root);
    for (let i = 0; i < 10 && !editor?.surface; i++) await flush(() => {});
    expect(editor).toBeDefined();
    await recorder.run(
      editor!,
      root,
      flush,
      () => {
        visible.value = false;
      },
      (kind) => {
        pane.value = kind;
      },
      (element) => flush(() => (element as HTMLElement).click())
    );
  } finally {
    app.unmount();
    root.remove();
    recorder.restore();
  }
});
