// What the reader learns when the engine refuses an edit from table chrome.
//
// The hover "+" and "−" controls, a border drag, and the table handle apply a table command
// plan with no command caller to return the refusal to. A refused plan changed nothing and said
// nothing, so the control looked broken. This module explains each refusal: the reason goes to
// `snapshot().lastRejection`, and then to the owner's refusal notice (`onInputRefusal`), which
// shows and announces it. A bare surface without that handler announces the reason in its own
// polite live region, in the reader's language.
// A hover control that the engine would refuse also shows as unavailable, with the reason as
// its tooltip and accessible description.
//
// Rows are `w:tr` (`CT_Row`, ECMA-376 §17.4.78) and columns are `w:gridCol` (`CT_TblGridCol`,
// §17.4.16) with the `w:tc` cells (`CT_Tc`, §17.4.65) that cover them.

import { createT, en, localizeDisabledReason, type TFunction } from '@docx-editor.dev/i18n';
import { createEditorAnnouncer } from './editor-announcer.ts';
import type { TableCommandPlan } from './table-command-plan.ts';

type Translate = (key: string, params?: Record<string, string | number>) => string;

const englishT = createT(en);

/** The engine reason in the reader's language, with English as the fallback. */
export function explainTableRefusal(reason: string, translate: Translate | undefined): string {
  const t: TFunction = (key, vars) => {
    const out = translate?.(key, vars);
    return out && out !== key ? out : englishT(key, vars);
  };
  return localizeDisabledReason(reason, t) ?? reason;
}

/**
 * Shows `button` as unavailable when `plan` is refused, with the reason as its tooltip and
 * accessible description, or as available otherwise. Activation still runs, so the reader
 * hears the reason again.
 */
export function markTableChromeControl(
  button: HTMLButtonElement,
  plan: TableCommandPlan | null,
  explain: (reason: string) => string
): void {
  const label = button.getAttribute('aria-label') ?? '';
  if (plan && !plan.ok) {
    const reason = explain(plan.reason);
    button.setAttribute('aria-disabled', 'true');
    button.setAttribute('aria-description', reason);
    button.title = label ? `${label}: ${reason}` : reason;
    return;
  }
  button.removeAttribute('aria-disabled');
  button.removeAttribute('aria-description');
  button.title = label;
}

/** Where the surface takes a refusal from table chrome. */
export interface TableChromeRefusalHost {
  /** Publish a refusal that the store did not publish itself, to `lastRejection`. */
  publish(reason: string): void;
  /** The host's translator, read at use time. */
  translate(): Translate | undefined;
  /**
   * The owner's refusal notice (`PaginatedSurfaceOptions.onInputRefusal`). When it is set, it
   * shows and announces the reason, and this module does not announce it again.
   */
  readonly notify?: ((reason: string) => void) | undefined;
}

/** Explains each refusal of a table chrome plan; the announcer lives in `container`. */
export function createTableChromeRefusal(
  container: () => HTMLElement | null,
  deps: TableChromeRefusalHost
) {
  const announcer = createEditorAnnouncer(() => {
    const host = container();
    return host?.isConnected ? host : null;
  });
  return {
    explain: (reason: string) => explainTableRefusal(reason, deps.translate()),
    /** Report the result of applying `plan`: a refused plan is published, then shown. */
    report(plan: TableCommandPlan, result: { readonly ok: boolean; readonly reason?: string }) {
      if (result.ok) return;
      // A plan the store refused already published its reason when the commit failed.
      if (!plan.ok) deps.publish(plan.reason);
      const reason = result.reason;
      if (!reason) return;
      if (deps.notify) deps.notify(reason);
      else announcer.announce(explainTableRefusal(reason, deps.translate()));
    },
    dispose: () => announcer.dispose(),
  };
}
