// A full replacement can leave just a few characters while the preceding
// format is still being prepared for thousands of pages. Use the same
// formatter on that small body, then run the command on the live selection
// in input order. The preview never writes to the editor session.
import { openTreeSessionViewFromPackage } from '../binding/tree-session.ts';
import type { RevisionAuthorFilter } from '../layout/revision-projection.ts';
import { withPart } from '../store/package/ooxml-package.ts';
import { paragraphTextOf } from '../store/store/paragraph-model-text.ts';
import { armCaretFormat, type PendingFormat } from './caret-format-state.ts';
import { createCaretComplexScriptResolver } from './surface-complex-script.ts';
import { createSurfaceFormat, type SurfaceFormatDeps } from './surface-format.ts';
import type { createFormatBatch } from './surface-format-batch.ts';
import type { Input, Preview } from './surface-format-input.ts';
import { authoredRunPropertiesAt } from './surface-formatting.ts';
import { orderedRangeOf } from './surface-selection-ops.ts';

interface InteractiveFormatDeps extends SurfaceFormatDeps {
  authorFilter(): RevisionAuthorFilter | undefined;
}

type Format = ReturnType<typeof createSurfaceFormat>;
type Press = (format: Format) => string | null | void;

function previewFormat(deps: InteractiveFormatDeps, input: Input) {
  const { part, layout, caret } = input;
  const opened = openTreeSessionViewFromPackage({
    ok: true,
    package: withPart(input.resources ?? deps.session.currentPackage(), part),
  });
  if (!opened.ok) return;
  const { session } = opened;
  const { displayMode, authorFilter } = deps;
  const { head } = caret;
  const initial = input.moves.length ? null : (input.typing?.armed ?? null);
  let pending: PendingFormat = initial;
  let refused = false;
  const format = createSurfaceFormat({
    session,
    displayMode,
    authorFilter,
    defaultFontFamily: deps.defaultFontFamily,
    defaultParagraphStyleId: deps.defaultParagraphStyleId,
    storyScope: () => ({ kind: 'body' }),
    layout: () => layout,
    selection: () => caret,
    selectionMark: () => null,
    paragraphMarkVisible: () => true,
    paragraphOrder: () => session.paragraphIds(),
    orderedRange: () => orderedRangeOf(layout, caret, session.paragraphIds()),
    textOf: (id) => paragraphTextOf(part, id) ?? '',
    commit(run) {
      const result = run();
      if (typeof result === 'boolean' ? !result : result.rejected) refused = true;
      return null;
    },
    pendingFormats: () => pending?.properties ?? null,
    setPendingFormats(next) {
      const armed = armCaretFormat(caret, pending, next, () =>
        authoredRunPropertiesAt(part, head.paragraphId, head.offset, displayMode(), authorFilter())
      );
      if (armed !== undefined) pending = armed;
    },
  });
  return {
    format,
    edit(press: Press): Preview | null | undefined {
      if (press(format) || refused) return;
      if (session.part() === part && pending === initial) return null;
      const typing = pending
        ? {
            armed: pending,
            complexScript: createCaretComplexScriptResolver(
              session,
              displayMode,
              authorFilter
            )(head.paragraphId, head.offset),
          }
        : undefined;
      return { part: session.part(), caret, keepTail: false, typing };
    },
  };
}

export function createInteractiveFormat(
  batch: ReturnType<typeof createFormatBatch>,
  deps: InteractiveFormatDeps
): Format {
  const live = createSurfaceFormat(deps);
  function apply(press: Press) {
    const input = batch.formattingInput(true);
    if (input) {
      const edited = previewFormat(deps, input)?.edit(press);
      const replay = () => press(live);
      if (edited === null && !input.typing) {
        // Repeating the current alignment has no history entry. Still
        // deliver it at the right position, like a selection move.
        input.moves.push(replay);
        return null;
      }
      if (
        edited &&
        batch.replace('', {
          command: 'style',
          edited,
          caretOnly: edited.part === input.part,
          replay,
        })
      )
        return null;
      batch.flush();
    }
    return press(live) ?? null;
  }

  const reads = new WeakMap<
    Input,
    { caret: Input['caret']; moved: boolean; result: ReturnType<Format['formatting']> }
  >();
  return {
    formatting() {
      const input = batch.formattingInput(false);
      if (!input) return live.formatting();
      const last = reads.get(input);
      const moved = input.moves.length > 0;
      if (last?.caret === input.caret && last.moved === moved) return last.result;
      const result = (previewFormat(deps, input)?.format ?? live).formatting();
      reads.set(input, { caret: input.caret, moved, result });
      return result;
    },
    toggleRunProperty: (...args) => apply((format) => format.toggleRunProperty(...args)),
    setRunProperty: (...args) => apply((format) => format.setRunProperty(...args)),
    setRunProperties: (...args) => apply((format) => format.setRunProperties(...args)),
    stepFontSize: (...args) => apply((format) => format.stepFontSize(...args)),
    setParagraphProperty: (...args) => apply((format) => format.setParagraphProperty(...args)),
    setParagraphProperties: (...args) => apply((format) => format.setParagraphProperties(...args)),
    clearFormatting: () => apply((format) => format.clearFormatting()),
  };
}
