import { drainLayoutSteps } from './layout-steps.ts';
import {
  FIELD,
  knownToOmit,
  paragraphContentFlags,
} from '../store/package/paragraph-content-flags.ts';
import { createFontFamilyTreeCache } from './font-family-tree-cache.ts';
// Font needs synthesized by layout, shared by editor and export resolution.
import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import {
  MAX_INLINE_CONTAINER_DEPTH,
  nextInlineContainerDepth,
  WML_NAMESPACE_URI,
} from '../store/package/ooxml-shared.ts';
import { validFontFamily } from '../store/package/run-defaults.ts';
import { collectFlowBlocks } from '../store/package/content-control-walk.ts';
import { buildNumberingIndex } from './numbering-index.ts';
import { buildStyleCascadeTable } from './style-cascade.ts';
import type { StyleBuildScope } from './style-build-scope.ts';
import { storyListItemSteps, type ResolvedListItem } from './list-resolve.ts';
import { continuedStoryListItemSteps } from './list-resolve-continue.ts';
import type { ListNumContinuation } from './list-resolve-listnum.ts';
import { markerComplexStyle } from './list-marker-complex-face.ts';
import { hostedTextboxContents, textboxStoryListItems } from './textbox-story-layout.ts';
import { parseSymbolInstruction } from './field-symbol.ts';
import { openListFieldMarkerTest } from '../store/package/field-nodes.ts';
import {
  createFieldParseState,
  effectiveFieldInstruction,
  onFldCharBegin,
  onFldCharEnd,
  onFldCharSeparate,
  onInstrText,
  resetFieldParseState,
} from './field-instruction.ts';

function attributeValue(node: OoxmlElement, localName: string): string | undefined {
  return node.attributes.find((attribute) => attribute.localName === localName)?.value;
}

// w:fldSimple (CT_SimpleField, ECMA-376 Part 1, 17.16.19) names a font in
// its instruction. Complex fields use w:fldChar (CT_FldChar, §17.16.18) within a paragraph.
const scanSymbolFields = createFontFamilyTreeCache((node) => {
  if (node.localName !== 'fldSimple' && knownToOmit(node, FIELD)) return { children: [] };
  if (node.namespaceUri !== WML_NAMESPACE_URI) return;
  if (node.localName === 'fldSimple') {
    const font = parseSymbolInstruction(attributeValue(node, 'instr') ?? '')?.font;
    if (font) return { families: [font] };
  }
  if (node.localName === 'p') {
    if (!(paragraphContentFlags(node) & FIELD)) return { children: [] };
    return { families: complexSymbolFieldFonts(node) };
  }
});

/** Valid SYMBOL field faces over body, furniture, notes, tables, and text boxes. */
export function symbolFieldFontFamilies(roots: readonly OoxmlElement[]): readonly string[] {
  const families = new Map<string, string>();
  for (const candidate of scanSymbolFields(roots, { key: '' })) {
    const family = validFontFamily(candidate);
    if (family !== null && !families.has(family.toLowerCase()))
      families.set(family.toLowerCase(), family);
  }
  return [...families.values()];
}

export function complexSymbolFieldFonts(
  paragraph: OoxmlElement,
  noteText?: (text: string) => void
): readonly string[] {
  const families: string[] = [];
  const state = createFieldParseState();
  // ECMA-376 Part 1 §17.16.5.61, SYMBOL. A complex field has no stored value.
  // Read its code from w:instrText (CT_Text, §17.16.23) between w:fldChar markers
  // (CT_FldChar, §17.16.18), or from w:fldSimple (CT_SimpleField, §17.16.19).
  const noteSymbol = (instruction: string): void => {
    const spec = parseSymbolInstruction(instruction);
    if (!spec) return;
    if (spec.font) families.push(spec.font);
    // Unicode emoji keep their code point. The symbol-font mappings in symbolFieldGlyph
    // currently produce text symbols. If they gain emoji, inspect the mapped glyph here too.
    noteText?.(String.fromCodePoint(spec.code));
  };
  const noteEffectiveSymbol = (): void => {
    if (state.nesting !== 1) return;
    const effective = effectiveFieldInstruction(state);
    if (!effective.overflow) noteSymbol(effective.instruction);
  };
  // An open TOC's markers are skipped: a SYMBOL field in its first entry is outermost here.
  const isOpenListFieldMarker = openListFieldMarkerTest(paragraph);
  const stack: Array<{ node: OoxmlElement; containerDepth: number }> = [];
  for (let index = paragraph.children.length - 1; index >= 0; index -= 1) {
    const child = paragraph.children[index]!;
    if (child.kind !== 'textValue') stack.push({ node: child as OoxmlElement, containerDepth: 0 });
  }
  while (stack.length > 0) {
    const { node, containerDepth } = stack.pop()!;
    if (containerDepth >= MAX_INLINE_CONTAINER_DEPTH) continue;
    if (node.namespaceUri === WML_NAMESPACE_URI && node.localName === 'p') continue;
    if (isOpenListFieldMarker(node)) continue;
    if (node.namespaceUri === WML_NAMESPACE_URI && node.localName === 'fldChar') {
      const kind = attributeValue(node, 'fldCharType');
      if (kind === 'begin') onFldCharBegin(state);
      else if (kind === 'separate') {
        noteEffectiveSymbol();
        onFldCharSeparate(state);
      } else if (kind === 'end') {
        noteEffectiveSymbol();
        onFldCharEnd(state);
      }
      continue;
    }
    if (
      node.namespaceUri === WML_NAMESPACE_URI &&
      (node.localName === 'instrText' || node.localName === 'delInstrText')
    ) {
      onInstrText(state, boundedTextContent(node), node.localName === 'delInstrText');
      continue;
    }
    if (node.namespaceUri === WML_NAMESPACE_URI && node.localName === 'fldSimple') {
      noteSymbol(attributeValue(node, 'instr') ?? '');
    }
    const depth = nextInlineContainerDepth(node, containerDepth);
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      const child = node.children[index]!;
      if (child.kind !== 'textValue')
        stack.push({ node: child as OoxmlElement, containerDepth: depth });
    }
  }
  resetFieldParseState(state);
  return families;
}

function boundedTextContent(root: OoxmlElement): string {
  let text = '';
  const stack = [...root.children].reverse();
  while (stack.length > 0 && text.length <= 256) {
    const node = stack.pop()!;
    if (node.kind === 'textValue') text += node.value;
    else {
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        stack.push(node.children[index]!);
      }
    }
  }
  return text;
}

/**
 * A marker's AUTHORED face is what a resolver must be asked for, whether or not it turns
 * out to be available — asking is how availability becomes known. Resolving with this
 * oracle keeps `w:rFonts w:ascii="Symbol"` on the marker style instead of translating the
 * bullet to Unicode and dropping the face, which would make the one family a private-use
 * glyph needs the one family nobody ever requests.
 *
 * It answers the enumeration only. Layout resolves the same markers against what was really
 * admitted (`markerSymbolFontAvailability`), so a face the resolver could not supply still
 * falls back to the Unicode twin in both measurement and paint.
 */
const ASSUME_AVAILABLE = (): boolean => true;

/** East Asian blocks a list marker can draw in the East Asian face. */
const EAST_ASIAN_MARKER_TEXT = /[ᄀ-ᇿ⺀-鿿ꥠ-꥿가-퟿豈-﫿︰-﹏＀-￯]/u;

interface NumberingFontOptions {
  readonly noteText?: (text: string) => void;
  readonly scope?: StyleBuildScope;
}

export function usedNumberingFontFamilies(
  storyRoots: readonly OoxmlElement[],
  numberingRoot: OoxmlElement | null,
  stylesRoot: OoxmlElement | null,
  theme: NumberingTheme,
  options?: NumberingFontOptions
): readonly string[] {
  return drainLayoutSteps(
    numberingFontSteps(storyRoots, numberingRoot, stylesRoot, theme, options)
  );
}

type NumberingTheme = {
  readonly major: string | null;
  readonly minor: string | null;
  readonly majorEastAsia: string | null;
  readonly minorEastAsia: string | null;
};

/** The marker inputs of one numbering part, styles part, and theme. */
interface NumberingFontContext {
  readonly stylesRoot: OoxmlElement | null;
  readonly theme: NumberingTheme;
  readonly numbering: ReturnType<typeof buildNumberingIndex>;
  readonly styles: ReturnType<typeof buildStyleCascadeTable>;
}

// One context per numbering part, for the same styles part and theme. Each read of a large
// open's next blocks then finds the paragraphs' list properties and the levels' marker styles
// that the reads before it resolved; a new index or cascade resolved them all again.
const numberingFontContexts = new WeakMap<OoxmlElement, NumberingFontContext>();

function numberingFontContext(
  numberingRoot: OoxmlElement,
  stylesRoot: OoxmlElement | null,
  theme: NumberingTheme,
  scope: StyleBuildScope | undefined
): NumberingFontContext {
  const known = numberingFontContexts.get(numberingRoot);
  if (
    known &&
    known.stylesRoot === stylesRoot &&
    known.theme === theme &&
    (!scope || known.styles === scope.styleCascade(stylesRoot, theme))
  )
    return known;
  // With the scope of a view or session, use the w:styles (CT_Styles, ECMA-376 Part 1
  // §17.7.4.18) table and the w:numbering (CT_Numbering, §17.9.16) definitions of its
  // layout, without building them again.
  const context = {
    stylesRoot,
    theme,
    numbering: scope ? scope.numberingIndex(numberingRoot) : buildNumberingIndex(numberingRoot),
    styles: scope
      ? scope.styleCascade(stylesRoot, theme)
      : buildStyleCascadeTable(stylesRoot, theme),
  };
  numberingFontContexts.set(numberingRoot, context);
  return context;
}

type MarkerItems =
  | ReadonlyMap<
      string,
      {
        readonly markerText?: string;
        readonly markerStyle: {
          readonly fontFamily?: string | null;
          readonly fontFamilyEastAsia?: string | null;
        };
      }
    >
  | undefined;

/** Add the marker faces of `items` to `byFold`, each case-folded family once, first spelling. */
function noteMarkerFaces(
  items: MarkerItems,
  byFold: Map<string, string>,
  noteText?: (text: string) => void
): void {
  if (!items) return;
  for (const item of items.values()) {
    // ECMA-376 Part 1 §17.9.11, w:lvlText (CT_LevelText). Only used levels
    // can put a literal emoji in a marker without a matching text run.
    if (item.markerText) noteText?.(item.markerText);
    // The East Asian face draws only East Asian marker text; every run carries a default
    // East Asian face, so asking for it on a Latin marker loads a face nothing uses.
    const eastAsianMarker =
      item.markerText === undefined || EAST_ASIAN_MARKER_TEXT.test(item.markerText);
    for (const candidate of [
      item.markerStyle.fontFamily,
      eastAsianMarker ? item.markerStyle.fontFamilyEastAsia : null,
      // The complex-script face of a right-to-left marker's period or parentheses.
      markerComplexStyle(item as ResolvedListItem)?.fontFamily,
    ]) {
      const family = validFontFamily(candidate ?? undefined);
      if (family === null) continue;
      const fold = family.toLowerCase();
      if (!byFold.has(fold)) byFold.set(fold, family);
    }
  }
}

/** The marker faces of one story container, in story order, by case-folded name. */
function* containerMarkerFaces(
  blocks: readonly OoxmlElement[],
  context: NumberingFontContext,
  byFold: Map<string, string>,
  noteText?: (text: string) => void
): Generator<void, void> {
  const { numbering, styles } = context;
  noteMarkerFaces(
    yield* storyListItemSteps(blocks, numbering, styles, ASSUME_AVAILABLE),
    byFold,
    noteText
  );
  noteTextboxMarkerFaces(blocks, context, byFold, noteText);
}

function noteTextboxMarkerFaces(
  blocks: readonly OoxmlElement[],
  { numbering, styles }: NumberingFontContext,
  byFold: Map<string, string>,
  noteText?: (text: string) => void
): void {
  for (const block of blocks) {
    const hosted = hostedTextboxContents(block);
    for (const content of hosted.contents) {
      noteMarkerFaces(textboxStoryListItems(content, numbering, styles), byFold, noteText);
    }
  }
}

/**
 * The list marker faces of `storyRoots`, in the order the stories first name them, by
 * case-folded name. {@link numberingFontSteps} sorts them.
 */
export function* numberingFaceSteps(
  storyRoots: readonly OoxmlElement[],
  numberingRoot: OoxmlElement | null,
  stylesRoot: OoxmlElement | null,
  theme: NumberingTheme,
  options?: NumberingFontOptions
): Generator<void, ReadonlyMap<string, string>> {
  const byFold = new Map<string, string>();
  if (!numberingRoot) return byFold;
  const context = numberingFontContext(numberingRoot, stylesRoot, theme, options?.scope);
  for (const root of storyRoots) {
    for (const container of storyFlowContainers(root)) {
      yield* containerMarkerFaces(
        collectFlowBlocks(container.children),
        context,
        byFold,
        options?.noteText
      );
    }
  }
  return byFold;
}

export function* numberingFontSteps(
  storyRoots: readonly OoxmlElement[],
  numberingRoot: OoxmlElement | null,
  stylesRoot: OoxmlElement | null,
  theme: NumberingTheme,
  options?: NumberingFontOptions
): Generator<void, readonly string[]> {
  return sortedMarkerFaces([
    yield* numberingFaceSteps(storyRoots, numberingRoot, stylesRoot, theme, options),
  ]);
}

/**
 * `faces` joined in order, each case-folded family in the first spelling, sorted as
 * {@link usedNumberingFontFamilies} lists them.
 */
export function sortedMarkerFaces(faces: readonly ReadonlyMap<string, string>[]): string[] {
  const byFold = new Map<string, string>();
  for (const map of faces)
    for (const [fold, family] of map) if (!byFold.has(fold)) byFold.set(fold, family);
  return [...byFold.values()].sort((left, right) => left.localeCompare(right));
}

/**
 * The marker faces of the flow blocks of one story read so far, in parts, as one walk over
 * them reads them; see {@link continueStoryMarkerFaces}.
 */
export interface StoryMarkerFaces {
  readonly numberingRoot: OoxmlElement | null;
  readonly stylesRoot: OoxmlElement | null;
  readonly theme: NumberingTheme;
  /** The flow blocks read, in story order. Later parts append to it; read `length` of them. */
  readonly blocks: OoxmlElement[];
  readonly length: number;
  /** Faces of the story's list items, then of the lists in its text boxes. */
  readonly items: ReadonlyMap<string, string>;
  readonly textboxes: ReadonlyMap<string, string>;
  /** List counters and the context of a LISTNUM field in a later block. */
  readonly continuation: Readonly<ListNumContinuation> | undefined;
}

/**
 * Read the blocks following the previous part of the same story. A marker
 * uses the same text and East Asian face as one walk of the whole story.
 */
export function* continueStoryMarkerFaces(
  blocks: readonly OoxmlElement[],
  numberingRoot: OoxmlElement | null,
  stylesRoot: OoxmlElement | null,
  theme: NumberingTheme,
  previous?: StoryMarkerFaces,
  scope?: StyleBuildScope
): Generator<void, StoryMarkerFaces> {
  const after =
    previous !== undefined &&
    previous.numberingRoot === numberingRoot &&
    previous.stylesRoot === stylesRoot &&
    previous.theme === theme
      ? previous
      : undefined;
  const items = new Map(after?.items);
  const textboxes = new Map(after?.textboxes);
  let continuation = after?.continuation;
  if (numberingRoot) {
    const context = numberingFontContext(numberingRoot, stylesRoot, theme, scope);
    const read = yield* continuedStoryListItemSteps(
      blocks,
      context.numbering,
      context.styles,
      ASSUME_AVAILABLE,
      continuation
    );
    noteMarkerFaces(read.items, items);
    noteTextboxMarkerFaces(blocks, context, textboxes);
    continuation = read.continuation;
  }
  const walked = !after
    ? []
    : after.blocks.length === after.length
      ? after.blocks
      : after.blocks.slice(0, after.length);
  for (const block of blocks) walked.push(block);
  return {
    numberingRoot,
    stylesRoot,
    theme,
    blocks: walked,
    length: walked.length,
    items,
    textboxes,
    continuation,
  };
}

function storyFlowContainers(root: OoxmlElement): readonly OoxmlElement[] {
  if (root.localName === 'document') {
    for (const candidate of root.children) {
      if (candidate.kind !== 'textValue' && candidate.localName === 'body') {
        return [candidate as OoxmlElement];
      }
    }
    return [];
  }
  if (root.localName === 'footnotes' || root.localName === 'endnotes') {
    const notes: OoxmlElement[] = [];
    for (const candidate of root.children) {
      if (
        candidate.kind !== 'textValue' &&
        (candidate.localName === 'footnote' || candidate.localName === 'endnote')
      ) {
        notes.push(candidate as OoxmlElement);
      }
    }
    return notes;
  }
  return [root];
}
