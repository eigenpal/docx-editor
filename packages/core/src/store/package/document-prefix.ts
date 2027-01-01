// The first blocks of a very long main document part, as a part of its own.
//
// A main part of tens of megabytes takes a second or more to read. Its first page needs only
// its first blocks, so the reader hands those out while the rest still reads. The editor shows
// them for reading and replaces them when the document is ready.
//
// The prefix is a well-formed `w:document` (`CT_Document`, ECMA-376 Part 1 §17.2.3): the
// complete block-level children of `w:body` (`CT_Body`, §17.2.2) read so far, and the
// properties of the section they end in. A section keeps those after its content: in the
// `w:sectPr` of its last paragraph (`CT_PPr`, §17.6.18) or, for the last section, at the end of
// the body (§17.6.17). So the next `w:sectPr` of the text is the one the prefix needs.
//
// It shares no node with the document: a save, an edit, and the shared state of a
// collaboration session never see it.

import type { FastXmlRead } from './xml-fast-read.ts';
import { readXmlFragment, type XmlNode } from './xml-reader.ts';

type XmlElement = Extract<XmlNode, { type: 'element' }>;

/** Main parts shorter than this read fast enough without an early page. */
let prefixMinChars = 8_000_000;
/**
 * The block-level children a prefix holds. More than one opening layout takes
 * (`PROGRESSIVE_OPEN_FIRST_BLOCKS`), so the early page ends where the first layout of the whole
 * document ends.
 */
const PREFIX_BLOCKS = 72;
/** A prefix this short still fills a page; one table or one heading does not count as a page. */
const PREFIX_MIN_BLOCKS = 16;
/** Text read before a prefix of fewer than {@link PREFIX_BLOCKS} blocks is taken, or none is. */
const PREFIX_MAX_CHARS = 2_000_000;
/** Section properties longer than this are not looked for. */
const SECTION_MAX_CHARS = 64 * 1024;
/** A section and the previous properties a tracked change keeps in it. */
const SECTION_MAX_DEPTH = 2;

/** @internal Test hook: hand out a prefix of main parts of at least `chars`. Returns the restore. */
export function setDocumentPrefixMinCharsForTest(chars: number): () => void {
  const previous = prefixMinChars;
  prefixMinChars = chars;
  return () => {
    prefixMinChars = previous;
  };
}

/** Whether a main part of `xml` is long enough for an early page. */
export function wantsDocumentPrefix(xml: string): boolean {
  return xml.length >= prefixMinChars;
}

/**
 * The root element of the prefix that `read` can give now, `'later'` when it has not read
 * enough of `xml`, or null when this part has no usable prefix.
 */
export function documentPrefix(read: FastXmlRead, xml: string): XmlElement | 'later' | null {
  const [root, body, ...inner] = read.openElements();
  const enough = read.position >= PREFIX_MAX_CHARS;
  if (!root || !body) return enough ? null : 'later';
  const prefix = root.name.endsWith(':document') ? root.name.slice(0, -'document'.length) : '';
  if (root.name !== `${prefix}document` || body.name !== `${prefix}body`) {
    // A child of the root before the body, such as w:background, is still open.
    return enough ? null : 'later';
  }
  const blockNames = new Set([`${prefix}p`, `${prefix}tbl`, `${prefix}sdt`]);
  let blocks = 0;
  let end = 0;
  for (const child of body.children) {
    if (blocks === PREFIX_BLOCKS) break;
    end += 1;
    if (child.type === 'element' && blockNames.has(child.name)) blocks += 1;
  }
  if (blocks < PREFIX_BLOCKS && !enough) return 'later';
  if (blocks < PREFIX_MIN_BLOCKS) return null;
  const children = body.children.slice(0, end);
  // The first section after the prefix is the one it ends in: the reader passed it, or it is in
  // the text that is still to read. In properties that are half read it can be either.
  const halfRead = [`${prefix}pPr`, `${prefix}sectPr`];
  if (inner.some((element) => halfRead.includes(element.name))) return 'later';
  // A paragraph in a table or a text box ends no section.
  const holders = sectionHolders(prefix);
  const other = inner.findIndex((element) => !holders.has(element.name));
  const open = other < 0 ? inner : inner.slice(0, other);
  const own =
    sectionIn([...body.children.slice(end), ...open], prefix) ??
    nextSection(xml, read.position, inner, prefix);
  // The page would show with another size and margins than the document.
  if (own === null) return null;
  return {
    ...root,
    children: [...root.children, { ...body, children: own ? [...children, own] : children }],
  };
}

/** The elements of the body that can hold section properties. */
function sectionHolders(prefix: string): Set<string> {
  return new Set(['p', 'pPr', 'sdt', 'sdtContent', 'customXml'].map((name) => prefix + name));
}

/**
 * The first section properties in `nodes`, which are read already, if any. A section ends in the
 * properties of a paragraph, which a block-level content control (`CT_SdtBlock`, ECMA-376 Part 1
 * §17.5.2.29) or custom XML element (`CT_CustomXmlBlock`, §17.5.1.6) can hold. No other element
 * of the body has them.
 */
function sectionIn(nodes: readonly XmlNode[], prefix: string): XmlElement | undefined {
  const names = sectionHolders(prefix).add(`${prefix}sectPr`);
  const pending: XmlElement[] = [];
  const add = (children: readonly XmlNode[]): void => {
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index]!;
      if (child.type === 'element' && names.has(child.name)) pending.push(child);
    }
  };
  add(nodes);
  for (let element = pending.pop(); element; element = pending.pop()) {
    if (element.name === `${prefix}sectPr`) return element;
    add(element.children);
  }
  return undefined;
}

/**
 * The first section properties of `xml` after `from`, inside the `open` elements there. Undefined
 * when there are none, or null when they end no section or are too long or too deep. A tracked
 * change of the section keeps the previous properties in a `w:sectPr` inside the element
 * (`CT_SectPrChange`, ECMA-376 Part 1 §17.13.5.32), so the matching end tag is counted, not the
 * next one.
 */
function nextSection(
  xml: string,
  from: number,
  open: readonly XmlElement[],
  prefix: string
): XmlElement | null | undefined {
  const name = `${prefix}sectPr`;
  let start = xml.indexOf(`<${name}`, from);
  while (start >= 0 && !endsName(xml.charCodeAt(start + name.length + 1)))
    start = xml.indexOf(`<${name}`, start + 1);
  if (start < 0) return undefined;
  // A comment can hold the text of an element.
  const before = xml.slice(Math.max(from, start - SECTION_MAX_CHARS), start);
  if (before.lastIndexOf('<!--') > before.lastIndexOf('-->')) return null;
  // Every search below stays in this text. The rest of the part can be many megabytes.
  const text = xml.slice(start, start + SECTION_MAX_CHARS);
  let depth = 0;
  let at = 0;
  for (const edge of elementEdges(text, name)) {
    depth += edge.step;
    at = edge.end;
    if (depth > SECTION_MAX_DEPTH) return null;
    if (depth === 0) break;
  }
  if (at === 0 || depth > 0) return null;
  // The last section of the body stands in no other element. A paragraph in a table cell
  // (`CT_Tc`, ECMA-376 Part 1 §17.4.65) or a text box (`CT_TxbxContent`, §20.4.2.38) ends none.
  if (!text.startsWith(`</${prefix}body`, at)) {
    const between = xml.slice(from, start);
    for (const holder of [`${prefix}tc`, `${prefix}txbxContent`]) {
      let inside = open.filter((element) => element.name === holder).length;
      for (const edge of elementEdges(between, holder)) inside += edge.step;
      if (inside > 0) return null;
    }
  }
  const read = readXmlFragment(text.slice(0, at), 2, { count: 0, maxElements: 4096 });
  const section = read.ok ? read.nodes[0] : undefined;
  return section?.type === 'element' && read.ok && read.nodes.length === 1 ? section : null;
}

/** Each tag of the elements `name` in `text`: how it changes their depth, and where it ends. */
function* elementEdges(text: string, name: string): Generator<{ step: number; end: number }> {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + name.length)) {
    const closes = text[at - 1] === '/' && text[at - 2] === '<';
    if ((!closes && text[at - 1] !== '<') || !endsName(text.charCodeAt(at + name.length))) continue;
    const gt = text.indexOf('>', at);
    if (gt < 0) return;
    yield { step: closes ? -1 : text[gt - 1] === '/' ? 0 : 1, end: gt + 1 };
  }
}

/** Whether `code` ends a tag name: `>`, `/`, or white space. */
function endsName(code: number): boolean {
  return code === 62 || code === 47 || code === 32 || code === 9 || code === 10 || code === 13;
}
