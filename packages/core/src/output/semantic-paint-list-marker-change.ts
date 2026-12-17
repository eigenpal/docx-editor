// The two numbers of a list marker that tracked changes move (`ListMarkerRecord.change`).
//
// The Original number is struck and the Proposed number is underlined.
// A side whose paragraph mark carries the revision itself, such as the number of a deleted
// list paragraph, takes that revision's author like the text beside it. A number that only
// moved because other paragraphs did has no author: colored by author, it keeps its own color.

import { paragraphIsRtl } from '../layout/rtl-paragraph.ts';
import type { RevisionAttribution } from '../layout/revision-projection.ts';
import type { ListMarkerChangeRecord } from '../layout/list-view-number.ts';
import type { ParagraphFragmentRecord } from '../layout/semantic-records.ts';
import { paintRevisionMarkup } from './revision-markup-paint.ts';
import { revisionPresentationOf } from './revision-presentation.ts';
import { setFurnitureText } from './semantic-paint-furniture-text.ts';
import type { PaintContext } from './semantic-paint.ts';

type ChangeSide = keyof ListMarkerChangeRecord;

const SIDES: readonly ChangeSide[] = ['removed', 'added'];

/** What an unattributed side presents as: the kind alone, with no author or id. */
const KIND_ONLY: Readonly<Record<ChangeSide, RevisionAttribution>> = {
  removed: { kind: 'delete', id: '', author: '', nodeId: '' },
  added: { kind: 'insert', id: '', author: '', nodeId: '' },
};

/** The paragraph mark's own revision a side shows: a removal for `removed`, else an insertion. */
export function listMarkerSideRevision(
  side: ChangeSide,
  markRevisions: readonly RevisionAttribution[] | undefined
): RevisionAttribution | undefined {
  return markRevisions?.find((revision) =>
    side === 'removed'
      ? revision.kind === 'delete' || revision.kind === 'moveFrom'
      : revision.kind === 'insert' || revision.kind === 'moveTo'
  );
}

/**
 * Paint the sides of `fragment`'s changed marker into `host`, in logical order. Each side is a
 * bidi isolate, so in a right-to-left paragraph the first side shows on the right, as layout
 * placed it, and a period stays with its own number.
 */
export function paintListMarkerChange(
  document: Document,
  host: HTMLElement,
  fragment: ParagraphFragmentRecord,
  ctx: PaintContext,
  textAsAttribute: boolean | undefined
): void {
  const change = fragment.marker!.change!;
  const direction = paragraphIsRtl(fragment.props) ? 'rtl' : 'ltr';
  if (direction === 'rtl') host.dir = direction;
  for (const side of SIDES) {
    const text = change[side];
    if (text === undefined) continue;
    const element = document.createElement('span');
    element.dir = direction;
    element.dataset.docxMarkerChange = side;
    setFurnitureText(element, text, textAsAttribute);
    // The marker carries the mark's revisions: a paragraph that spans pages holds them on its
    // last fragment, and its marker on the first.
    const revisions = fragment.marker!.markRevisions ?? fragment.markRevisions;
    paintSide(element, side, listMarkerSideRevision(side, revisions), ctx);
    host.append(element);
  }
}

function paintSide(
  element: HTMLElement,
  side: ChangeSide,
  own: RevisionAttribution | undefined,
  ctx: PaintContext
): void {
  const colors = ctx.revisionStyles;
  const markup = ctx.revisionMarkup;
  const presentation = revisionPresentationOf(
    [own ?? KIND_ONLY[side]],
    colors?.authorSlots,
    colors?.styles
  )!;
  const kind = presentation.attribution.kind;
  const authorStyle = own ? colors?.styles.get(own.author) : undefined;
  // The rules of the text spans. A host that colors changes by kind colors these by kind too.
  const kindColors = markup
    ? ctx.revisionKindColors || colors?.others === 'kind'
    : colors?.others !== 'author';
  // A number that only moved has no author, so colored by author it keeps its own color.
  const authorColor = own ? presentation.authorColor : 'currentColor';
  const color = authorStyle?.color !== undefined || !kindColors ? authorColor : presentation.color;
  if (markup) {
    const fixed = !own || kindColors || authorStyle?.color !== undefined;
    paintRevisionMarkup(
      element,
      markup,
      kind,
      authorColor,
      fixed ? color : undefined,
      own ? authorStyle?.background : 'transparent'
    );
    return;
  }
  element.style.color = color;
  element.style.textDecorationLine = presentation.line!;
  element.style.textDecorationColor = color;
  if (kind === 'insert') {
    element.style.textDecorationStyle = 'var(--doc-revision-insertion-decoration-style)';
    element.style.textDecorationThickness = 'var(--doc-revision-insertion-decoration-thickness)';
    element.style.textUnderlineOffset = 'var(--doc-revision-insertion-underline-offset)';
  } else {
    element.style.textDecorationStyle = presentation.decorationStyle;
  }
}
