import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
} from '../store/package/ooxml-tree.ts';
import { MAX_PART_SCAN_ELEMENTS } from '../store/package/drawing-projection.ts';
import { MAX_XML_DEPTH } from '../store/package/xml-reader.ts';
import { locatePlainFields } from '../store/store/tree-op-field-locate.ts';
import { drawingInputsUnchangedByTextEdit } from './drawing-text-only-change.ts';
import { paragraphMergeGroupOf } from './story-roots.ts';
import { styleSeparatorMembersOf } from './style-separator-group.ts';
import { editableTableParagraph } from './table-ordinary-paragraph.ts';

/**
 * A w:fldChar (CT_FldChar, ECMA-376 Part 1 §17.16.18) FORMTEXT (§17.16.5.22)
 * edit can give the result fresh w:t nodes (CT_Text, §17.3.3.31). Require
 * one existing plain result run. Its properties, field markers, instruction,
 * bookmarks and all other paragraph children must remain the same objects.
 */
function onlyFormResult(before: OoxmlElement, after: OoxmlElement): boolean {
  if (before.children.length !== after.children.length) return false;
  let resultId: string | undefined;
  for (let index = 0; index < before.children.length; index++) {
    const old = before.children[index]!;
    const next = after.children[index]!;
    if (old === next) continue;
    if (
      resultId !== undefined ||
      old.kind !== 'run' ||
      next.kind !== 'run' ||
      old.id !== next.id ||
      old.attributes !== next.attributes ||
      old.namespaceBindings !== next.namespaceBindings ||
      old.prefix !== next.prefix
    )
      return false;
    const properties = old.children.filter((child) => child.kind === 'runProperties');
    const updated = next.children.filter((child) => child.kind === 'runProperties');
    if (properties.length !== updated.length || properties.some((p, i) => p !== updated[i]))
      return false;
    resultId = old.id;
  }
  if (resultId === undefined) return false;
  const plain = (paragraph: OoxmlElement) =>
    locatePlainFields(paragraph, true).some(
      (field) =>
        field.rewritable &&
        field.containerId === paragraph.id &&
        field.resultRunIds.includes(resultId) &&
        field.instruction.length <= 64 &&
        field.instruction.trim().toUpperCase() === 'FORMTEXT'
    );
  return plain(before) && plain(after);
}

export function tableTextStructureUnchanged(before: OoxmlNode, after: OoxmlNode): boolean {
  // A w:ins or w:del (CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.18
  // and §17.13.5.14) can split the text of a numbered paragraph. The
  // identical w:pPr retains w:numPr (CT_NumPr, §17.3.1.19). Rebuild the
  // cell content and resolve its list again. Only the structure can carry.
  return inspectTableEdit(before, after, true) !== null;
}

// Only existing w:t values (CT_Text, §17.3.3.31) in a paragraph with
// w:sdt (CT_SdtRun, §17.5.2.31). The w:sdtContent (CT_SdtContentRun,
// §17.5.2.36) must contain plain runs. Replacing a placeholder changes
// w:sdtPr (CT_SdtPr, §17.5.2.38) and needs a fresh layout. Preserve
// w:sdtEndPr (CT_SdtEndPr, §17.5.2.37) by identity too.
export function inlineControlParagraph(next: OoxmlNode, old = next): boolean {
  if (
    next.kind !== 'paragraph' ||
    old.kind !== 'paragraph' ||
    paragraphMergeGroupOf(next) ||
    styleSeparatorMembersOf(next) ||
    paragraphMergeGroupOf(old) ||
    styleSeparatorMembersOf(old) ||
    (old !== next && !drawingInputsUnchangedByTextEdit(old, next))
  )
    return false;
  const run = (item: OoxmlNode, before: OoxmlNode) =>
    item.kind === 'run' &&
    before.kind === 'run' &&
    item.children.every(
      (c, j) => c.kind === 'text' || (c.kind === 'runProperties' && c === before.children[j])
    );
  let found = false;
  for (let i = 0; i < next.children.length; i++) {
    const item = next.children[i]!,
      before = old.children[i]!;
    if (item === before && item.kind === 'paragraphProperties') continue;
    if (run(item, before)) continue;
    if (item.namespaceUri !== WML_NAMESPACE_URI || item.localName !== 'sdt') return false;
    found = true;
    for (let j = 0; j < item.children.length; j++) {
      const content = item.children[j]!,
        was = before.children[j]!;
      if (
        content.kind === 'textValue' ||
        was.kind === 'textValue' ||
        content.namespaceUri !== WML_NAMESPACE_URI
      )
        return false;
      if (content === was && (content.localName === 'sdtPr' || content.localName === 'sdtEndPr'))
        continue;
      if (
        content.localName !== 'sdtContent' ||
        !content.children.every((r, k) => run(r, was.children[k]!))
      )
        return false;
    }
  }
  return found;
}

/** Keep ordinary text and a single form result separate. Each has a different placement proof. */
export function tableInlineEdit(
  before: OoxmlNode,
  after: OoxmlNode
): 'text' | 'form' | 'control' | null {
  return inspectTableEdit(before, after, false);
}

function inspectTableEdit(
  before: OoxmlNode,
  after: OoxmlNode,
  structureOnly: boolean
): 'text' | 'form' | 'control' | null {
  let edit: 'text' | 'form' | 'control' | undefined;
  let visited = 0;
  const visit = (previous: OoxmlNode, next: OoxmlNode, depth: number): boolean => {
    if (++visited > MAX_PART_SCAN_ELEMENTS || depth > MAX_XML_DEPTH) return false;
    if (previous === next) return true;
    if (previous.kind === 'textValue' || next.kind === 'textValue') return false;
    if (
      previous.id !== next.id ||
      previous.kind !== next.kind ||
      previous.namespaceUri !== WML_NAMESPACE_URI ||
      next.namespaceUri !== previous.namespaceUri ||
      previous.localName !== next.localName ||
      previous.prefix !== next.prefix ||
      previous.attributes !== next.attributes ||
      previous.namespaceBindings !== next.namespaceBindings
    )
      return false;
    if (previous.kind === 'paragraph' && next.kind === 'paragraph') {
      const properties = (node: typeof previous) =>
        node.children.filter(
          (child) => child.namespaceUri === WML_NAMESPACE_URI && child.localName === 'pPr'
        );
      const oldProperties = properties(previous);
      const newProperties = properties(next);
      if (
        oldProperties.length !== newProperties.length ||
        oldProperties.some((node, index) => node !== newProperties[index])
      )
        return false;
      if (
        editableTableParagraph(previous, structureOnly) &&
        editableTableParagraph(next, structureOnly)
      ) {
        if (edit && edit !== 'text') return false;
        edit = 'text';
        return true;
      }
      if (!edit && inlineControlParagraph(next, previous)) {
        edit = 'control';
        return true;
      }
      if (edit || !onlyFormResult(previous, next)) return false;
      edit = 'form';
      return true;
    }
    if (previous.children.length !== next.children.length) return false;
    return previous.children.every((child, index) =>
      visit(child, next.children[index]!, depth + 1)
    );
  };
  return visit(before, after, 0) ? (edit ?? 'text') : null;
}
