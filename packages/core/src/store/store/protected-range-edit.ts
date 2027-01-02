import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import {
  createNodeIdAllocator,
  findNode,
  insertChildren,
  parentNodeOf,
  type EditOptions,
} from '../package/ooxml-edit.ts';
import { settingsAttributeValue, settingsChildNamed } from '../package/settings-onoff.ts';
import { readTrackingSettings } from '../package/tracking-settings.ts';
import { editingRange, replacementEdges, type TextGrant } from './editing-ranges.ts';
import { applyTreeOp } from './tree-op-apply.ts';
import { enclosingContentControls } from './tree-op-content-controls.ts';
import { textWithHyphens } from './tree-op-inline-elements.ts';
import { fromEdit, TEXT_DEPS } from './tree-op-nodes.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';
import { runElement } from './tree-op-split-runs.ts';
import type { TreeDocOp, TreeOpResult } from './tree-op-types.ts';
import { isWmlElement } from './tree-op-table-shared.ts';
import { validateTreeOp } from './tree-op-validate.ts';

type Insert = Extract<TreeDocOp, { op: 'insertText' }>;
type Write = (options: EditOptions) => TreeOpResult;
const locked = { ok: false, reason: 'locked' } as const;

// w:documentProtection/@w:formatting (CT_DocProtect, ECMA-376 Part 1
// §17.15.1.29) can still forbid direct formatting inside a text grant.
export function permitsRunFormatting(settings: OoxmlElement) {
  const element = settingsChildNamed(settings, 'documentProtection');
  const flag = element && settingsAttributeValue(element, 'formatting');
  return flag === undefined || flag === '0' || flag === 'false' || flag === 'off';
}

// Replacing the complete range can leave adjacent markers with no run
// between them. The normal left and right biases both land outside. Insert
// a w:r (CT_R, §17.3.2.25) with w:t (CT_Text, §17.3.3.31) on the inside.
function insertAtMarker(
  part: OoxmlPart,
  op: Insert,
  grant: TextGrant,
  options: EditOptions
): TreeOpResult {
  const refusal = validateTreeOp(part, op, options);
  if (refusal) return { ok: false, reason: refusal };
  const marker = grant.closing ?? grant.opening!;
  const parent = parentNodeOf(part, marker.id);
  if (!parent) return locked;
  const children: readonly OoxmlNode[] = parent.children;
  const slot = children.indexOf(marker);
  if (slot < 0) return locked;
  // A full replacement can leave a single empty w:customXml between
  // the markers (CT_CustomXmlRun, §17.5.1.3). Refill the same element.
  let owner = parent;
  let index = grant.closing ? slot : slot + 1;
  if (grant.opening && grant.closing && children[slot - 2] === grant.opening) {
    const child = children[slot - 1];
    if (child && isWmlElement(child, 'customXml')) {
      owner = child;
      index = child.children.length;
    }
  }
  const nextId = createNodeIdAllocator(part);
  const run = runElement(nextId, textWithHyphens(nextId, op.text));
  return fromEdit(insertChildren(part, owner.id, index, [run], options), {
    dirty: [op.paragraphId],
    created: [],
    deleted: [],
    dependencyKeys: TEXT_DEPS,
    impact: 'text-local',
  });
}

// Insertion at either endpoint belongs to the range. Prove that the actual
// edit preserved the opening position and moved the closing marker by the
// text delta. A failure rejects the entire store transaction before publish.
function checked(
  result: TreeOpResult,
  paragraphId: string,
  grant: TextGrant,
  delta: number
): TreeOpResult {
  if (!result.ok || (!grant.opening && !grant.closing)) return result;
  const next = findNode(result.part, paragraphId);
  if (next?.kind !== 'paragraph') return locked;
  const offsets = paragraphOffsetIndex(next);
  if (grant.opening && offsets.spanOf(grant.opening.id)?.start !== grant.start) return locked;
  if (grant.closing && offsets.spanOf(grant.closing.id)?.start !== grant.end + delta) return locked;
  return result;
}

interface Replacement extends ReturnType<typeof replacementEdges> {
  readonly part: OoxmlPart;
  readonly paragraphId: string;
  readonly offset: number;
  readonly markerId: string;
}

// At a wrapper or bookmark the editor can delete first. Retain the grant
// for the next operation only, and revalidate it against the deletion result.
export function createProtectedRangeEdit() {
  let previous: Replacement | undefined;
  return (part: OoxmlPart, settings: OoxmlPart | null | undefined, op: TreeDocOp): Write | null => {
    const held = previous;
    previous = undefined;
    const replacement =
      op.op === 'insertText' &&
      held?.part === part &&
      held.paragraphId === op.paragraphId &&
      held.offset === op.offset
        ? held
        : undefined;
    return protectedRangeEdit(part, settings, op, replacement, (next) => {
      previous = next;
    });
  };
}

// w:documentProtection/@w:edit="readOnly" (CT_DocProtect, ST_DocProtect,
// §§17.15.1.29, 17.18.18) permits edits in explicit exceptions. Keep
// w:trackRevisions (CT_OnOff, §17.15.1.89) and all other restrictions intact.
function protectedRangeEdit(
  part: OoxmlPart,
  settings: OoxmlPart | null | undefined,
  op: TreeDocOp,
  replacement: Replacement | undefined,
  remember: (next: Replacement) => void
): Write | null {
  if (
    !settings ||
    (op.op !== 'insertText' && op.op !== 'deleteText' && op.op !== 'setRunProperties')
  )
    return null;
  const tracking = readTrackingSettings(settings.root);
  if (!tracking.restrictedToReadOnly || tracking.trackRevisions || op.revision !== undefined)
    return null;
  const id = op.paragraphId;
  if (op.op === 'setRunProperties') {
    if (op.targetRunIds || !permitsRunFormatting(settings.root) || op.start >= op.end) return null;
  } else {
    if (op.textFormFieldId !== undefined) return null;
    if (
      op.op === 'deleteText' &&
      (op.positionalTabIds || op.continuesBefore || op.continuesAfter || op.start >= op.end)
    )
      return null;
    if (op.op === 'insertText' && (!op.text || /[\t\n\v\r]/.test(op.text))) return null;
  }
  const match = editingRange(
    part,
    id,
    op.op === 'insertText' ? op.offset : op.start,
    op.op === 'insertText' ? op.offset : op.end,
    replacement?.markerId
  );
  if (!match) return null;
  if (op.op !== 'insertText') {
    const delta = op.op === 'deleteText' ? op.start - op.end : 0;
    return (options) => {
      const result = checked(applyTreeOp(part, op, options), id, match, delta);
      if (result.ok && op.op === 'deleteText') {
        remember({
          part: result.part,
          paragraphId: id,
          offset: op.start,
          markerId: match.markerId,
          ...replacementEdges(part, id, op.start, op.end),
        });
      }
      return result;
    };
  }
  // A caret at the edge of a cell may name the cell or its row
  // (w:sdt, CT_SdtCell, CT_SdtRow, §§17.5.2.32, 17.5.2.30). Accept
  // only an ancestor already checked by the column permission.
  if (
    op.inside !== undefined &&
    (!match.inTableControl ||
      !enclosingContentControls(part, id).some((owner) => owner.id === op.inside))
  )
    return null;
  // A plain replacement inserts before deleting.
  // At a shared edge, a right bias targets the first replaced character.
  // Prefer its permission over an earlier grant that ends at this offset.
  const grant =
    !replacement && op.bias === 'right' && op.offset === match.end
      ? (editingRange(part, id, op.offset, op.offset + 1) ?? match)
      : match;
  // Another grant can end where the replaced text began. Stay inside
  // both the revalidated grant and the original XML insertion point.
  const slot = replacement
    ? {
        ...grant,
        ...(replacement.after && { opening: replacement.after, start: op.offset }),
        ...(replacement.before && { closing: replacement.before, end: op.offset }),
      }
    : grant;
  const empty = slot.start === slot.end && (slot.opening || slot.closing);
  const atEnd = slot.closing && op.offset === slot.end;
  const bias = slot.opening && op.offset === slot.start ? 'right' : atEnd ? 'preceding' : op.bias;
  return (options) => {
    let insert = op;
    if (!empty && atEnd && op.inside !== undefined) {
      // A named owner takes precedence over the preceding run. Validate
      // the owner first. Then use the paragraph to stay before w:permEnd
      // (CT_Perm, §17.13.7.1). The row or cell still encloses that run.
      const refusal = validateTreeOp(part, op, options);
      if (refusal) return { ok: false, reason: refusal };
      const { inside: _inside, ...atParagraph } = op;
      insert = atParagraph;
    }
    const result = checked(
      empty
        ? insertAtMarker(part, op, slot, options)
        : applyTreeOp(part, bias === undefined ? insert : { ...insert, bias }, options),
      id,
      grant,
      op.text.length
    );
    return slot === grant ? result : checked(result, id, slot, op.text.length);
  };
}
