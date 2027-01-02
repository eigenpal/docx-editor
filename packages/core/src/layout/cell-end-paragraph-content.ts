import type { OoxmlElement, OoxmlNode } from '@docx-editor.dev/core/store';
import { isFldChar, legacyFormFieldDataOf } from '../store/package/field-nodes.ts';
import { piecesOfParagraph } from './field-projection.ts';
import { propertiesOfRunContainer } from './field-run-text.ts';
import { revisionsAreDeletion } from './revision-projection.ts';
import { styleToggleIsOn } from './style-toggles.ts';
import {
  cascadeParagraphFormatting,
  cascadeRunProperties,
  type StyleCascadeTable,
} from './style-cascade.ts';

const memos = new WeakMap<OoxmlElement, { styles?: StyleCascadeTable; shown: boolean }>();

/** Whether a run default or a style of each table states `w:vanish`, on or off. */
const vanishingStyles = new WeakMap<StyleCascadeTable, boolean>();

/**
 * Can a style hide a run? Almost no document has a style with `w:vanish` (CT_OnOff, ECMA-376
 * Part 1, 17.3.2.41). Without one, only the run's own properties can hide its text, and no
 * style has to be resolved for the answer.
 */
function stylesStateVanish(styles: StyleCascadeTable): boolean {
  const known = vanishingStyles.get(styles);
  if (known !== undefined) return known;
  let states = styles.docDefaultsRun.some(isVanish);
  for (const style of styles.styles.values()) states ||= style.runProperties.some(isVanish);
  vanishingStyles.set(styles, states);
  return states;
}

const isVanish = (entry: { readonly localName: string }): boolean => entry.localName === 'vanish';

/** Wrappers whose runs the default display does not lay out: deletions and move sources. */
const REMOVED_WRAPPERS = new Set(['del', 'moveFrom']);

/** Run children that put something on the line. */
const LINE_CONTENT = new Set(['t', 'tab', 'ptab', 'sym', 'drawing', 'pict', 'object']);

/**
 * Does the run begin a legacy checkbox field: `w:fldChar` (CT_FldChar, ECMA-376 Part 1,
 * 17.16.18) with `w:ffData` (CT_FFData, 17.16.17) that holds `w:checkBox` (CT_FFCheckBox,
 * 17.16.7)? The field can still be hidden or incomplete, or carry another instruction.
 */
const beginsCheckbox = (run: OoxmlElement): boolean =>
  run.children.some(
    (child) => isFldChar(child, 'begin') && legacyFormFieldDataOf(child)?.kind === 'checkbox'
  );

/**
 * Does the paragraph hold a run that lays out? A `w:vanish` run and deleted text lay out
 * nothing, so a paragraph holding only those is as empty as a bare mark. A `FORMCHECKBOX`
 * field (17.16.5.20) draws its box without any run text, so the field projection decides
 * whether one shows. Both walks are bounded, and the answer is memoized by node identity, so
 * each tree revision asks it once per paragraph.
 */
export function hasShownRunContent(paragraph: OoxmlElement, styles?: StyleCascadeTable): boolean {
  const cached = memos.get(paragraph);
  if (cached && cached.styles === styles) return cached.shown;
  let inherited: ReturnType<typeof cascadeParagraphFormatting>['runProperties'] | undefined;
  const inheritedProperties = () => {
    if (!inherited) {
      const pPr = paragraph.children.find((child) => child.kind === 'paragraphProperties');
      inherited = styles ? cascadeParagraphFormatting(styles, pPr).runProperties : [];
    }
    return inherited;
  };
  let count = 0;
  let checkboxes = 0;
  const visit = (node: OoxmlNode, depth: number): boolean => {
    // Past the bound the answer is "content", which is the answer before this check existed.
    if (++count > 10000 || depth > 64) return true;
    if (node.kind === 'textValue' || node.kind === 'paragraphProperties') return false;
    if (REMOVED_WRAPPERS.has(node.localName)) return false;
    if (node.kind === 'run') {
      if (!node.children.some((child) => LINE_CONTENT.has(child.localName))) {
        if (beginsCheckbox(node)) checkboxes++;
        return false;
      }
      const own = node.children.find((child) => child.kind === 'runProperties');
      if (!(styles && stylesStateVanish(styles)) && !own?.children.some(isVanish)) return true;
      const direct = propertiesOfRunContainer(own);
      // Only w:vanish (CT_OnOff, ECMA-376 Part 1, 17.3.2.41) hides run
      // text. Apply the toggle cascade (§17.7.3) once there is text to hide.
      const props = cascadeRunProperties(inheritedProperties(), direct, styles);
      for (let i = props.length - 1; i >= 0; i--) {
        if (props[i]!.localName === 'vanish') return !styleToggleIsOn(props[i]!);
      }
      return true;
    }
    for (const child of node.children) if (visit(child, depth + 1)) return true;
    return false;
  };
  // The projection emits a checkbox piece only for a complete field that is not hidden. It also
  // shows deleted fields, which take no more room here than deleted text.
  const shown =
    visit(paragraph, 0) ||
    (checkboxes > 0 &&
      piecesOfParagraph(paragraph, inheritedProperties(), undefined, (base, direct) =>
        cascadeRunProperties(base, direct, styles)
      ).some(
        (piece) =>
          piece.fieldAtom?.formControl?.kind === 'checkbox' &&
          !revisionsAreDeletion(piece.revisions ?? [])
      ));
  memos.set(paragraph, { styles, shown });
  return shown;
}
