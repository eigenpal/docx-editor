// The built-in note styles: the reference character style and the note text paragraph style
// of footnotes and endnotes. A note insert or conversion names them, so a document that does
// not define them gets the built-in definitions, and the reference mark is superscript.
//
// ECMA-376 Part 1: w:style (CT_Style, §17.7.4.17) with w:name (CT_String, §17.7.4.9) and
// w:basedOn (§17.7.4.3). A reference run names the character style through w:rStyle
// (§17.3.2.29) around w:footnoteReference (§17.11.14), w:endnoteReference (§17.11.7),
// w:footnoteRef (§17.11.13), or w:endnoteRef (§17.11.6). A note paragraph names the text
// style through w:pStyle (§17.3.1.27). The reference style sets w:vertAlign (ST_VerticalAlignRun,
// §17.3.2.42) to superscript. The text style sets w:sz (§17.3.2.38) and w:spacing (§17.3.1.33).

import type { OoxmlElement } from './ooxml-tree.ts';
import type { OoxmlPackage } from './ooxml-package.ts';
import { stylesPartOf } from './ooxml-indexes.ts';
import {
  attributeOf,
  defaultStyleIdOf,
  ensureStyleDefinition,
  markDocumentSetupEdit,
  styleElementsOf,
  type StyleElementFactory,
} from './style-definition-edit.ts';
import type { NoteKind } from './note-nodes.ts';

type PackageEdit = (pkg: OoxmlPackage) => OoxmlPackage;
type NoteStyleRole = 'reference' | 'text';

interface BuiltinNoteStyle {
  readonly styleId: string;
  /** The built-in primary name, lowercase. */
  readonly name: string;
  readonly type: 'character' | 'paragraph';
}

const BUILTIN_NOTE_STYLES: Readonly<Record<NoteKind, Record<NoteStyleRole, BuiltinNoteStyle>>> = {
  footnote: {
    reference: { styleId: 'FootnoteReference', name: 'footnote reference', type: 'character' },
    text: { styleId: 'FootnoteText', name: 'footnote text', type: 'paragraph' },
  },
  endnote: {
    reference: { styleId: 'EndnoteReference', name: 'endnote reference', type: 'character' },
    text: { styleId: 'EndnoteText', name: 'endnote text', type: 'paragraph' },
  },
};

/** The built-in style id of a note kind's reference character style. */
export function builtinNoteReferenceStyleId(noteKind: NoteKind): string {
  return BUILTIN_NOTE_STYLES[noteKind].reference.styleId;
}

/** The built-in style id of a note kind's text paragraph style. */
export function builtinNoteTextStyleId(noteKind: NoteKind): string {
  return BUILTIN_NOTE_STYLES[noteKind].text.styleId;
}

/** The style ids a note of one kind names. */
export interface NoteStyleIds {
  /** The reference character style id, or null when the document cannot hold it. */
  readonly reference: string | null;
  /** The note text paragraph style id, or null when the document cannot hold it. */
  readonly text: string | null;
}

/** The first of `base`, `base1`, `base2`, … that no style in `used` has, case-insensitively. */
function freeStyleId(base: string, used: ReadonlySet<string>): string {
  const taken = new Set([...used].map((id) => id.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let suffix = 1; ; suffix += 1) {
    const candidate = `${base}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/**
 * The id of the style that plays `builtin`'s role: a style of the same type with the
 * built-in id, else one whose primary name is the built-in name (a localized id), compared
 * case-insensitively. Null when the document has neither.
 */
function existingStyleId(
  styles: readonly OoxmlElement[],
  builtin: BuiltinNoteStyle
): string | null {
  let named: string | null = null;
  for (const style of styles) {
    const id = attributeOf(style, 'styleId');
    if (!id || attributeOf(style, 'type') !== builtin.type) continue;
    if (id === builtin.styleId) return id;
    const name = style.children.find(
      (child) => child.kind !== 'textValue' && child.localName === 'name'
    );
    const value =
      name && name.kind !== 'textValue' ? attributeOf(name as OoxmlElement, 'val') : undefined;
    if (named === null && value?.toLowerCase() === builtin.name) named = id;
  }
  return named;
}

/** The ids of the styles that play a note kind's roles in the document, without adding any. */
export function existingNoteStyleIds(pkg: OoxmlPackage, noteKind: NoteKind): NoteStyleIds {
  const root = stylesPartOf(pkg)?.root ?? null;
  const styles = root ? styleElementsOf(root) : [];
  const builtins = BUILTIN_NOTE_STYLES[noteKind];
  return {
    reference: existingStyleId(styles, builtins.reference),
    text: existingStyleId(styles, builtins.text),
  };
}

function buildReferenceStyle(
  element: StyleElementFactory,
  stylesRoot: OoxmlElement,
  builtin: BuiltinNoteStyle,
  styleId: string
): OoxmlElement {
  const basedOn = defaultStyleIdOf(stylesRoot, 'character');
  return element('style', { type: 'character', styleId }, [
    element('name', { val: builtin.name }),
    ...(basedOn ? [element('basedOn', { val: basedOn })] : []),
    element('uiPriority', { val: '99' }),
    element('semiHidden'),
    element('unhideWhenUsed'),
    element('rPr', {}, [element('vertAlign', { val: 'superscript' })]),
  ]);
}

function buildTextStyle(
  element: StyleElementFactory,
  stylesRoot: OoxmlElement,
  builtin: BuiltinNoteStyle,
  styleId: string
): OoxmlElement {
  const basedOn = defaultStyleIdOf(stylesRoot, 'paragraph');
  return element('style', { type: 'paragraph', styleId }, [
    element('name', { val: builtin.name }),
    ...(basedOn ? [element('basedOn', { val: basedOn })] : []),
    element('uiPriority', { val: '99' }),
    element('semiHidden'),
    element('unhideWhenUsed'),
    // Single line spacing and no space after: note text is compact under the separator.
    element('pPr', {}, [element('spacing', { after: '0', line: '240', lineRule: 'auto' })]),
    // 10 points (w:sz is in half-points).
    element('rPr', {}, [element('sz', { val: '20' }), element('szCs', { val: '20' })]),
  ]);
}

/**
 * The style ids a note of `noteKind` names, and the package edit that defines the ones the
 * document lacks. A document style that already plays a role keeps its definition: it matches
 * by built-in id, then by built-in name. A missing style takes the built-in id, or the first
 * free `<id>N` when a style of another type already uses that id.
 *
 * With no styles part, the edit creates one (§11.3.12) with its content type and its main
 * document relationship. The new part holds only the note styles and no w:docDefaults: omitted
 * document defaults are application-defined (§17.7.5.1), as they are without a styles part, so
 * the rest of the document keeps its look. With `createPart` false and no styles part, the
 * result has null ids and no edit: a collaboration session never creates the styles part
 * (see `hyperlinkStyleFor`).
 */
export function noteStylesFor(
  pkg: OoxmlPackage,
  noteKind: NoteKind,
  options: { readonly createPart?: boolean } = {}
): { readonly ids: NoteStyleIds; readonly edit: PackageEdit | null } {
  const root = stylesPartOf(pkg)?.root ?? null;
  if (!root && options.createPart === false) {
    return { ids: { reference: null, text: null }, edit: null };
  }
  const styles = root ? styleElementsOf(root) : [];
  const used = new Set<string>();
  for (const style of styles) {
    const id = attributeOf(style, 'styleId');
    if (id) used.add(id);
  }
  const builtins = BUILTIN_NOTE_STYLES[noteKind];
  const edits: PackageEdit[] = [];
  const resolve = (builtin: BuiltinNoteStyle, build: typeof buildReferenceStyle): string => {
    const existing = existingStyleId(styles, builtin);
    if (existing !== null) return existing;
    const styleId = freeStyleId(builtin.styleId, used);
    used.add(styleId);
    edits.push(
      ensureStyleDefinition(styleId, (element, stylesRoot) =>
        build(element, stylesRoot, builtin, styleId)
      )
    );
    return styleId;
  };
  const ids: NoteStyleIds = {
    reference: resolve(builtins.reference, buildReferenceStyle),
    text: resolve(builtins.text, buildTextStyle),
  };
  if (edits.length === 0) return { ids, edit: null };
  const edit = markDocumentSetupEdit((current: OoxmlPackage) =>
    edits.reduce((next, step) => step(next), current)
  );
  return { ids, edit };
}

/**
 * Define the note styles the document lacks and return their ids, in one step.
 * The styles part is created only when `createPart` is not false.
 */
export function withNoteStyles(
  pkg: OoxmlPackage,
  noteKind: NoteKind,
  options: { readonly createPart?: boolean } = {}
): { readonly package: OoxmlPackage; readonly ids: NoteStyleIds } {
  const { ids, edit } = noteStylesFor(pkg, noteKind, options);
  return { package: edit ? edit(pkg) : pkg, ids };
}
