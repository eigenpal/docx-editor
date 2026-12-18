import { allParagraphs } from '../binding/story-paragraphs.ts';
import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { SemanticPosition } from '../layout/semantic-interaction.ts';
import type { createFormatBatch } from './surface-format-batch.ts';
import type { PointerController, PointerHost } from './surface-pointer.ts';

type Placement = Pick<PointerHost, 'selection' | 'setSelection' | 'layout'>;

// A preview and the final split have the same w:p order (CT_P, §17.3.1.22)
// but allocate ids independently. Keep the hit in preview coordinates until
// the preceding edit publishes. A drag can outlive that publication.
export function pointerOnReplacement(
  batch: ReturnType<typeof createFormatBatch>,
  session: TreeDocxSessionView,
  pointer: () => PointerController | null,
  host: Placement
): Placement {
  return {
    layout: host.layout,
    selection: () => batch.formattingInput(false)?.caret ?? host.selection(),
    setSelection(next, caret) {
      const edit = batch.formattingInput(false);
      if (
        edit &&
        batch.moveInput(
          () => next,
          () => {
            const paragraphs = allParagraphs(edit.part);
            const live = session.paragraphIds();
            const map = (position: SemanticPosition) => {
              const index = paragraphs.findIndex((p) => p.id === position.paragraphId);
              const paragraphId = live[index];
              return paragraphId ? { ...position, paragraphId } : position;
            };
            pointer()?.rebind(map);
            host.setSelection({ anchor: map(next.anchor), head: map(next.head) }, caret);
          },
          false
        )
      )
        return;
      host.setSelection(next, caret);
    },
  };
}
