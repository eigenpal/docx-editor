// Document markup belongs to a mounted view. Its settings and the resulting pieces
// never enter the package tree, an exported page, or a text query.
import type { OoxmlElement, OoxmlNode } from '@docx-editor.dev/core/store';
import {
  settingsAttributeValue as attr,
  settingsChildNamed as child,
  settingsOnOff,
} from '../store/package/settings-onoff.ts';
import { WML_NAMESPACE_URI } from '../store/package/ooxml-tree.ts';
import { MAX_XML_DEPTH } from '../store/package/xml-reader.ts';
import type { StyleCascadeTable } from './style-cascade.ts';

export interface XmlLabel {
  /** Number of enclosing block-level XML elements. Inline tags have no depth. */
  readonly xmlDepth?: number;
  readonly kind: 'start' | 'end' | 'placeholder';
  readonly text: string;
}

export interface ScreenMarkup {
  noteLabel(): void;
  readonly tags: boolean;
  readonly names: boolean;
  readonly spelling: boolean;
  readonly grammar: boolean;
}

const screen = Symbol('screen-markup');
type ScreenStyles = StyleCascadeTable & { readonly [screen]?: ScreenMarkup };

export function screenMarkupOf(styles: ScreenStyles | undefined) {
  return styles?.[screen];
}

// w:hideGrammaticalErrors and w:hideSpellingErrors (CT_OnOff, ECMA-376 Part 1
// §§17.15.1.51, 17.15.1.52) are independent. Absence means visible.
export function proofingVisibility(settings: OoxmlElement | undefined | null) {
  return {
    spelling: !settings || !settingsOnOff(settings, 'hideSpellingErrors'),
    grammar: !settings || !settingsOnOff(settings, 'hideGrammaticalErrors'),
  };
}

// A label occupies one measured box. Remove line breaks and directional overrides,
// then limit the length used for measurement and display.
function label(value: string) {
  const clean = value.slice(0, 257).replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ');
  return clean.length <= 256 ? clean : clean.slice(0, 255).replace(/[\ud800-\udbff]$/, '') + '…';
}

export function isCustomXml(node: OoxmlNode): node is OoxmlElement {
  return (
    node.kind !== 'textValue' &&
    node.namespaceUri === WML_NAMESPACE_URI &&
    node.localName === 'customXml'
  );
}

export type XmlDisplay = Pick<ScreenMarkup, 'tags' | 'names'>;

// w:customXmlPr (CT_CustomXmlPr, §17.5.1.7), w:placeholder (CT_String,
// §17.5.1.8). An explicit prompt wins even when the name fallback is off.
export function xmlLabels(xml: OoxmlElement, settings: XmlDisplay, empty: boolean) {
  const name = label(attr(xml, 'element') ?? '');
  const props = empty && child(xml, 'customXmlPr');
  const prompt = props && child(props, 'placeholder');
  const text = empty
    ? label(prompt ? (attr(prompt, 'val') ?? '') : settings.names ? name : '')
    : '';
  return { name: settings.tags ? name : '', text };
}

// The reader limits physical XML levels. One block control can occupy two
// levels. Cache the result on each immutable subtree, including nested XML.
const runPresence = new WeakMap<OoxmlElement, boolean>();
export function hasRun(parent: OoxmlNode, depth = 0): boolean {
  if (parent.kind === 'run') return true;
  if (parent.kind === 'textValue' || parent.localName.endsWith('Pr')) return false;
  if (depth >= MAX_XML_DEPTH) return true;
  const prior = runPresence.get(parent);
  if (prior !== undefined) return prior;
  const result = parent.children.some((node) => hasRun(node, depth + 1));
  runPresence.set(parent, result);
  return result;
}

// A retained footer can still project fields after its editor closes. Keep
// its label callback separate from the style reader, which owns the session.
function labelUsage() {
  let shown = false;
  return {
    noteLabel() {
      shown = true;
    },
    get shown() {
      return shown;
    },
  };
}

export function createScreenMarkup(
  settings: OoxmlElement | null | undefined,
  styles: () => StyleCascadeTable | undefined
) {
  // w:showXMLTags (CT_OnOff, §17.15.1.80) and w:alwaysShowPlaceholderText
  // (CT_OnOff, §17.15.1.4) control separate presentations.
  const usage = labelUsage();
  const markup: ScreenMarkup = {
    noteLabel: usage.noteLabel,
    ...proofingVisibility(settings),
    tags: !!settings && settingsOnOff(settings, 'showXMLTags'),
    names: !!settings && settingsOnOff(settings, 'alwaysShowPlaceholderText'),
  };
  let prior: StyleCascadeTable | undefined;
  let active: ScreenStyles | undefined;
  return {
    get xml() {
      return usage.shown;
    },
    visibility: markup,
    styles() {
      const current = styles();
      if (!current) return current;
      if (current !== prior) {
        prior = current;
        active = {
          ...current,
          [screen]: markup,
          cacheToken:
            current.cacheToken +
            '|screen:' +
            [+markup.tags, +markup.names, +markup.spelling, +markup.grammar].join(''),
        };
      }
      return active;
    },
  };
}
