// w:formsDesign (CT_OnOff, ECMA-376 Part 1 §17.15.1.49) commits displayed
// prompts on open, before another control looks up its w:placeholder
// (CT_Placeholder, §17.5.2.25). Only plain text crosses between parts.
import { glossaryPartOf, MAX_BUILDING_BLOCKS } from '../package/building-blocks.ts';
import { hidingStylesOf, type HidingStyles } from '../package/hiding-styles.ts';
import { formContextReader, visibleProperties } from './form-context.ts';
import { stylesPartOf } from '../package/ooxml-indexes.ts';
import { settingsPartOf } from '../package/note-properties.ts';
import { replaceChildren, createNodeIdAllocator } from '../package/ooxml-edit.ts';
import { withPart, type OoxmlPackage } from '../package/ooxml-package.ts';
import { WML_NAMESPACE_URI as W } from '../package/ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import {
  settingsAttributeValue as attr,
  settingsChildNamed as child,
} from '../package/settings-onoff.ts';
import { textElement } from './tree-op-inline-elements.ts';
import { textRun, wmlElement } from './tree-op-content-controls.ts';

const LIMIT = 32_768;

// A plain paragraph or an inline group of runs. Never flatten a field,
// drawing, revision, or nested control into another control's prompt.
function plainPrompt(root: OoxmlElement, hiding: HidingStyles): string | undefined {
  let text = '';
  let paragraphs = 0;
  let runs = 0;
  let section = false;
  let visited = 0;
  function read(node: OoxmlNode, depth: number, parent?: string): boolean {
    if (++visited > 4096 || depth > 4) return false;
    if (node.kind === 'textValue') return !node.value.trim();
    if (node.namespaceUri !== W || section) return false;
    // w:docPartBody (CT_Body, §17.12.6) can end with w:sectPr
    // (CT_SectPr, §17.6.17). Keep that section after the prompt.
    if (parent === 'docPartBody' && node.localName === 'sectPr') {
      section = true;
      return true;
    }
    if (node.localName === 't') {
      if (parent !== 'r') return false;
      for (const value of node.children) {
        if (value.kind !== 'textValue' || text.length + value.value.length > LIMIT) return false;
        text += value.value;
      }
      return true;
    }
    if (node.localName === 'rPr') return parent === 'r' && visibleProperties(node, hiding);
    if (node.localName === 'pPr') return parent === 'p' && visibleProperties(node, hiding);
    if (node.localName === 'p') {
      if (depth !== 1 || runs || ++paragraphs > 1) return false;
    } else if (node.localName === 'r') {
      if (depth !== 1 + paragraphs) return false;
      runs++;
    } else if (depth > 0) return false;
    for (const entry of node.children) if (!read(entry, depth + 1, node.localName)) return false;
    return true;
  }
  return read(root, 0) ? text : undefined;
}

function replacePrompt(body: OoxmlElement, value: string, nextId: () => string) {
  let replaced = false;
  function update(node: OoxmlNode): OoxmlNode {
    if (node.kind === 'textValue' || node.namespaceUri !== W) return node;
    if (node.localName === 't') {
      const written = textElement(nextId, replaced ? '' : value);
      replaced = true;
      return written.kind === 'textValue'
        ? node
        : ({ ...node, children: written.children } as OoxmlElement);
    }
    if (node.localName !== 'p' && node.localName !== 'r') return node;
    return { ...node, children: node.children.map(update) } as OoxmlElement;
  }
  const children = body.children.map(update);
  if (!replaced) {
    const run = textRun(nextId, value, undefined);
    const paragraph = children.findIndex(
      (node) => node.kind !== 'textValue' && node.localName === 'p'
    );
    const p = children[paragraph];
    if (p && p.kind !== 'textValue')
      children[paragraph] = { ...p, children: [...p.children, run] } as OoxmlElement;
    else children.unshift(wmlElement(nextId, 'p', { kind: 'paragraph', children: [run] }));
  }
  return { ...body, children } as OoxmlElement;
}

interface Entry {
  body: OoxmlElement;
  stored: string;
  changed?: string | null;
}

export function designPrompts(pkg: OoxmlPackage) {
  const settings = settingsPartOf(pkg)?.root;
  if (settings?.namespaceUri !== W || settings.localName !== 'settings') return;
  const design = child(settings, 'formsDesign');
  if (!design || !['true', '1', 'on'].includes(attr(design, 'val') ?? '1')) return;
  const glossary = glossaryPartOf(pkg);
  if (
    !glossary ||
    glossary.root.namespaceUri !== W ||
    glossary.root.localName !== 'glossaryDocument'
  )
    return;
  const parts = child(glossary.root, 'docParts');
  if (!parts) return;
  // A w:docPart (CT_String, §17.5.2.9) references an entry of type
  // bbPlcHdr (w:type, CT_DocPartType, §17.12.15). Do not overwrite
  // unrelated text that happens to have the same name.
  const hiding = hidingStylesOf(stylesPartOf(pkg)?.root ?? null);
  if (hiding.all) return;
  const context = formContextReader('prompt', hiding);
  const entries = new Map<string, Entry | null>();
  let seen = 0;
  for (const entry of parts.children) {
    if (entry.kind === 'textValue' || entry.namespaceUri !== W || entry.localName !== 'docPart')
      continue;
    if (++seen > MAX_BUILDING_BLOCKS) return;
    const props = child(entry, 'docPartPr');
    const label = props && child(props, 'name');
    const name = label && attr(label, 'val')?.trim();
    if (!name || name.length > 512 || !props) continue;
    if (entries.has(name)) {
      entries.set(name, null);
      continue;
    }
    entries.set(name, null);
    const types = child(props, 'types');
    const body = child(entry, 'docPartBody');
    if (
      !body ||
      !types?.children.some(
        (item) =>
          item.kind !== 'textValue' &&
          item.namespaceUri === W &&
          item.localName === 'type' &&
          attr(item, 'val') === 'bbPlcHdr'
      )
    )
      continue;
    const stored = plainPrompt(body, hiding);
    if (stored !== undefined) entries.set(name, { body, stored });
  }
  if (!entries.size) return;
  return {
    // w:showingPlcHdr (CT_OnOff, §17.5.2.39) distinguishes prompts
    // from values that must never replace them.
    collect(part: OoxmlPart, control: OoxmlElement, name: string) {
      const entry = entries.get(name);
      if (!entry || entry.changed === null || !context(part, control.id)) return;
      const props = child(control, 'sdtPr');
      const marker = props && child(props, 'showingPlcHdr');
      if (!marker || !['true', '1', 'on'].includes(attr(marker, 'val') ?? '1')) return;
      const defaults = props && child(props, 'rPr');
      if (defaults && !visibleProperties(defaults, hiding)) return;
      const content = child(control, 'sdtContent');
      const value = content && plainPrompt(content, hiding);
      if (!value) return;
      // Include a value equal to the saved prompt in the comparison.
      // Otherwise two different prompts would take turns on each open.
      // Preserve the saved entry when two controls disagree.
      entry.changed = entry.changed === undefined || entry.changed === value ? value : null;
    },
    finish() {
      // Rebuild the glossary once, even when many controls have new prompts.
      const updates = new Map<string, OoxmlNode>();
      let nextId: (() => string) | undefined;
      for (const entry of entries.values()) {
        if (!entry?.changed || entry.changed === entry.stored) continue;
        nextId ??= createNodeIdAllocator(glossary);
        updates.set(entry.body.id, replacePrompt(entry.body, entry.changed, nextId));
      }
      if (!updates.size) return pkg;
      const children = parts.children.map((entry) => {
        if (entry.kind === 'textValue') return entry;
        const body = child(entry, 'docPartBody');
        if (!body || !updates.has(body.id)) return entry;
        return {
          ...entry,
          children: entry.children.map((node) => updates.get(node.id) ?? node),
        } as OoxmlElement;
      });
      const result = replaceChildren(glossary, parts.id, children);
      return result.ok ? withPart(pkg, result.part) : pkg;
    },
  };
}
