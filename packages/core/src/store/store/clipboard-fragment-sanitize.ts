// The clipboard fragment content trust boundary (rich-clipboard-fidelity, security).
//
// A fragment is attacker-controlled: a hostile page can put a crafted
// `data-docx-fragment` zip on the clipboard, and it reaches the merge WITHOUT passing
// through the extractor. So the merge sanitizes every fragment before it lands, exactly
// as the extractor sanitizes what it packs — the guarantee cannot depend on who authored
// the payload. Matching CLAUDE.md ("Field codes / OLE — never execute or auto-resolve
// field instructions … Render inert"; sections are a clipboard non-goal):
//
//   1. Structural strip: `w:sectPr`, the marks of comments that do not come along, and the
//      external-content import elements `w:altChunk` / `w:subDoc`.
//   2. Dangerous field neutralization: a `w:fldSimple` or a complex field whose
//      instruction names a remote-fetch or command verb (DDE, INCLUDE*, …) is unlinked to
//      its cached RESULT runs — the machinery and the instruction string are dropped, the
//      visible text stays. Benign fields (PAGE, TOC, REF, …) travel intact for fidelity.
//
// Complex fields legally span paragraphs (a TOC covers dozens), so danger is judged over a
// GLOBAL run scan in document order, exactly like the extractor's field balancer — never
// per sibling list.

import { WML_NAMESPACE_URI, type OoxmlElement, type OoxmlNode } from '../package/ooxml-tree.ts';
import { MC_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import { emptyNamespaceScope, namespaceScopeForNode } from '../package/drawing-projection-walk.ts';
import {
  isMcPrefixListAttribute,
  isQNameValuedAttribute,
} from '../package/ooxml-serialize-namespaces.ts';
import { attributeValueOf } from './tree-op-nodes.ts';
import { authorableHyperlinkTarget } from '../package/hyperlink-part.ts';
import { VML } from '../package/legacy-vml-values.ts';
import { isLeftBehindCommentMark } from './clipboard-fragment-comments.ts';

function withChildren(node: OoxmlElement, children: readonly OoxmlNode[]): OoxmlElement {
  return { ...node, children } as OoxmlElement;
}

function isWml(node: OoxmlNode, localName: string): boolean {
  return (
    node.kind !== 'textValue' &&
    node.localName === localName &&
    node.namespaceUri === WML_NAMESPACE_URI
  );
}

const IMPORT_LOCAL_NAMES = new Set(['altChunk', 'subDoc']);

/**
 * Field verbs that fetch remote content or invoke a command, matched case-insensitively on
 * the leading token of the instruction. INCLUDE* auto-fetch on field update (SSRF /
 * NetNTLM leak); DDE/DDEAUTO are the classic exec vectors; the rest reach a data source, a
 * template, or the shell.
 */
const DANGEROUS_FIELD_VERBS = new Set([
  'DDE',
  'DDEAUTO',
  'INCLUDE',
  'INCLUDEPICTURE',
  'INCLUDETEXT',
  'IMPORT',
  'LINK',
  'DATABASE',
  'AUTOTEXT',
  'AUTOTEXTLIST',
  'GOTOBUTTON',
  'MACROBUTTON',
  'PRINT',
  'ADDIN',
]);

function isDangerousInstruction(instruction: string | undefined): boolean {
  if (instruction === undefined) return false;
  // The verb is the letters alone: `INCLUDEPICTURE"…"` needs no space before its argument.
  const [, verb] = /^[\s"]*([a-z]+)/i.exec(instruction) ?? [];
  return verb !== undefined && DANGEROUS_FIELD_VERBS.has(verb.toUpperCase());
}

/** Whether the verb can still grow: a nested field here writes all or a part of it. */
function lacksWholeVerb(instruction: string): boolean {
  return /^[\s"]*[a-z]*$/i.test(instruction);
}

/** The text of a `w:instrText`: a field code can lie in any number of pieces. */
function textIn(node: OoxmlElement): string {
  return node.children.map((child) => (child.kind === 'textValue' ? child.value : '')).join('');
}

/**
 * The ids of the nodes to DROP: the marks (`w:fldChar`), the instruction, and the content before
 * the result of every dangerous complex field. The scan is global, so a multi-paragraph field is
 * one span. It reads marks and not runs: one run can hold several marks, and one instruction can
 * lie in several runs. The cached result stays.
 */
function dangerousComplexFieldNodeIds(blocks: readonly OoxmlNode[]): Set<string> {
  interface Frame {
    /** The instruction without its deleted text (`w:delInstrText`). */
    live: string;
    /** The instruction with its deleted text, which a rejected change brings back. */
    all: string;
    /**
     * One piece alone is dangerous, the pieces lie in alternatives that a reader picks from, or
     * the result of a nested field is the verb.
     */
    suspect: boolean;
    afterSeparate: boolean;
    readonly machinery: string[];
  }
  const drop = new Set<string>();

  /** A text box holds a story of its own, and a field does not cross from one to another. */
  const scanStory = (nodes: readonly OoxmlNode[]): void => {
    const stack: Frame[] = [];
    const close = (frame: Frame, dangerous: boolean): void => {
      if (dangerous) for (const id of frame.machinery) drop.add(id);
    };
    const visit = (node: OoxmlNode, inRun: boolean, inChoice: boolean): void => {
      if (node.kind === 'textValue') return;
      if (isWml(node, 'txbxContent')) return scanStory(node.children);
      const frame = stack[stack.length - 1];
      if (isWml(node, 'fldChar')) {
        const type = attributeValueOf(node, 'fldCharType');
        if (type === 'separate' || type === 'end') {
          if (!frame) return;
          frame.machinery.push(node.id);
          if (type === 'separate') frame.afterSeparate = true;
          else
            close(
              stack.pop()!,
              frame.suspect ||
                isDangerousInstruction(frame.live) ||
                isDangerousInstruction(frame.all)
            );
          return;
        }
        if (frame && !frame.afterSeparate && lacksWholeVerb(frame.live)) frame.suspect = true;
        stack.push({
          live: '',
          all: '',
          suspect: inChoice,
          afterSeparate: false,
          machinery: [node.id],
        });
        return;
      }
      if (frame && (isWml(node, 'instrText') || isWml(node, 'delInstrText'))) {
        const piece = textIn(node);
        frame.all += piece;
        if (isWml(node, 'instrText')) frame.live += piece;
        if (inChoice || isDangerousInstruction(piece)) frame.suspect = true;
        frame.machinery.push(node.id);
        return;
      }
      if (isWml(node, 'fldSimple') && frame && !frame.afterSeparate && lacksWholeVerb(frame.live))
        frame.suspect = true;
      if (inRun && frame && !frame.afterSeparate && node.kind !== 'runProperties')
        frame.machinery.push(node.id);
      const choice =
        inChoice ||
        (node.localName === 'AlternateContent' && node.namespaceUri === MC_NAMESPACE_URI);
      for (const child of node.children) visit(child, inRun || node.kind === 'run', choice);
    };
    for (const node of nodes) visit(node, false, false);
    // An unbalanced field (crafted, never closed) drops all its machinery so nothing leaks.
    for (const frame of stack) close(frame, true);
  };
  scanStory(blocks);
  return drop;
}

const VML_IMAGES: ReadonlySet<string> = new Set(['imagedata', 'fill', 'stroke']);

/** An attribute of a VML element that names a file elsewhere, or a link that is not safe. */
function isUnsafeVmlAttribute(
  owner: OoxmlElement,
  { localName, value }: OoxmlElement['attributes'][number]
): boolean {
  // The picture of a saved shape is a relationship, not one of these.
  if (localName === 'src' || localName === 'althref') return value !== '';
  if (localName !== 'href' || value === '') return false;
  // On a picture, a fill or a line, `o:href` names the file of its image. On a shape it is a link.
  if (VML_IMAGES.has(owner.localName)) return true;
  // A link inside the document, or to a file beside it, names no scheme and no server.
  const target = value.replace(/[\u0000-\u0020]/g, '');
  const reachesOut = /^(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/i.test(target);
  return reachesOut && authorableHyperlinkTarget(value) === null;
}

interface Rules {
  readonly scope?: ReadonlyMap<string, string>;
  /** The nodes of dangerous complex fields, or null when fields and links stay as they are. */
  readonly dropFields: ReadonlySet<string> | null;
  /** The comments that come along. */
  readonly comments: ReadonlySet<string>;
}

// A prefix in mc:Choice/@Requires can occur only in the attribute value.
// Keep its source meaning even when the target binds that prefix differently.
// ECMA-376 Part 3 §§7.2–7.6 also defines prefix lists and qualified names
// on the elements surrounding the choice.
function bindAttributeValues(node: OoxmlElement, scope: ReadonlyMap<string, string>): OoxmlElement {
  let prefixes: Set<string> | undefined;
  for (const attribute of node.attributes) {
    const list = isMcPrefixListAttribute(attribute, node);
    if (!list && !isQNameValuedAttribute(attribute)) continue;
    for (const token of attribute.value.trim().split(/\s+/)) {
      const separator = token.indexOf(':');
      if (!list && separator < 0) continue;
      const prefix = list ? token : token.slice(0, separator);
      if (prefix && scope.has(prefix)) (prefixes ??= new Set()).add(prefix);
    }
  }
  if (!prefixes) return node;
  for (const binding of node.namespaceBindings) prefixes.delete(binding.prefix);
  if (!prefixes.size) return node;
  const inherited = [...prefixes].map((prefix) => ({ prefix, namespaceUri: scope.get(prefix)! }));
  return { ...node, namespaceBindings: [...node.namespaceBindings, ...inherited] };
}

/** One tree rewrite: drop the marked field nodes, strip structural elements, splice simple fields. */
function rewrite(node: OoxmlNode, rules: Rules): OoxmlNode | 'drop' | OoxmlNode[] {
  if (node.kind === 'textValue') return node;

  if (node.namespaceUri === WML_NAMESPACE_URI) {
    if (node.localName === 'sectPr' || IMPORT_LOCAL_NAMES.has(node.localName)) {
      return 'drop';
    }
  }
  if (isLeftBehindCommentMark(node, rules.comments)) return 'drop';
  if (rules.dropFields?.has(node.id)) return 'drop';

  if (rules.scope) {
    const scope = namespaceScopeForNode(rules.scope, node);
    if (scope !== rules.scope) rules = { ...rules, scope };
    if (node.attributes.length) node = bindAttributeValues(node, scope);
  }

  // A simple dangerous field unlinks to its result runs, spliced into the parent.
  if (
    rules.dropFields &&
    isWml(node, 'fldSimple') &&
    isDangerousInstruction(attributeValueOf(node, 'instr'))
  ) {
    return rewriteChildren(node.children, rules);
  }

  const children = rewriteChildren(node.children, rules);
  // A run that held nothing but field marks goes with them.
  if (
    node.kind === 'run' &&
    children.length < node.children.length &&
    children.every((child) => child.kind === 'runProperties')
  )
    return 'drop';
  if (
    rules.dropFields &&
    node.namespaceUri === VML &&
    node.attributes.some((attribute) => isUnsafeVmlAttribute(node, attribute))
  ) {
    const attributes = node.attributes.filter(
      (attribute) => !isUnsafeVmlAttribute(node, attribute)
    );
    return { ...node, attributes, children } as OoxmlElement;
  }
  if (
    children.length === node.children.length &&
    children.every((child, index) => child === node.children[index])
  ) {
    return node;
  }
  return withChildren(node, children);
}

function rewriteChildren(children: readonly OoxmlNode[], rules: Rules): OoxmlNode[] {
  const out: OoxmlNode[] = [];
  for (const child of children) {
    const result = rewrite(child, rules);
    if (result === 'drop') continue;
    if (Array.isArray(result)) out.push(...result);
    else out.push(result);
  }
  return out;
}

/**
 * Sanitize fragment blocks at the merge trust boundary. Idempotent on content the
 * extractor already cleaned, neutralizing on a crafted payload. `keepFields` leaves every
 * field as it is, for a fragment that this page copied from an open document. `comments` names
 * the comments that come along; every other comment mark goes.
 */
export function sanitizeFragmentBlocks(
  blocks: readonly OoxmlNode[],
  keepFields = false,
  comments: ReadonlySet<string> = new Set(),
  parents?: readonly OoxmlElement[]
): OoxmlNode[] {
  return rewriteChildren(blocks, {
    scope: parents?.reduce(namespaceScopeForNode, emptyNamespaceScope()),
    dropFields: keepFields ? null : dangerousComplexFieldNodeIds(blocks),
    comments,
  });
}
