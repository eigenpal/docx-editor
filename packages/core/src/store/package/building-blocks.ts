// Building blocks (§17.12): the glossary part's `w:docPart` entries, read for a gallery control.
//
// A building block gallery control (`w:docPartList` in `w:sdtPr`) lists the blocks of one
// gallery and category, and a pick replaces the control's content with the block's body.
// The glossary is a side part of the package with its own tree; it is read here, never
// opened as a story. Every string is authored by the file, so names are matched, never
// interpreted, and a block whose properties are malformed is skipped rather than guessed.

import type { OoxmlPackage } from './ooxml-package.ts';
import { settingsAttributeValue } from './settings-onoff.ts';
import { placeholderStyleIdOf } from './placeholder-style.ts';
import { resolveRelationship } from './relationships.ts';
import { WML_NAMESPACE_URI } from './ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from './ooxml-tree.ts';

const GLOSSARY_RELATIONSHIP_TYPE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/glossaryDocument';
const GLOSSARY_PART_NAME = '/word/glossary/document.xml';
const DEFAULT_CATEGORY = 'General';
const BLOCK_TYPES = new Set([
  'none',
  'normal',
  'autoExp',
  'toolbar',
  'speller',
  'formFld',
  'bbPlcHdr',
]);

/** Upper bound on entries read from one glossary; a hostile part cannot make the list unbounded. */
export const MAX_BUILDING_BLOCKS = 4096;

/** One `w:docPart` of the glossary, with the blocks its body holds. */
export interface BuildingBlock {
  /** `w:docPartPr/w:name`, the identity a control's placeholder and a pick refer to. */
  readonly name: string;
  /** `w:category/w:gallery`, an `ST_DocPartGallery` value such as `docParts`. */
  readonly gallery: string;
  /** `w:category/w:name`; `General` when the block declares none. */
  readonly category: string;
  /** The `w:docPartBody` children: paragraphs, tables and block controls, in order. */
  readonly blocks: readonly OoxmlNode[];
  /** A paragraph or page boundary required when inserting the block. */
  readonly placement?: 'paragraph' | 'page';
}

/** The gallery and category a `w:docPartList` control lists. */
export interface BuildingBlockGalleryFilter {
  readonly gallery: string;
  readonly category: string | null;
}

/**
 * Files often record the control's gallery as its display name ("Quick Parts") while a
 * block records the schema value (`docParts`). Both spellings resolve to the schema value.
 */
const GALLERY_DISPLAY_NAMES: ReadonlyMap<string, string> = new Map<string, string>([
  ['quick parts', 'docParts'],
  ['cover pages', 'coverPg'],
  ['equations', 'eq'],
  ['footers', 'ftrs'],
  ['headers', 'hdrs'],
  ['page numbers', 'pgNum'],
  ['tables', 'tbls'],
  ['watermarks', 'watermarks'],
  ['autotext', 'autoTxt'],
  ['text boxes', 'txtBox'],
  ['page numbers (top of page)', 'pgNumT'],
  ['page numbers (bottom of page)', 'pgNumB'],
  ['page numbers (margins)', 'pgNumMargins'],
  ['table of contents', 'tblOfContents'],
  ['bibliographies', 'bib'],
  ['custom quick parts', 'custQuickParts'],
  ['custom cover pages', 'custCoverPg'],
  ['custom equations', 'custEq'],
  ['custom footers', 'custFtrs'],
  ['custom headers', 'custHdrs'],
  ['custom page numbers', 'custPgNum'],
  ['custom tables', 'custTbls'],
  ['custom watermarks', 'custWatermarks'],
  ['custom autotext', 'custAutoTxt'],
  ['custom text boxes', 'custTxtBox'],
  ['custom page numbers (top of page)', 'custPgNumT'],
  ['custom page numbers (bottom of page)', 'custPgNumB'],
  ['custom page numbers (margins)', 'custPgNumMargins'],
  ['custom table of contents', 'custTblOfContents'],
  ['custom bibliographies', 'custBib'],
]);

function normalizeGallery(value: string): string {
  const lower = value.trim().toLowerCase();
  return (GALLERY_DISPLAY_NAMES.get(lower) ?? lower).toLowerCase();
}

function isWml(node: OoxmlNode, localName: string): boolean {
  return (
    node.kind !== 'textValue' &&
    node.namespaceUri === WML_NAMESPACE_URI &&
    node.localName === localName
  );
}

function childNamed(node: OoxmlElement | undefined, localName: string): OoxmlElement | undefined {
  if (!node) return undefined;
  for (const child of node.children) {
    if (child.kind !== 'textValue' && isWml(child, localName)) return child;
  }
  return undefined;
}

function valOf(node: OoxmlElement | undefined): string | undefined {
  return node?.attributes.find((attribute) => attribute.localName === 'val')?.value;
}

/** The glossary part, through the main part's relationship or the conventional name. */
export function glossaryPartOf(pkg: OoxmlPackage): OoxmlPart | null {
  const record = (pkg.relationships.get(pkg.mainDocumentPart) ?? []).find(
    (rel) => rel.type === GLOSSARY_RELATIONSHIP_TYPE
  );
  if (record) {
    const resolved = resolveRelationship(record);
    if (resolved.mode === 'Internal' && resolved.target.ok) {
      const part = pkg.parts.get(resolved.target.partName);
      if (part) return part;
    }
  }
  return pkg.parts.get(GLOSSARY_PART_NAME) ?? null;
}

// w:behaviors (CT_DocPartBehaviors, ECMA-376 Part 1 §17.12.2) combines
// w:behavior (CT_DocPartBehavior, §17.12.1). A page starts with its own
// paragraph, so it covers both requests (ST_DocPartBehavior, §17.18.15).
function placementOf(properties: OoxmlElement | undefined): BuildingBlock['placement'] {
  let placement: BuildingBlock['placement'];
  for (const entry of childNamed(properties, 'behaviors')?.children ?? []) {
    if (entry.kind === 'textValue' || !isWml(entry, 'behavior')) continue;
    const value = settingsAttributeValue(entry, 'val');
    if (value === 'pg') return 'page';
    if (value === 'p') placement = 'paragraph';
  }
  return placement;
}

function blockOf(docPart: OoxmlElement, offered: boolean): BuildingBlock | null {
  const properties = childNamed(docPart, 'docPartPr');
  const types = childNamed(properties, 'types');
  if (
    types?.children.some(
      (child) =>
        child.kind !== 'textValue' && isWml(child, 'type') && !BLOCK_TYPES.has(valOf(child) ?? '')
    )
  )
    return null;
  const label = childNamed(properties, 'name');
  // w:name (CT_DocPartName, §17.12.13). A decorated name (ST_OnOff,
  // §22.9.2.7) remains a valid target for a placeholder.
  if (
    offered &&
    label &&
    ['true', '1', 'on'].includes(settingsAttributeValue(label, 'decorated') ?? '')
  )
    return null;
  const name = valOf(label)?.trim();
  if (!name || name.length > 512) return null;
  const category = childNamed(properties, 'category');
  const gallery = valOf(childNamed(category, 'gallery'))?.trim();
  if (!gallery || gallery.length > 256) return null;
  const categoryName = valOf(childNamed(category, 'name'))?.trim() || DEFAULT_CATEGORY;
  if (categoryName.length > 256) return null;
  const body = childNamed(docPart, 'docPartBody');
  if (!body || body.children.length > 4096) return null;
  const blocks = body.children.filter(
    (child) => child.kind !== 'textValue' && !isWml(child, 'sectPr')
  );
  if (blocks.length === 0) return null;
  const placement = placementOf(properties);
  return {
    name,
    gallery,
    category: categoryName,
    blocks,
    ...(placement ? { placement } : {}),
  };
}

/** Every named building block of the glossary, in authored order. Empty without a glossary. */
export function buildingBlocksOf(pkg: OoxmlPackage): readonly BuildingBlock[] {
  return collectBlocks(pkg, false);
}

function collectBlocks(pkg: OoxmlPackage, offered: boolean): readonly BuildingBlock[] {
  const glossary = glossaryPartOf(pkg);
  if (!glossary) return [];
  const out: BuildingBlock[] = [];
  let visited = 0;
  const visit = (node: OoxmlNode, depth: number): void => {
    if (
      ++visited > MAX_BUILDING_BLOCKS * 4 ||
      node.kind === 'textValue' ||
      depth > 8 ||
      out.length >= MAX_BUILDING_BLOCKS
    )
      return;
    const element: OoxmlElement = node;
    if (isWml(element, 'docPart')) {
      const block = blockOf(element, offered);
      if (block) out.push(block);
      return;
    }
    for (const child of element.children) {
      if (visited >= MAX_BUILDING_BLOCKS * 4 || out.length >= MAX_BUILDING_BLOCKS) break;
      visit(child, depth + 1);
    }
  };
  visit(glossary.root, 0);
  return out;
}

/** The gallery a `w:docPartList` control lists, or null for any other control. */
export function buildingBlockGalleryOf(control: OoxmlNode): BuildingBlockGalleryFilter | null {
  if (control.kind === 'textValue') return null;
  let properties: OoxmlElement | undefined;
  for (const child of control.children) {
    if (child.kind !== 'textValue' && child.localName === 'sdtPr') properties = child;
  }
  const list = childNamed(properties, 'docPartList');
  if (!list) return null;
  const gallery = valOf(childNamed(list, 'docPartGallery'))?.trim();
  const category = valOf(childNamed(list, 'docPartCategory'))?.trim();
  return { gallery: gallery || 'docParts', category: category || null };
}

/**
 * The blocks a gallery control offers: same gallery, and the control's category when it names
 * one. Sorted by category, then name, the usual list grouping.
 */
export function buildingBlocksForControl(
  pkg: OoxmlPackage,
  control: OoxmlNode
): readonly BuildingBlock[] {
  const filter = buildingBlockGalleryOf(control);
  if (!filter) return [];
  const gallery = normalizeGallery(filter.gallery);
  const category = filter.category?.toLowerCase() ?? null;
  return collectBlocks(pkg, true)
    .filter(
      (block) =>
        normalizeGallery(block.gallery) === gallery &&
        (category === null || block.category.toLowerCase() === category)
    )
    .sort(
      (left, right) =>
        left.category.localeCompare(right.category) || left.name.localeCompare(right.name)
    );
}

/** Bounded walk for a block's text: a hostile glossary cannot make one lookup unbounded. */
const MAX_PROMPT_NODES = 4096;

/** Each cleared control copies the prompt, so a longer text is not one. */
const MAX_PROMPT_LENGTH = 4096;

/** What a glossary block gives the control that names it. */
interface PlaceholderPrompt {
  readonly text: string;
  /** `w:rPr` of the run that holds the first text. */
  readonly face?: OoxmlNode;
}

/**
 * The text of a block's first paragraph and its formatting, or undefined when it holds none. For an inline
 * control, the same paragraph that `materializeGlossaryPlaceholders` shows when a document
 * opens with the control empty; a block-level control shows every paragraph of the block there.
 */
function promptOf(block: BuildingBlock): PlaceholderPrompt | undefined {
  let visited = 0;
  let face: OoxmlNode | undefined;
  let run: OoxmlElement | undefined;
  let found = false;
  const textOf = (node: OoxmlNode, depth: number): string => {
    if (++visited > MAX_PROMPT_NODES || depth > 8) return '';
    if (node.kind === 'textValue') return '';
    if (isWml(node, 'r')) run = node;
    if (isWml(node, 't')) {
      if (!found) face = childNamed(run, 'rPr');
      found = true;
      return node.children.map((child) => (child.kind === 'textValue' ? child.value : '')).join('');
    }
    return node.children.map((child) => textOf(child, depth + 1)).join('');
  };
  const first = block.blocks.find((node) => node.kind === 'paragraph' || isWml(node, 'p'));
  if (!first || first.kind === 'textValue') return undefined;
  const text = textOf(first, 0);
  if (text.length === 0 || text.length > MAX_PROMPT_LENGTH) return undefined;
  return face ? { text, face } : { text };
}

const promptsOf = new WeakMap<OoxmlPackage, ReadonlyMap<string, PlaceholderPrompt>>();

/**
 * The prompt a control's `w:placeholder/w:docPart` names: the text of the block's first
 * paragraph, which a control shows when the user empties it. Read once per package.
 */
function placeholderPromptOf(pkg: OoxmlPackage, docPart: string): PlaceholderPrompt | undefined {
  let prompts = promptsOf.get(pkg);
  if (!prompts) {
    const found = new Map<string, PlaceholderPrompt>();
    const named = new Set<string>();
    for (const block of buildingBlocksOf(pkg)) {
      // The first block with a name answers for it, as on open, even when it holds no text.
      if (named.has(block.name)) continue;
      named.add(block.name);
      const prompt = promptOf(block);
      if (prompt) found.set(block.name, prompt);
    }
    prompts = found;
    promptsOf.set(pkg, prompts);
  }
  return prompts.get(docPart);
}

/** The reads of `pkg` that an edit needs to show a control's own prompt in its own style. */
export function placeholderSourceOf(pkg: OoxmlPackage | (() => OoxmlPackage)): {
  readonly placeholderText: (docPart: string) => string | undefined;
  readonly placeholderFace: (docPart: string) => OoxmlNode | undefined;
  readonly placeholderStyle: () => string;
} {
  const current = typeof pkg === 'function' ? pkg : () => pkg;
  return {
    placeholderText: (docPart) => placeholderPromptOf(current(), docPart)?.text,
    placeholderFace: (docPart) => placeholderPromptOf(current(), docPart)?.face,
    placeholderStyle: () => placeholderStyleIdOf(current()),
  };
}
