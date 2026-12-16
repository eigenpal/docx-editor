// WebKit can remove the painted w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) when it
// clears the pre-edit string. Only that lost copy may recover the committed w:t
// (CT_Text, §17.3.3.31) from compositionend.data.
import type { SemanticSelection } from '@docx-editor.dev/core/layout';
import {
  findNode,
  parentNodeOf,
  paragraphTextOf,
  type TreeDocOp,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { addressOf, revisionGroupKey } from '../store/store/revision-address.ts';
import { isContentRevisionKind } from '../store/package/ooxml-shared.ts';
import { segmentsOf } from '../store/store/tree-op-segments.ts';
import { partOfNodeId } from './surface-scope.ts';
import { paragraphElements, selectionsEqual } from './dom-selection.ts';
import type { ComposingBase } from './surface-composition-commit.ts';
import { collapsedAt } from './surface-selection-ops.ts';
import type { SurfaceSelectionSyncDeps } from './surface-selection-sync-types.ts';

export function capturePrunedComposition(
  deps: SurfaceSelectionSyncDeps,
  initial: SemanticSelection,
  base: ComposingBase,
  native: Selection | null
) {
  const { anchor, head } = initial;
  if (
    Math.min(anchor.offset, head.offset) !== 0 ||
    Math.max(anchor.offset, head.offset) !== base.text.length
  )
    return null;
  const { paragraphId } = head;
  const { pagesLayer, session } = deps;
  // Other copies of w:tblHeader (CT_OnOff, ECMA-376 Part 1 §17.4.49) can survive.
  const copies = Array.from(
    paragraphElements(pagesLayer, paragraphId, '.docx-paragraph-fragment')
  ).filter((node) => node.getAttribute('data-paragraph-id') === paragraphId);
  const fragment =
    copies.length === 1
      ? copies[0]
      : copies.find((node) => node.contains(native?.anchorNode ?? null));
  // Keep the edit inside the original story. ECMA-376 Part 1 defines w:hdr and
  // w:ftr (CT_HdrFtr, §§17.10.4, 17.10.3), w:footnote and w:endnote (CT_FtnEdn,
  // §§17.11.10, 17.11.2), and txbxContent (CT_TxbxContent, §20.4.2.38).
  const storySelector =
    '.docx-page-content, [data-docx-hf], .docx-note, .docx-drawing-textbox-content';
  const story = fragment?.closest(storySelector);
  if (!fragment || !story) return null;
  // When the document starts with a single empty w:p, WebKit can also remove
  // the body container. Its original page can still hold the committed text.
  const bodyPage = story.matches('.docx-page-content') ? story.closest('.docx-page') : null;
  // Follow each revision. A deletion followed by new typing can produce the same
  // text as a single deletion, but the new characters were never selected.
  let previous = partOfNodeId(session, paragraphId);
  let tokens: Token[] | undefined;
  const stop = base.text.length
    ? session.subscribe(() => {
        const next = partOfNodeId(session, paragraphId);
        if (!previous || !next || findNode(previous, paragraphId) === findNode(next, paragraphId))
          return;
        const prior = tokens ?? compositionTokens(previous, paragraphId, base.text);
        tokens = compositionTokens(next, paragraphId, paragraphTextOf(next, paragraphId) ?? '');
        carrySelection(prior, tokens);
        previous = next;
      })
    : undefined;

  const recover = (text: string, selection: Selection | null, land: () => boolean) => {
    const node = selection?.anchorNode;
    if (!node || pagesLayer.contains(fragment)) return;
    const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
    if (!element) return;
    if (pagesLayer.contains(story)) {
      if (element.closest(storySelector) !== story) return;
    } else if (
      !bodyPage ||
      !pagesLayer.contains(bodyPage) ||
      element.closest('.docx-page') !== bodyPage ||
      element.closest(storySelector)
    ) {
      return;
    }
    if (story.contains(element.closest('[data-paragraph-id]'))) return;

    land();
    const changed = session.packageRevision() !== base.revision;
    if (changed) deps.flushToPaint();
    const target = deps.selection();
    if (target.anchor.paragraphId !== paragraphId || target.head.paragraphId !== paragraphId)
      return;
    if (!changed && !selectionsEqual(initial, target)) return;
    session.beginComposition(deps.storyScope());
    const from = Math.min(target.anchor.offset, target.head.offset);
    const to = Math.max(target.anchor.offset, target.head.offset);
    // A peer can insert the same letters at either edge. The mapped selection
    // identifies the original copy when a text comparison alone cannot.
    if (tokens && (from > 0 || to < (tokens.at(-1)?.end ?? 0))) {
      const selected = tokens.filter((token) => token.selected).map((token) => ({ ...token }));
      tokens = tokens.filter((token) => token.start >= from && token.end <= to);
      carrySelection(selected, tokens);
    }
    if (from === to || !tokens || (tokens.length > 0 && tokens.every((token) => token.selected))) {
      deps.replaceSelectionWith?.(text);
    } else {
      const ranges: Range[] = [];
      for (const { start, end, selected } of tokens) {
        if (!selected) continue;
        const last = ranges.at(-1);
        if (last?.end === start) last.end = end;
        else ranges.push({ start, end });
      }
      // Keep a complete peer replacement together when it shares letters with
      // the original selection. No surviving character identifies a new start.
      replaceRetainedText(deps, paragraphId, ranges.length ? from : 0, ranges, text);
    }
    deps.discardPaint?.();
  };
  return { recover, stop };
}

type Range = { start: number; end: number };
type Token = Range & { key: string; selected: boolean };

// A pure insertion retains the original sequence. A pure deletion retains the
// current one. Keep an ambiguous replacement intact, even if it shares letters.
function carrySelection(prior: Token[], next: Token[]): void {
  const deleting = prior.length > next.length;
  const [shorter, longer] = deleting ? [next, prior] : [prior, next];
  for (const token of next) token.selected = false;
  let matched = 0;
  for (const token of longer) {
    const other = shorter[matched];
    if (!other) break;
    if (token.key !== other.key) continue;
    if (deleting) other.selected = token.selected;
    else token.selected = other.selected;
    matched++;
  }
  if (matched !== shorter.length) for (const token of next) token.selected = false;
}

function replaceRetainedText(
  deps: SurfaceSelectionSyncDeps,
  paragraphId: string,
  from: number,
  ranges: Range[],
  text: string
): void {
  const first = ranges[0];
  const offset =
    first?.start === from ? (deps.replacementOffset?.(paragraphId, from, first.end) ?? from) : from;
  // Delete from right to left so earlier offsets stay valid. One transaction makes
  // undo restore only this author's changes.
  const ops: TreeDocOp[] = ranges
    .reverse()
    .map(({ start, end }) => ({ op: 'deleteText', paragraphId, start, end }));
  ops.push({ op: 'insertText', paragraphId, offset, text });
  const ordered = deps.orderReplacement?.(paragraphId, ops) ?? ops;
  deps.commit(() => {
    const result = deps.applyOps(ordered, deps.selectionMark(), deps.storyScope());
    if (result.committed)
      deps.setSelection(collapsedAt({ paragraphId, offset: offset + text.length }));
    return result;
  });
}

// Shared text can assign an existing character's identity to an equal inserted
// character. Match the revision too, so another author's w:ins or w:del survives
// (CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.18 and §17.13.5.14).
function compositionTokens(part: OoxmlPart, paragraphId: string, text: string): Token[] {
  const paragraph = findNode(part, paragraphId);
  if (paragraph?.kind !== 'paragraph') return [];
  const tokens: Token[] = [];
  let at = 0;
  for (const segment of segmentsOf(paragraph)) {
    if (segment.start !== at || segment.end > text.length) return [];
    let revision = '';
    for (
      let node = parentNodeOf(part, segment.runId);
      node && node !== paragraph;
      node = parentNodeOf(part, node.id)
    ) {
      if (!isContentRevisionKind(node.kind)) continue;
      const address = addressOf(node);
      revision = address ? revisionGroupKey(address, node.localName) : node.id;
      break;
    }
    // A w:tab (CT_Empty, ECMA-376 Part 1 §17.3.3.32) is one model character.
    for (const character of text.slice(segment.start, segment.end)) {
      const key = character + segment.node.kind + ':' + revision;
      tokens.push({ key, start: at, end: at + character.length, selected: true });
      at += character.length;
    }
  }
  return at === text.length ? tokens : [];
}
