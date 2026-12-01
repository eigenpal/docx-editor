// The note styles of a footnote-to-endnote or endnote-to-footnote conversion.
//
// A converted note mark and its note paragraphs take the target kind's styles. The reference
// style is w:rStyle (ECMA-376 §17.3.2.29) on the run around w:footnoteReference (§17.11.14),
// w:endnoteReference (§17.11.7), w:footnoteRef (§17.11.13), or w:endnoteRef (§17.11.6). The
// note text style is w:pStyle (§17.3.1.27) on the note paragraph.

import type { OoxmlNode } from './ooxml-tree.ts';
import type { OoxmlPackage } from './ooxml-package.ts';
import { WML_NAMESPACE_URI } from './ooxml-shared.ts';
import { noteRefKindOf, noteReferenceKindOf, type NoteKind } from './note-nodes.ts';
import {
  builtinNoteReferenceStyleId,
  builtinNoteTextStyleId,
  existingNoteStyleIds,
  withNoteStyles,
} from './note-style-edit.ts';

function isWmlValAttribute(attr: {
  readonly localName: string;
  readonly namespaceUri: string;
}): boolean {
  return (
    attr.localName === 'val' &&
    (attr.namespaceUri === WML_NAMESPACE_URI || attr.namespaceUri === '')
  );
}

/**
 * The style ids a conversion renames: the source kind's reference and text styles, and the
 * target kind's. The source ids are the document's style for that role (matched by built-in id
 * or name) and the built-in id, so a dangling built-in id moves too. They never hold the
 * target id.
 */
export interface NoteStyleRename {
  readonly fromReference: readonly string[];
  readonly toReference: string;
  readonly fromText: readonly string[];
  readonly toText: string | null;
}

/**
 * Replace the WML `@w:val` of each `w:<localName>` property in `props` that equals `from`.
 * Foreign namespace properties and attributes stay unchanged. Returns null without a match.
 */
function renamedStyleProperties(
  props: readonly OoxmlNode[],
  localName: 'rStyle' | 'pStyle',
  from: readonly string[],
  to: string
): OoxmlNode[] | null {
  let changed = false;
  const next = props.map((prop) => {
    if (
      prop.kind === 'textValue' ||
      prop.namespaceUri !== WML_NAMESPACE_URI ||
      prop.localName !== localName ||
      !prop.attributes.some((attr) => isWmlValAttribute(attr) && from.includes(attr.value))
    ) {
      return prop;
    }
    changed = true;
    return {
      ...prop,
      attributes: prop.attributes.map((attr) =>
        isWmlValAttribute(attr) && from.includes(attr.value) ? { ...attr, value: to } : attr
      ),
    } as OoxmlNode;
  });
  return changed ? next : null;
}

/**
 * Rewrite `w:rStyle/@w:val` (§17.3.2.29) on a run that directly holds a note citation or
 * body mark.
 *
 * Matching rule (bounded): only when the run contains a `noteReference` / `noteRef` atom
 * (typed or generic `w:footnoteReference`, `w:endnoteReference`, `w:footnoteRef`,
 * `w:endnoteRef`) AND a WML-namespaced `w:rPr/w:rStyle` whose WML `@w:val` exactly equals
 * the source kind's reference style. Foreign namespace `rStyle` / `val` attributes are
 * preserved byte-for-byte. Custom style ids, absent `rPr`, and absent `rStyle` are left
 * unchanged: a note mark needs no character style to be valid.
 */
export function rewriteRunNoteReferenceStyle(run: OoxmlNode, rename: NoteStyleRename): OoxmlNode {
  if (run.kind !== 'run' || rename.fromReference.length === 0) return run;
  if (!run.children.some((child) => isNoteRefAtomInRun(child))) return run;

  let changed = false;
  const children = run.children.map((child) => {
    if (child.kind !== 'runProperties') return child;
    const props = renamedStyleProperties(
      child.children,
      'rStyle',
      rename.fromReference,
      rename.toReference
    );
    if (!props) return child;
    changed = true;
    return { ...child, children: props };
  });
  return changed ? ({ ...run, children } as OoxmlNode) : run;
}

/**
 * Rewrite `w:pStyle/@w:val` (§17.3.1.27) on a moved note paragraph that names the source
 * kind's note text style, so the paragraph takes the target kind's note text style.
 */
export function rewriteParagraphNoteTextStyle(
  paragraph: OoxmlNode,
  rename: NoteStyleRename
): OoxmlNode {
  const { fromText, toText } = rename;
  if (paragraph.kind !== 'paragraph' || fromText.length === 0 || !toText) {
    return paragraph;
  }
  let changed = false;
  const children = paragraph.children.map((child) => {
    if (child.kind !== 'paragraphProperties') return child;
    const props = renamedStyleProperties(child.children, 'pStyle', fromText, toText);
    if (!props) return child;
    changed = true;
    return { ...child, children: props };
  });
  return changed ? ({ ...paragraph, children } as OoxmlNode) : paragraph;
}

/**
 * Define the target kind's note styles the document lacks, and return the conversion's style
 * renames. The styles part is created only when `createPart` is true.
 */
export function withConversionStyles(
  pkg: OoxmlPackage,
  fromKind: NoteKind,
  toKind: NoteKind,
  options: { readonly createPart?: boolean } = {}
): { readonly package: OoxmlPackage; readonly rename: NoteStyleRename } {
  const source = existingNoteStyleIds(pkg, fromKind);
  const target = withNoteStyles(pkg, toKind, { createPart: options.createPart === true });
  const toReference = target.ids.reference ?? builtinNoteReferenceStyleId(toKind);
  const toText = target.ids.text;
  const sourceIds = (found: string | null, builtin: string, to: string | null): string[] =>
    [...new Set([found, builtin])].filter((id): id is string => id !== null && id !== to);
  return {
    package: target.package,
    rename: {
      fromReference: sourceIds(
        source.reference,
        builtinNoteReferenceStyleId(fromKind),
        toReference
      ),
      toReference,
      fromText: sourceIds(source.text, builtinNoteTextStyleId(fromKind), toText),
      toText,
    },
  };
}

function isNoteRefAtomInRun(node: OoxmlNode): boolean {
  return noteReferenceKindOf(node) !== null || noteRefKindOf(node) !== null;
}
