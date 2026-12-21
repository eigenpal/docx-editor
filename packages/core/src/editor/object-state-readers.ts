import type { Editor } from '../contracts/editor.ts';
import { createChartStateCache } from './chart-commands.ts';
import { createEmbeddedObjectStateCache } from './embedded-objects.ts';
import { registerChartControls } from './selected-chart.ts';

/** Keep the selected object readers with the editor that publishes the snapshot. */
export function createObjectStateReaders() {
  const chart = createChartStateCache();
  return {
    chart: chart.stateOf,
    embeddedObject: createEmbeddedObjectStateCache(),
    bind(editor: Editor) {
      // Only the native instance can share the snapshot's chart reads.
      registerChartControls(editor, chart.controlsFor);
    },
  };
}
