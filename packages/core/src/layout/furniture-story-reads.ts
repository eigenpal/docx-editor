// What a header or footer story keeps from the document that it came from.
//
// A story (w:hdr or w:ftr, CT_HdrFtr, ECMA-376 Part 1, 17.10.4 and 17.10.3) is laid out again
// for each page that shows PAGE, NUMPAGES or STYLEREF (17.16.5.44, 17.16.5.42, 17.16.5.59). It
// can do so long after its first layout, also for a page that an application kept after the
// editor closed. So a story keeps only what those layouts read. A function made inside the
// furniture source would keep the source's view, and with it the session and the whole document.
//
// Every function here is made at module level for that reason. Do not move one into a factory
// that holds a view.

import type { OoxmlNode, OoxmlPart } from '@docx-editor.dev/core/store';
import type { InlineDrawingLayoutContext } from './drawing-layout.ts';
import { FOOTPRINT_RESOURCE } from './drawing-resource-keys.ts';
import type { HeaderFooterStoryLayout } from './hf-layout.ts';
import { drawingAtomIdentities } from './inline-drawing-source.ts';
import type { NumberingIndex } from './numbering-index.ts';

type TokenForPart = (partName: string, paragraph: OoxmlNode) => string;

/** The drawing inputs of one story. */
export interface StoryDrawingReads {
  readonly layout?: InlineDrawingLayoutContext;
  readonly tokenForParagraph?: (paragraph: OoxmlNode) => string;
}

/** The context of a part without drawings, one for each context it stands for. */
const drawingFreeContexts = new WeakMap<InlineDrawingLayoutContext, InlineDrawingLayoutContext>();

function drawingFreeContext(live: InlineDrawingLayoutContext): InlineDrawingLayoutContext {
  const known = drawingFreeContexts.get(live);
  if (known) return known;
  const context: InlineDrawingLayoutContext = Object.freeze({
    ownerPartName: live.ownerPartName,
    projectionForAtom: noProjection,
    project: noProjection,
    resourceOf: footprintOnly,
  });
  drawingFreeContexts.set(live, context);
  return context;
}

const noProjection = (): null => null;
const footprintOnly = () => FOOTPRINT_RESOURCE;

function firstParagraph(node: OoxmlNode): OoxmlNode | undefined {
  if (node.kind === 'textValue') return undefined;
  if (node.kind === 'paragraph') return node;
  for (const child of node.children) {
    const found = firstParagraph(child);
    if (found) return found;
  }
  return undefined;
}

const constantToken = (token: string) => (): string => token;

const tokenOfPart =
  (tokenForPart: TokenForPart, partName: string) =>
  (paragraph: OoxmlNode): string =>
    tokenForPart(partName, paragraph);

/**
 * The drawing inputs of a story of `part`.
 *
 * A part without drawings needs none of the document's picture state, so its story keeps an empty
 * context and the one token that all its paragraphs have. The furniture source lays a new story
 * out when its drawing token moves, so that token holds for the life of the story.
 *
 * A story with a drawing keeps the live context, because a picture can settle after the story is
 * laid out. So does every story of a document with picture bullets (w:numPicBullet, 17.9.20),
 * whose pictures come from the same context.
 */
export function storyDrawingReads(
  part: OoxmlPart,
  numbering: NumberingIndex | undefined,
  live: InlineDrawingLayoutContext | undefined,
  tokenForPart: TokenForPart | undefined
): StoryDrawingReads {
  const free = !numbering?.pictureBullets && drawingAtomIdentities(part)?.size === 0;
  const paragraph = free && tokenForPart ? firstParagraph(part.root) : undefined;
  return {
    ...(live ? { layout: free ? drawingFreeContext(live) : live } : {}),
    ...(tokenForPart
      ? {
          tokenForParagraph: free
            ? constantToken(paragraph ? tokenForPart(part.name, paragraph) : '')
            : tokenOfPart(tokenForPart, part.name),
        }
      : {}),
  };
}

type Stamps = WeakMap<
  object,
  WeakMap<HeaderFooterStoryLayout, Map<string, HeaderFooterStoryLayout>>
>;

/**
 * The story as the occurrence `rId` of its part, the same object for the same three values.
 *
 * Occurrence identity belongs on a cheap wrapper, but that wrapper must itself stay stable:
 * header/footer list and drawing-resource tokens are memoized by story object identity on the
 * editor keystroke path. Partition by the immutable main-relationship snapshot: body-only
 * package shells reuse it, while a relationship edit gets a new weak owner. A long-lived source
 * therefore retains neither every body snapshot nor every historical rId.
 */
export function stampStoryRId(
  stamps: Stamps,
  occurrenceOwner: object,
  story: HeaderFooterStoryLayout,
  rId: string
): HeaderFooterStoryLayout {
  if (story.rId === rId) return story;
  let byStory = stamps.get(occurrenceOwner);
  if (!byStory) {
    byStory = new WeakMap();
    stamps.set(occurrenceOwner, byStory);
  }
  let byRId = byStory.get(story);
  const cached = byRId?.get(rId);
  if (cached) return cached;
  const stamped: HeaderFooterStoryLayout = {
    ...story,
    rId,
    // Capture the relationship snapshot whose exact occurrence identity this wrapper represents.
    // A live view may move before final page-field projection; filing that projection under a
    // newer owner would both lie about identity and reintroduce historical retention.
    withPageContext: (context) =>
      stampStoryRId(stamps, occurrenceOwner, story.withPageContext(context), rId),
  };
  if (!byRId) {
    byRId = new Map();
    byStory.set(story, byRId);
  }
  byRId.set(rId, stamped);
  return stamped;
}
