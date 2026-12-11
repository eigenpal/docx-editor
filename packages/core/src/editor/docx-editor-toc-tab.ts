// The Refresh button of a table of contents label tab, through the editor's command path. The
// button and the context menu row then share one gate, one refusal sentence, one diagnostic
// count, and the host's history groups.
import type { Editor } from '../contracts/editor.ts';
import type { PaginatedSurfaceOptions } from './paginated-surface-options.ts';

/**
 * The surface option, bound to the facade once the facade exists. The first paint can run
 * before that; the button then paints enabled, and the next overlay render sets its state.
 */
export function createTocTabRefresh(report: (reason: string) => void) {
  let editor: Editor | null = null;
  const options: NonNullable<PaginatedSurfaceOptions['tocRefresh']> = {
    refusal: (tocId) => {
      const result = editor?.can({ type: 'refreshToc', tocId });
      return result && !result.ok ? result.reason : null;
    },
    run: (tocId) => {
      const result = editor?.exec({ type: 'refreshToc', tocId });
      if (result && !result.ok) report(result.reason);
    },
  };
  return {
    options,
    bind: (next: Editor): void => {
      editor = next;
    },
  };
}
