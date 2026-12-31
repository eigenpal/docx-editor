// A used w:lvl cannot be offered to another producer for reuse. Repair only
// the saved copy, based on the paragraphs that survive undo and collaboration.
import { documentStoryPartNames } from './document-story-parts.ts';
import { blockScanSummary } from './block-scan-summary.ts';
import { replaceNodesForExport } from './export-node-replace.ts';
import { listStyles, listIndex as idOf, paragraphListReference } from './list-reference.ts';
import { numberingPartOf, sessionStylesRootOf } from './ooxml-indexes.ts';
import { withPart, type OoxmlPackage } from './ooxml-package.ts';
import { WML_NAMESPACE_URI as W, MC_NAMESPACE_URI } from './ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';
import { holdsDocumentText } from './proof-state.ts';
import {
  settingsAttributeValue as attribute,
  settingsChildNamed as child,
} from './settings-onoff.ts';

function named(node: OoxmlNode, name: string): node is OoxmlElement {
  return node.kind !== 'textValue' && node.namespaceUri === W && node.localName === name;
}

// w:lvl (CT_Lvl, ECMA-376 Part 1 §17.9.5 and §17.9.6) marks unused
// levels with w:tentative (ST_OnOff, §22.9.2.7). A start-only override
// still uses the definition in w:abstractNum (CT_AbstractNum, §17.9.1).
function tentative(level: OoxmlElement): boolean {
  const flag = attribute(level, 'tentative')?.trim();
  return flag === '1' || flag === 'true' || flag === 'on';
}

type Levels = ReadonlyMap<number, OoxmlElement>;
interface NumberingLevels {
  readonly styleRoot?: OoxmlElement;
  readonly levels: ReadonlyMap<number, Levels>;
}
const byNumbering = new WeakMap<OoxmlElement, NumberingLevels>();

// w:numStyleLink (CT_String, §17.9.21) names a style whose w:numId points
// to the actual definition. Apply overrides on the referring list only.
// As in layout, missing targets and cycles do not supply a level.
function linkedLevels(
  first: number,
  definitions: ReadonlyMap<number, Levels>,
  links: ReadonlyMap<number, number>
): Levels | undefined {
  let current = first;
  for (let hop = 0; hop < 8; hop++) {
    const next = links.get(current);
    if (next === undefined) return definitions.get(current);
    current = next;
  }
  return undefined;
}

function tentativeLevels(
  root: OoxmlElement,
  styleRoot?: OoxmlElement
): ReadonlyMap<number, Levels> {
  const known = byNumbering.get(root);
  if (known && known.styleRoot === styleRoot) return known.levels;
  const definitions = new Map<number, Levels>();
  const styles = new Map<number, string>();
  for (const abstract of root.children) {
    if (!named(abstract, 'abstractNum')) continue;
    const id = idOf(abstract, 'abstractNumId');
    if (id === undefined) continue;
    const target = child(abstract, 'numStyleLink');
    const link = target && attribute(target, 'val');
    if (link && link.length <= 128) styles.set(id, link);
    const levels = new Map<number, OoxmlElement>();
    for (const level of abstract.children) {
      if (!named(level, 'lvl') || !tentative(level)) continue;
      const index = idOf(level, 'ilvl');
      if (index !== undefined && index < 9) levels.set(index, level);
    }
    if (levels.size) definitions.set(id, levels);
  }
  const links = new Map<number, number>();
  if (styles.size && definitions.size) {
    const lookup = listStyles(styleRoot);
    if (lookup) {
      const byId = new Map<number, number>();
      for (const num of root.children) {
        if (!named(num, 'num')) continue;
        const id = idOf(num, 'numId');
        const base = idOf(child(num, 'abstractNumId'), 'val');
        if (id && base !== undefined) byId.set(id, base);
      }
      for (const [source, name] of styles) {
        const id = lookup.linkedId(name);
        if (!id) continue;
        const target = byId.get(id);
        if (target !== undefined) links.set(source, target);
      }
    }
  }
  // An explicit w:lvl in w:lvlOverride (CT_NumLvl, §17.9.8) replaces
  // the base level for this w:num (CT_Num, §17.9.15) only.
  const numbers = new Map<number, Levels>();
  for (const num of root.children) {
    if (!named(num, 'num')) continue;
    const id = idOf(num, 'numId');
    const base = idOf(child(num, 'abstractNumId'), 'val');
    if (!id || base === undefined) continue;
    const inherited = linkedLevels(base, definitions, links);
    let own: Map<number, OoxmlElement> | undefined;
    for (const override of num.children) {
      if (!named(override, 'lvlOverride')) continue;
      const index = idOf(override, 'ilvl');
      const level = child(override, 'lvl');
      if (!level || index === undefined || index >= 9) continue;
      own ??= new Map(inherited);
      if (tentative(level)) own.set(index, level);
      else own.delete(index);
    }
    const levels = own ?? inherited;
    if (levels?.size) numbers.set(id, levels);
  }
  byNumbering.set(root, { styleRoot, levels: numbers });
  return numbers;
}

export function usedLevelsExportPackage(pkg: OoxmlPackage): OoxmlPackage {
  const part = numberingPartOf(pkg);
  if (!part || !named(part.root, 'numbering')) return pkg;
  const mainStyles = sessionStylesRootOf(pkg);
  const styleRoot = mainStyles && named(mainStyles, 'styles') ? mainStyles : undefined;
  const candidates = tentativeLevels(part.root, styleRoot);
  if (!candidates.size) return pkg;
  const styles = listStyles(styleRoot)?.paragraph ?? null;
  const replacements = new Map<string, OoxmlElement>();
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.namespaceUri === MC_NAMESPACE_URI && node.localName === 'Fallback') return;
    if (node.kind === 'paragraph' || node.kind === 'tableRow') {
      const summary = blockScanSummary(node);
      if (!styles && !summary.numbering) return;
      if (node.kind === 'paragraph') {
        // Only the live paragraph properties count, never a property change.
        const { id, level: index = 0 } = paragraphListReference(node, styles);
        const level = id ? candidates.get(id)?.get(index) : undefined;
        if (level && !replacements.has(level.id)) {
          const attributes = level.attributes.filter(
            (a) => a.namespaceUri !== W || a.localName !== 'tentative'
          );
          replacements.set(level.id, { ...level, attributes } as OoxmlElement);
        }
        if (!summary.textBoxes) return;
      }
    }
    if (node.kind === 'paragraphProperties' || node.kind === 'runProperties') return;
    for (const nested of node.children) visit(nested);
  };
  for (const name of documentStoryPartNames(pkg)) {
    const story = pkg.parts.get(name);
    if (story && holdsDocumentText(story)) visit(story.root);
  }
  if (!replacements.size) return pkg;
  const edited = replaceNodesForExport(part, replacements);
  return edited ? withPart(pkg, edited) : pkg;
}
