// What the reader learns when the engine refuses a table key.
//
// The row-move chord (`isRowMoveChord`) and Tab in the last cell apply a table command plan with
// no command caller to return a refusal to. A refused plan changed nothing and said nothing, so
// the key looked broken. Each refusal now goes to `snapshot().lastRejection`, and then to the
// owner's refusal notice (`onInputRefusal`), which shows and announces it. A bare surface
// without that handler announces the reason in its own polite live region
// (`editor-announcer.ts`), in the reader's language.
//
// Rows are `w:tr` (`CT_Row`, ECMA-376 §17.4.78) in a `w:tbl` (`CT_Tbl`, §17.4.37).

import { createT, en, localizeDisabledReason, type TFunction } from '@docx-editor.dev/i18n';
import { createEditorAnnouncer } from './editor-announcer.ts';
import type { TableChromeRefusalHost } from './surface-table-chrome-refusal.ts';
import type { PaginatedSurfaceOptions } from './paginated-surface-options.ts';

const englishT = createT(en);

/** A table key's refusal: its reason, and whether the store already published it. */
export interface TableKeyRefusal {
  readonly reason: string;
  /** True when the store refused the commit, which publishes its reason itself. */
  readonly published: boolean;
}

/** The engine reason in the reader's language, with English as the fallback. */
export function explainTableKeyRefusal(
  reason: string,
  translate: PaginatedSurfaceOptions['translate']
): string {
  const t: TFunction = (key, vars) => {
    const out = translate?.(key, vars);
    return out && out !== key ? out : englishT(key, vars);
  };
  return localizeDisabledReason(reason, t) ?? reason;
}

/**
 * Reports each table key refusal of one surface. `notify` is the owner's refusal notice; without
 * it, the announcer in `container` says the reason.
 */
export function createTableKeyRefusalFeedback(
  container: HTMLElement,
  host: TableChromeRefusalHost
) {
  const announcer = createEditorAnnouncer(() => (container.isConnected ? container : null));
  return {
    report(refusal: TableKeyRefusal): void {
      if (!refusal.published) host.publish(refusal.reason);
      if (host.notify) host.notify(refusal.reason);
      else announcer.announce(explainTableKeyRefusal(refusal.reason, host.translate()));
    },
    dispose: () => announcer.dispose(),
  };
}
