// Read-only text for a small alternative format import part (ECMA-376 Part 1, §11.3.1).
// Never invoke a second layout, evaluate fields, follow nested imports, or parse HTML as DOM.
import type {
  OoxmlElement,
  OoxmlNode,
  OoxmlPart,
  OoxmlProperty,
} from '@docx-editor.dev/core/store';
import { fontFamilyName } from '../store/package/font-family-name.ts';
import { readOoxmlPackage } from '../store/package/ooxml-package.ts';
import { sessionStylesRootOf } from '../store/package/ooxml-indexes.ts';
import { collectThemeSchemeFaces, themeFontFamilyOf } from '../store/package/theme-font-scheme.ts';
import { packageThemeRoot } from '../store/package/theme-color-resolution.ts';
import { settingsPartOf } from '../store/package/note-properties.ts';
import {
  DRAWINGML_MAIN_NAMESPACE_URI as A,
  WML_NAMESPACE_URI as W,
} from '../store/package/ooxml-tree.ts';
import { settingsChildNamed as child } from '../store/package/settings-onoff.ts';
import {
  characterStyleRunProperties,
  paragraphStyleChain,
  styleChain,
  styleIdFromProps,
} from './style-chain.ts';
import { propertiesOfRunContainer } from './field-run-text.ts';
import { resolveLayoutRunStyle, type ResolvedRunStyle } from './run-style.ts';
import {
  buildStyleCascadeTable,
  cascadeParagraphFormatting,
  cascadeRunProperties,
  type StyleCascadeTable,
  type StyleDefinition,
} from './style-cascade.ts';

const XHTML = 'http://www.w3.org/1999/xhtml';
const MAX_PARAGRAPHS = 8;
const MAX_CHARACTERS = 512;
export const MAX_IMPORT_BYTES = 128 * 1024;

export interface ImportedParagraph {
  readonly text: string;
  readonly style: Partial<
    Pick<ResolvedRunStyle, 'color' | 'fontFamily' | 'fontSizePt' | 'bold' | 'italic'>
  >;
}

type Preview = readonly ImportedParagraph[] | null;
type ReadPreview = (destination?: StyleCascadeTable) => Preview;

// The immutable bytes are the input to the bounded reader. Reusing the same part in two
// documents shares only the source facts. The destination cascade belongs to the caller.
const sources = new WeakMap<Uint8Array | OoxmlPart, ReadPreview | null>();

export function importedParagraphs(
  source: Uint8Array | OoxmlPart,
  destination?: StyleCascadeTable
): Preview {
  let read = sources.get(source);
  if (read === undefined) {
    read = 'root' in source ? readXhtml(source.root) : readDocument(source);
    sources.set(source, read);
  }
  return read?.(destination) ?? null;
}

function is(node: OoxmlNode, name: string, ns: string = W): boolean {
  return node.kind !== 'textValue' && node.namespaceUri === ns && node.localName === name;
}

function textOnly(node: OoxmlElement): string | null {
  let result = '';
  for (const value of node.children) {
    if (value.kind !== 'textValue' || result.length + value.value.length > MAX_CHARACTERS)
      return null;
    result += value.value;
  }
  return result;
}

// Only body paragraphs of literal XHTML text. Never pass a source attribute through to CSS.
function readXhtml(root: OoxmlElement): ReadPreview | null {
  if (!is(root, 'html', XHTML) || root.attributes.length) return null;
  let found = false;
  const paragraphs: ImportedParagraph[] = [];
  let size = 0;
  for (const part of root.children) {
    if (part.kind === 'textValue' && !part.value.trim()) continue;
    if (part.kind === 'textValue' || part.attributes.length) return null;
    if (is(part, 'head', XHTML)) {
      if (
        part.children.some((item) =>
          item.kind === 'textValue'
            ? !!item.value.trim()
            : !is(item, 'title', XHTML) || textOnly(item) === null
        )
      )
        return null;
      continue;
    }
    if (!is(part, 'body', XHTML) || found) return null;
    found = true;
    for (const item of part.children) {
      if (item.kind === 'textValue' && !item.value.trim()) continue;
      if (item.kind === 'textValue' || !is(item, 'p', XHTML) || paragraphs.length >= MAX_PARAGRAPHS)
        return null;
      const text = textOnly(item);
      if (text === null || (size += text.length) > MAX_CHARACTERS) return null;
      if (item.attributes.some((a) => a.namespaceUri || a.localName !== 'style')) return null;
      const css = item.attributes[0]?.value;
      const color =
        css && css.length <= 64 ? /^color:\s*#([0-9a-f]{6});?$/i.exec(css.trim())?.[1] : undefined;
      if (css && !color) return null;
      paragraphs.push({
        text: text.replace(/[\t\r\n ]+/g, ' ').trim(),
        style: color ? { color } : {},
      });
    }
  }
  return size && paragraphs.length ? () => paragraphs : null;
}

// Resolve w:basedOn and w:docDefaults (CT_String, §17.7.4.3; CT_DocDefaults, §17.7.5.1).
// Preview w:color (CT_Color, §17.3.2.6), w:sz (CT_HpsMeasure, §17.3.2.38),
// w:b, w:i and w:vanish (CT_OnOff, §17.3.2.1, §17.3.2.16 and §17.3.2.41).
// w:p (CT_P, §17.3.1.22), w:r (CT_R, §17.3.2.25), w:t (CT_Text, §17.3.3.31).
// A partial reading can silently omit content. Refuse the entire import in that case.
function readDocument(bytes: Uint8Array): ReadPreview | null {
  if (bytes.length > MAX_IMPORT_BYTES) return null;
  const loaded = readOoxmlPackage(bytes, {
    zip: { maxEntries: 24, maxTotalBytes: MAX_IMPORT_BYTES, maxRatio: 100 },
    xml: { maxBytes: 64 * 1024, maxElements: 2048 },
    maxXmlParts: 16,
    maxRelationships: 32,
  });
  if (!loaded.ok) return null;
  const pkg = loaded.package;
  const root = pkg.parts.get(pkg.mainDocumentPart)?.root;
  const body = root && is(root, 'document') && child(root, 'body');
  if (!body) return null;
  const paragraphs: {
    text: string;
    properties?: OoxmlElement;
    direct: ReturnType<typeof propertiesOfRunContainer>;
  }[] = [];
  let size = 0;
  for (const paragraph of body.children) {
    if (is(paragraph, 'sectPr')) continue;
    if (paragraph.kind !== 'paragraph' || paragraphs.length >= MAX_PARAGRAPHS) return null;
    let text = '';
    let run: OoxmlElement | undefined;
    for (const item of paragraph.children) {
      if (item.kind === 'paragraphProperties') continue;
      if (item.kind !== 'run') return null;
      const formatting = child(item, 'rPr') ?? undefined;
      if (text && run !== formatting) return null;
      run = formatting;
      for (const node of item.children) {
        if (node.kind === 'runProperties') continue;
        if (node.kind !== 'text') return null;
        const value = textOnly(node);
        if (value === null || (size += value.length) > MAX_CHARACTERS) return null;
        text += value;
      }
    }
    paragraphs.push({
      text,
      properties: child(paragraph, 'pPr') ?? undefined,
      direct: propertiesOfRunContainer(run),
    });
  }
  if (!size) return null;
  const styles = sessionStylesRootOf(pkg);
  if (styles && !is(styles, 'styles')) return null;
  // Read only the bounded package's theme. Theme part §14.2.7, a:theme
  // (CT_OfficeStyleSheet, §20.1.6.9), a:fontScheme (CT_FontScheme, §20.1.4.1.18).
  const theme = packageThemeRoot(pkg);
  if (theme && !is(theme, 'theme', A)) return null;
  // w:themeFontLang (CT_Language, §17.15.1.88) selects the script-specific
  // a:font (CT_SupplementalFont, §20.1.4.1.16) in the source theme.
  const settings = settingsPartOf(pkg)?.root ?? null;
  if (settings && !is(settings, 'settings')) return null;
  const source = buildStyleCascadeTable(styles, collectThemeSchemeFaces(theme, settings));
  // A preview uses at most two chains per paragraph, even in a large style catalog.
  const inputs = paragraphs.map((paragraph) => {
    const id = styleIdFromProps(propertiesOfRunContainer(paragraph.properties), 'pStyle');
    const character = styleIdFromProps(paragraph.direct, 'rStyle');
    return {
      ...paragraph,
      chain: paragraphStyleChain(source, id),
      character: character ? styleChain(source, character, 'character') : [],
    };
  });
  const chains = inputs.flatMap(({ chain, character }) => [chain, character]);
  return (destination) => {
    const result: ImportedParagraph[] = [];
    const table = previewStyles(chains, source, destination);
    // A substituted paragraph style inherits the main document's defaults.
    // Other paragraphs retain their own defaults even in the same import.
    const host =
      destination && table !== source
        ? {
            ...table,
            docDefaultsRun: bindFonts(destination.docDefaultsRun, destination),
            // Check the preview limit against the authored size. Component rows apply
            // the reading scale after either source or destination styles have won.
            themeFonts: destination.themeFonts.readingScale
              ? { ...destination.themeFonts, readingScale: undefined }
              : destination.themeFonts,
          }
        : undefined;
    for (const { text, properties, direct, chain } of inputs) {
      const applied =
        host && chain.some((style) => table.styles.get(style.styleId) !== style) ? host : table;
      const inherited = cascadeParagraphFormatting(applied, properties).runProperties;
      // Direct w:rPr (CT_RPr, §17.3.2.28) still wins over a substituted style.
      const propertiesForRun = cascadeRunProperties(inherited, direct, applied);
      // Borrowed tokens are already bound. Resolve surviving source references
      // before applying a host paragraph's implicit face (possibly no face).
      const face = resolveLayoutRunStyle(
        applied === host ? bindFonts(propertiesForRun, source) : propertiesForRun,
        applied.themeFonts
      );
      // Never reveal hidden source text because the destination redefined the style.
      if (table !== source) {
        const original = cascadeParagraphFormatting(source, properties).runProperties;
        if (resolveLayoutRunStyle(cascadeRunProperties(original, direct, source)).hidden)
          return null;
      }
      if (face.hidden || face.fontSizePt > 72) return null;
      const { color, fontSizePt, bold, italic } = face;
      // A w:rFonts (CT_Fonts, §17.3.2.26) name never supplies an external font.
      const fontFamily = fontFamilyName(face.fontFamily ?? undefined);
      result.push({
        text,
        style: { color, fontSizePt, bold, italic, fontFamily },
      });
    }
    return result;
  };
}

// Keep source IDs for w:pStyle (CT_String, §17.3.1.27), w:rStyle (CT_String,
// §17.3.2.29), defaults and w:basedOn. A destination w:style (CT_Style,
// §17.7.4.17) can match by ID or w:name (CT_String, §17.7.4.9). Resolve its
// entire run-property chain in its own document before replacing the one
// definition. This also covers a source-only child of a shared parent.
function previewStyles(
  chains: readonly (readonly StyleDefinition[])[],
  source: StyleCascadeTable,
  destination?: StyleCascadeTable
): StyleCascadeTable {
  if (!destination?.styles.size || !source.styles.size) return source;
  let names: Map<string, StyleDefinition> | undefined;
  let styles: Map<string, StyleDefinition> | undefined;
  for (const chain of chains) {
    for (let i = chain.length - 1; i >= 0; i--) {
      const original = chain[i]!;
      const { styleId: id, type, name } = original;
      if (styles && styles.get(id) !== original) break;
      if (type !== 'paragraph' && type !== 'character') continue;
      let match = destination.styles.get(id);
      if (match?.type !== type) {
        if (!name) continue;
        if (!names) {
          names = new Map();
          for (const style of destination.styles.values()) {
            if (style.name) names.set(style.type + ':' + style.name, style);
          }
        }
        match = names.get(type + ':' + name);
      }
      if (!match) continue;
      const runProperties =
        type === 'character'
          ? characterStyleRunProperties(destination, match.styleId)
          : styleChain(destination, match.styleId, type).flatMap((style) => style.runProperties);
      styles ??= new Map(source.styles);
      styles.set(id, {
        ...original,
        basedOn: null,
        runProperties: bindFonts(runProperties, destination),
      });
      break;
    }
  }
  return styles ? { ...source, styles } : source;
}

// Resolve each borrowed w:rFonts token (ST_Theme, §17.18.96) before mixing
// the two hierarchies. Source children and direct runs still use their own
// a:majorFont or a:minorFont (CT_FontCollection, §20.1.4.1.24 and §20.1.4.1.25)
// and a:latin (CT_TextFont, §21.1.2.3.7).
function bindFonts(properties: readonly OoxmlProperty[], table: StyleCascadeTable) {
  return properties.map((property) => {
    if (property.localName !== 'rFonts') return property;
    const attributes = { ...property.attributes };
    for (const [ref, slot] of [
      ['asciiTheme', 'ascii'],
      ['hAnsiTheme', 'hAnsi'],
      ['eastAsiaTheme', 'eastAsia'],
      ['cstheme', 'cs'],
    ] as const) {
      if (!attributes[ref]) continue;
      const family = themeFontFamilyOf(attributes[ref], table.themeFonts);
      if (family) attributes[slot] = family;
      delete attributes[ref];
    }
    return { ...property, attributes };
  });
}
