// A layout pass that can prove it publishes no content control, without reading its pages.
//
// A content control is a w:sdt element (CT_SdtBlock, ECMA-376 Part 1 §17.5.2.29, and its
// row, cell and inline forms, §17.5.2.30 to §17.5.2.32). It can live in the body or in a
// header or footer part (w:hdr and w:ftr, CT_HdrFtr, §17.10.4 and §17.10.3). A section
// selects those parts through w:headerReference and w:footerReference (CT_HdrFtrRef,
// §17.10.5 and §17.10.2).
//
// The boundary pass derives the drawn header and footer parts from the pages, and it checks
// each page for a control list that an earlier pass left. Both are reads of every page, on
// every pass. A typing pass in a long document without controls paid them on every key.
//
// The proof reads the retained layout before the next pass starts:
//
// 1. The session's retained layout published no control. Its token was empty, so every part
//    its pages drew was free of controls, and the pass removed each page's control list.
// 2. The body part holds no control.
// 3. Every header and footer story in the layout options holds no control.
//
// A page of the next pass is either carried from the retained layout, or laid out again
// from the options' furniture. Condition 1 covers the carried pages and condition 3 the new
// ones. Condition 2 covers the body. Any control in any of them fails the proof, and the
// pass takes the full boundary walk, which then decides the next pass's proof.

import type { OoxmlPart } from '@docx-editor.dev/core/store';
import { contentControlContextToken } from './content-control-context-token.ts';
import type { LayoutSession } from './layout-session.ts';
import type { PageFurniture } from './page-furniture-insets.ts';
import type { SemanticLayout } from './semantic-records.ts';

/** The layout inputs the proof reads: the session and the furniture it lays out from. */
interface ControlPassInputs {
  readonly session?: LayoutSession;
  readonly furniture?: PageFurniture;
  readonly sectionFurniture?: readonly (PageFurniture | undefined)[];
}

export interface PassControls {
  readonly token: string;
  readonly empty: boolean;
}

/** Check the retained layout before a body pass can replace it. */
export function controlsForPass(part: OoxmlPart, inputs: ControlPassInputs): PassControls {
  // Publish w:sdtPr (CT_SdtPr, ECMA-376 Part 1 §17.5.2.38) over the finished pages.
  // Clearing w:showingPlcHdr (CT_OnOff, §17.5.2.39) updates that boundary. Only
  // the changed content needs new line breaks. TOC visibility has its own flow keys.
  const token = contentControlContextToken(part);
  return { token, empty: provesNoContentControls(inputs, token) };
}

function furnitureHasNoControl(furniture: PageFurniture | undefined): boolean {
  if (!furniture) return true;
  for (const stories of [furniture.headers, furniture.footers]) {
    for (const story of stories.values()) {
      if (story.part && contentControlContextToken(story.part) !== '') return false;
    }
  }
  return true;
}

/**
 * Whether this pass publishes no content control, proved without reading a page.
 *
 * `bodyToken` is {@link contentControlContextToken} of the body part. A pass without a
 * session has no retained layout, so it never qualifies.
 */
export function provesNoContentControls(inputs: ControlPassInputs, bodyToken: string): boolean {
  if (bodyToken !== '' || inputs.session?.previous?.controlContextToken !== '') return false;
  if (!furnitureHasNoControl(inputs.furniture)) return false;
  // Linked sections can use the same header and footer set. Check it once in
  // this pass. A later pass may supply a different set for any section.
  const sections = inputs.sectionFurniture;
  if (!sections?.length) return true;
  for (const furniture of sections.length === 1 ? sections : new Set(sections)) {
    if (furniture !== inputs.furniture && !furnitureHasNoControl(furniture)) return false;
  }
  return true;
}

/**
 * `layout` with no content-control metadata. Use it only when every page is known to carry
 * no control list. Keeps `layout` when it already says so.
 */
export function withoutContentControls(layout: SemanticLayout): SemanticLayout {
  if (layout.controlContextToken === '' && (layout.contentControls?.length ?? 0) === 0)
    return layout;
  return { ...layout, contentControls: [], controlContextToken: '' };
}
