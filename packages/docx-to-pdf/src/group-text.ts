/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import {
  paragraphFragmentsOfBlocks,
  type GroupTextboxStoryRecord,
  type LayoutBox,
  type ParagraphFragmentRecord,
  type SemanticDrawingVisit,
  type TextboxStoryLayout,
} from '@docx-editor.dev/core/layout';
import { rect } from './context.ts';
import { turnAbout } from './textbox-shape.ts';

type GroupOwner = SemanticDrawingVisit['drawing'];
type MemberStory = GroupTextboxStoryRecord['story'];

const membersByOwner = new WeakMap<object, Map<ParagraphFragmentRecord, MemberStory>>();

/**
 * The member story a paragraph of a group drawing belongs to, or null when the drawing is no
 * group or the paragraph is in none of its members. Span buffers key on it, so each member's
 * text is emitted with that member's own clip and turn.
 */
export function groupMemberStoryOf(
  owner: object,
  paragraph: ParagraphFragmentRecord | null | undefined
): MemberStory | null {
  if (!paragraph) return null;
  const members = (owner as Partial<GroupOwner>).groupTextboxStories;
  if (!members) return null;
  let index = membersByOwner.get(owner);
  if (!index) {
    index = new Map();
    for (const member of members) {
      for (const fragment of paragraphFragmentsOfBlocks(member.story.fragments, true)) {
        index.set(fragment, member.story);
      }
    }
    membersByOwner.set(owner, index);
  }
  return index.get(paragraph) ?? null;
}

/**
 * The clip of a text box's content, for a box at `x`/`y` in page coordinates. It opens above the
 * content box by the rise of the pictures that the anchor left over it.
 */
export function textContentClip(story: TextboxStoryLayout, x: number, y: number): LayoutBox {
  const rise = story.contentRise ?? 0;
  return {
    x: x + story.contentOffset.x,
    y: y + story.contentOffset.y - rise,
    width: story.contentWidth,
    height: Math.max(0, story.contentHeight) + rise,
  };
}

/**
 * The commands that open one member's clip: its turn about the member box center, when it
 * has one, then its content box. `x`/`y` are the member box origin in page coordinates; the
 * caller closes the clip with `Q`.
 */
export function openMemberClip(
  member: GroupTextboxStoryRecord,
  x: number,
  y: number,
  pageHeight: number
): string[] {
  const out = ['q'];
  const turn = member.rotationDegrees;
  if (turn !== 0 && Number.isFinite(turn))
    out.push(turnAbout(x + member.box.width / 2, y + member.box.height / 2, turn, pageHeight));
  const story = member.story;
  out.push(`${rect(textContentClip(story, x, y), 0, 0, pageHeight)} W n`);
  return out;
}
