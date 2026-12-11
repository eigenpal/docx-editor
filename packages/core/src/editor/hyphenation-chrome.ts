// The Format > Hyphenation row: one checkable control over the document setting
// `w:autoHyphenation` (ECMA-376 Part 1, §17.15.1.10, `CT_OnOff`) in `settings.xml`.
//
// The slot has no fixed command: a press sends `setAutoHyphenation` with the opposite of the
// setting as it is now, so two peers that press at the same time each state what they want
// rather than flip each other back. The row is checked while the setting is on. It is
// disabled with the engine's reason while no hyphenation provider is installed
// (`installHyphenationProvider`), because the setting would then change nothing on the page.
// The editor publishes a new snapshot when a provider is installed (`docx-editor-view-commands.ts`),
// so the row's state follows.

import type { Editor, EditorExecOptions, ExecResult } from '../contracts/editor.ts';
import type { ChromeSlotId } from './chrome-controls.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { ToolbarCommandState } from './toolbar-commands.ts';
import { autoHyphenationFromSettings } from '../layout/auto-hyphenation.ts';
import { hyphenationProviderInstalled } from '../layout/hyphenation/hyphenation-languages.ts';

/** The slot of the Hyphenation row. */
export const HYPHENATION_SLOT = 'layout.hyphenation' satisfies ChromeSlotId;

/** Why the row is disabled without a provider. `disabled-reasons.ts` keys this sentence. */
export const NO_HYPHENATION_PROVIDER_REASON =
  'automatic hyphenation needs the hyphenation module, which is not installed';

function surfaceOf(editor: Editor): PaginatedSurface | null {
  return (editor as Editor & { readonly surface?: PaginatedSurface | null }).surface ?? null;
}

/** Whether the open document turns `w:autoHyphenation` on; false without a document. */
export function documentAutoHyphenation(editor: Editor): boolean {
  const root = surfaceOf(editor)?.session.settingsRoot() ?? null;
  return autoHyphenationFromSettings(root).autoHyphenation === true;
}

/** The state of the Hyphenation row, or null for any other slot. */
export function hyphenationChromeState(
  editor: Editor,
  id: ChromeSlotId
): ToolbarCommandState | null {
  if (id !== HYPHENATION_SLOT) return null;
  const active = documentAutoHyphenation(editor);
  // A document that already hyphenates can still turn it off without a provider.
  if (!hyphenationProviderInstalled() && !active) {
    return { id, enabled: false, disabledReason: NO_HYPHENATION_PROVIDER_REASON, active };
  }
  const allowed = editor.can({ type: 'setAutoHyphenation', enabled: !active });
  return allowed.ok
    ? { id, enabled: true, disabledReason: null, active }
    : { id, enabled: false, disabledReason: allowed.reason, active };
}

/** Press the Hyphenation row: can first, then the write. Null for any other slot. */
export function runHyphenationControl(
  editor: Editor,
  id: ChromeSlotId,
  options?: EditorExecOptions
): ExecResult | null {
  if (id !== HYPHENATION_SLOT) return null;
  const state = hyphenationChromeState(editor, id)!;
  if (!state.enabled) {
    return {
      ok: false,
      code: state.disabledReason === NO_HYPHENATION_PROVIDER_REASON ? 'unsupported' : 'locked',
      reason: state.disabledReason ?? NO_HYPHENATION_PROVIDER_REASON,
    };
  }
  const command = { type: 'setAutoHyphenation', enabled: !state.active } as const;
  const allowed = editor.can(command, options);
  if (!allowed.ok) return { ok: false, code: allowed.code, reason: allowed.reason };
  return editor.exec(command, options);
}
