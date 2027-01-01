import type { DocumentEditingMode, EditorSnapshot } from '../contracts/editor.ts';
import { readWriteProtection } from '../store/package/document-protection.ts';
import type { OoxmlNode } from '../store/package/ooxml-tree.ts';
import { NO_TRACKING_SETTINGS } from '../store/package/tracking-settings.ts';
import { hasEditingRange } from '../store/store/editing-ranges.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import {
  type CommandRefusal,
  type OpeningModeDecision,
  documentTrackingAdoption,
} from './opening-editing-mode.ts';

/** Enforced range exceptions belong to the document, independent of the file opening choice. */
export function documentTrackingOf(surface: PaginatedSurface | null) {
  const tracking = surface?.session.trackingSettings() ?? NO_TRACKING_SETTINGS;
  if (!surface || !tracking.restrictedToReadOnly || tracking.trackRevisions) return tracking;
  return { ...tracking, hasEditingRange: hasEditingRange(surface.session.part()) };
}

type Notice = NonNullable<EditorSnapshot['writeProtection']>;
const READ_ONLY = Object.freeze({ kind: 'readOnly' as const });

/**
 * A reader answers w:writeProtection (CT_WriteProtection, §17.15.1.93) once per load.
 * A font remount keeps that answer. Another file or a changed preference starts over.
 * No document edit, undo entry or change to w:documentProtection is involved.
 */
export function createFileWriteProtection() {
  let load = -1;
  let released = false;
  let request: ReturnType<typeof readWriteProtection> = null;
  let choice: 'view' | 'edit' | 'host' | null = null;
  let offer: Notice | null = null;
  const active = () => request !== null && (choice === null || choice === 'view');
  const pending = () => request === 'recommended' && choice === null;
  return {
    active,
    pending,
    // An author change must not turn a chosen suggestion into an untracked edit.
    hasModeChoice: () => choice === 'edit',
    hostModeChanged() {
      if (choice === 'edit') choice = 'host';
    },
    update(root: OoxmlNode | null, sequence: number) {
      const next = readWriteProtection(root);
      released = request !== null && next === null;
      if (sequence !== load || request !== next) {
        choice = null;
        offer = null;
        request = next;
        load = sequence;
      }
      return request;
    },
    /** The opening choice is local to this file. Restore session intent on the next file. */
    openingDecision(
      input: Parameters<typeof documentTrackingAdoption>[0],
      readerViewing: boolean
    ): OpeningModeDecision {
      if (active()) return { mode: 'viewing', rejection: null };
      if (!released) {
        return documentTrackingAdoption(
          choice === 'edit' ? { ...input, readerChoseMode: true } : input
        );
      }
      const mode =
        input.viewOnly || readerViewing
          ? 'viewing'
          : input.requestsSuggestions &&
              input.reviewEnabled &&
              (input.readerChoseMode || input.hasAuthor)
            ? 'suggesting'
            : 'editing';
      const decision = documentTrackingAdoption({
        ...input,
        currentMode: mode,
        engineAdoptedViewing: false,
      });
      return { ...decision, mode: decision.mode ?? mode };
    },
    /** Only an explicit, permitted mode change can answer the recommendation. */
    answer(mode: DocumentEditingMode) {
      if (!pending()) return false;
      choice = mode === 'viewing' ? 'view' : 'edit';
      return true;
    },
    snapshot(
      preferred: () => 'suggesting' | 'editing',
      refusal: (mode: DocumentEditingMode) => CommandRefusal | null
    ): Notice | null {
      if (!active()) return null;
      if (!pending()) return READ_ONLY;
      let editMode = preferred();
      if (refusal(editMode)) {
        editMode = editMode === 'editing' ? 'suggesting' : 'editing';
        if (refusal(editMode)) return READ_ONLY;
      }
      if (offer?.kind !== 'recommended' || offer.editMode !== editMode) {
        offer = Object.freeze({ kind: 'recommended', editMode });
      }
      return offer;
    },
  };
}
