// Copy a proven plain w:body (CT_Body, ECMA-376 Part 1 §17.2.2) before
// pagination has reached the selection head. This is only for the shape
// accepted by wholeBodyRemoval. Anything that can depend on where text
// lands, or hide text, needs the full display projection.
import { visibleHyphenText } from '../store/package/hyphen-text.ts';
import { fldCharType, instrTextValue } from '../store/package/field-nodes.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { MAX_FIELD_INSTRUCTION_CHARS } from './field-instruction.ts';
import { piecesOfParagraphForDisplay } from './field-projection-display.ts';
import { parseRefInstruction, plainRefSpec } from './field-ref-parse.ts';
import { resolveStoryRefFields } from './field-ref.ts';
import { modelTextOfRunChild } from './field-run-text.ts';
import type { LayoutSession } from './layout-session.ts';
import { sessionListItems } from './list-resolve.ts';
import { walkStoryParagraphs } from './story-paragraph-walk.ts';
import { storyBlocks } from './story-roots.ts';

// w:vanish (CT_OnOff, §17.3.2.41) may come from a style or from a run.
// w:specVanish (CT_OnOff, §17.3.2.36) can hide a paragraph mark.
// A revised paragraph mark can join lines in the selected review view.
// w:del, w:ins, w:moveFrom, w:moveTo (CT_TrackChange, §§17.13.5.15,
// 17.13.5.20, 17.13.5.21, 17.13.5.26) need the settled projection.
function needsProjection(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  switch (node.localName) {
    case 'vanish':
    case 'specVanish':
    case 'del':
    case 'ins':
    case 'moveFrom':
    case 'moveTo':
      return true;
    default:
      return node.children.some(needsProjection);
  }
}

// Only plain REF (§17.16.5.51) is independent of page placement. Join
// w:instrText (CT_Text, §17.16.23) across runs between w:fldChar
// (CT_FldChar, §17.16.18) markers. Reject nesting and unbalanced markers.
function plainReferences(paragraph: OoxmlElement): boolean {
  let code: string | null = null;
  let result = false;
  for (const run of paragraph.children) {
    if (run.kind !== 'run') continue;
    for (const child of run.children) {
      // Field display pieces include optional hyphens as U+00AD. The
      // complete reader distinguishes w:softHyphen (CT_Empty, §17.3.3.29)
      // from a literal character in w:t (CT_Text, §17.3.3.31).
      if (child.localName === 'softHyphen') return false;
      if (child.kind === 'instrText') {
        if (code === null || result) return false;
        code += instrTextValue(child);
        if (code.length > MAX_FIELD_INSTRUCTION_CHARS) return false;
      } else if (child.kind === 'fldChar') {
        const type = fldCharType(child);
        if (type === 'begin' && code === null) code = '';
        else if (type === 'separate' && code !== null && !result) result = true;
        else if (type === 'end' && code !== null && result) {
          const ref = parseRefInstruction(code);
          if (!ref || !plainRefSpec(ref)) return false;
          code = null;
          result = false;
        } else return false;
      }
    }
  }
  return code === null;
}

export function openingCopyText(
  part: OoxmlPart,
  styles: OoxmlPart | undefined,
  session: LayoutSession
) {
  if (styles && needsProjection(styles.root)) return null;
  const blocks = storyBlocks(part);
  // A continuation w:tc (CT_Tc, §17.4.65) under w:vMerge (CT_VMerge,
  // §17.4.84) contributes no paragraphs to the displayed story.
  const paragraphs = walkStoryParagraphs(blocks, 1, true);
  const paragraphIds: string[] = [];
  const lines: string[] = [];
  let refs: ReturnType<typeof resolveStoryRefFields> | undefined;
  for (const paragraph of paragraphs) {
    let text = '';
    let field = false;
    for (const run of paragraph.children) {
      if (run.kind === 'paragraphProperties' && needsProjection(run)) return null;
      if (run.kind !== 'run') continue;
      for (const child of run.children) {
        if (child.kind === 'runProperties') {
          if (needsProjection(child)) return null;
        } else if (child.kind === 'fldChar' || child.kind === 'instrText') field = true;
        // Copy the display text for w:noBreakHyphen and w:softHyphen
        // (CT_Empty, ECMA-376 Part 1 §§17.3.3.18, 17.3.3.29).
        else text += visibleHyphenText(child) ?? modelTextOfRunChild(child);
      }
    }
    if (field) {
      if (!plainReferences(paragraph)) return null;
      if (refs === undefined) refs = resolveStoryRefFields(blocks, sessionListItems(session));
      text = piecesOfParagraphForDisplay({
        paragraph,
        refFields: refs ?? undefined,
        tocLinkStyleRanges: undefined,
      })
        .map((piece) => piece.text)
        .join('');
    }
    paragraphIds.push(paragraph.id);
    lines.push(text);
  }
  return { paragraphIds, text: lines.join('\n') };
}
