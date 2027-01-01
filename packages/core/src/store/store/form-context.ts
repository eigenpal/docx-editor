// Sources and targets for automatic form updates must remain outside
// revisions, hidden containers and the result of another field.
import {
  NO_HIDING_STYLES,
  referencesHidingStyle,
  type HidingStyles,
} from '../package/hiding-styles.ts';
import { parentNodeOf } from '../package/ooxml-edit.ts';
import { WML_NAMESPACE_URI as W } from '../package/ooxml-shared.ts';
import type { OoxmlPart, OoxmlNode, OoxmlElement } from '../package/ooxml-tree.ts';
import { settingsAttributeValue as attr } from '../package/settings-onoff.ts';
import { inComplexField } from './cross-paragraph-field.ts';

// Copying only text must never reveal hidden or revised runs. Check
// w:vanish, w:webHidden and w:specVanish (CT_OnOff, §§17.3.2.41,
// 17.3.2.44, 17.3.2.36), w:pPrChange (CT_PPrChange, §17.13.5.29)
// and w:rPrChange (CT_RPrChange, §17.13.5.31), including nested marks.
// A control can also sit under w:del, w:ins, w:moveFrom or w:moveTo
// (CT_RunTrackChange, §§17.13.5.14, 17.13.5.18, 17.13.5.22, 17.13.5.25).
// w:trPr/w:del and w:ins (CT_TrackChange, §§17.13.5.12, 17.13.5.17)
// apply through the row. So do w:cellDel, w:cellIns (CT_TrackChange,
// §§17.13.5.1, 17.13.5.2) and w:cellMerge (CT_CellMergeTrackChange,
// §17.13.5.3) through the cell. Keep w:tblPrChange (CT_TblPrChange,
// §17.13.5.34), w:tblPrExChange (CT_TblPrExChange, §17.13.5.35),
// w:tcPrChange (CT_TcPrChange, §17.13.5.36) and w:trPrChange
// (CT_TrPrChange, §17.13.5.37) intact.
const revisions = new Set([
  'del',
  'ins',
  'moveFrom',
  'moveTo',
  'cellDel',
  'cellIns',
  'cellMerge',
  'tblPrChange',
  'tblPrExChange',
  'tcPrChange',
  'trPrChange',
  'rPrChange',
  'pPrChange',
]);

export function visibleProperties(root: OoxmlElement, hiding: HidingStyles = NO_HIDING_STYLES) {
  let visited = 0;
  function visible(node: OoxmlNode, depth: number): boolean {
    if (++visited > 4096 || depth > 5) return false;
    if (node.kind === 'textValue') return !node.value.trim();
    if (
      node.namespaceUri !== W ||
      ['vanish', 'webHidden', 'specVanish', 'hidden'].includes(node.localName) ||
      revisions.has(node.localName)
    )
      return false;
    if (
      (node.localName === 'rStyle' || node.localName === 'pStyle') &&
      referencesHidingStyle(node, hiding)
    )
      return false;
    // w:tblStyle (CT_String, §17.4.62) can hide every run in the table.
    if (node.localName === 'tblStyle' && hiding.ids.has((attr(node, 'val') ?? '').toLowerCase()))
      return false;
    // A continuation cell has no independent text box. w:vMerge
    // (CT_VMerge, §17.4.84), w:hidden (CT_OnOff, §17.4.20).
    if (
      (node.localName === 'vMerge' || node.localName === 'hMerge') &&
      attr(node, 'val') !== 'restart'
    )
      return false;
    return node.children.every((item) => visible(item, depth + 1));
  }
  return visible(root, 0);
}

const containers = new Set([
  'document',
  'body',
  'p',
  'r',
  'tbl',
  'tr',
  'tc',
  'hdr',
  'ftr',
  'footnotes',
  'footnote',
  'endnotes',
  'endnote',
  'sdt',
  'sdtContent',
  'hyperlink',
]);
const properties = new Set(['pPr', 'rPr', 'tblPr', 'trPr', 'tcPr', 'tblPrEx']);

/** Inspect enclosing formatting once for a prompt or field. A formula
 * uses table coordinates only in a cell (§17.16.3.5). */
export function formContextReader(mode: 'prompt' | 'calculation', hiding: HidingStyles) {
  // A row, cell, or paragraph can contain many fields. Check its
  // properties once per operation, even when the answer is no.
  const allowed = new WeakMap<OoxmlElement, boolean>();
  function visible(parent: OoxmlElement) {
    const checked = allowed.get(parent);
    if (checked !== undefined) return checked;
    const ok = parent.children.every(
      (props) =>
        props.kind === 'textValue' ||
        !properties.has(props.localName) ||
        visibleProperties(props, hiding)
    );
    allowed.set(parent, ok);
    return ok;
  }
  return (part: OoxmlPart, id: string): 'table' | 'story' | null => {
    let context: 'table' | 'story' = 'story';
    let cursor = id;
    for (let depth = 0; depth < 96; depth++) {
      const parent = parentNodeOf(part, cursor);
      if (!parent || parent.namespaceUri !== W || !containers.has(parent.localName)) return null;
      if (parent.localName === 'sdt' && mode === 'prompt') return null;
      if (parent.localName === 'tc') context = 'table';
      // w:fldChar (CT_FldChar, §17.16.18) can start several paragraphs
      // earlier. Even a simple formula there can be part of a locked result.
      if (parent.kind === 'paragraph' && inComplexField(part, parent, id)) return null;
      if (['p', 'r', 'tbl', 'tr', 'tc'].includes(parent.localName) && !visible(parent)) return null;
      if (parent === part.root) return context;
      cursor = parent.id;
    }
    return null;
  };
}
