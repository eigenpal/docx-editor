// The list is a presentation of the catalogue, never the source of valid style IDs.
import type { TFunction } from '@docx-editor.dev/i18n';
import type {
  Editor,
  DocumentStyleEntry as Style,
  DocumentStylePreview,
} from '../contracts/editor.ts';
import { wmlChild, wmlVal } from './clipboard-html-write-tree.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import {
  styleFilterFlag,
  formatReferences,
  styleUsage,
  type StyleReference,
} from './style-picker-usage.ts';

/** Paragraph choices and ordered rows for the built-in style picker. @public */
export interface StylePickerState {
  /** The selected style label, even when a filter excludes it. */
  readonly currentName: string | null;
  /** Only defined paragraph styles can be applied. */
  readonly options: readonly {
    readonly styleId: string;
    readonly name: string;
    readonly preview: DocumentStylePreview;
  }[];
  /** Menu order across all style types. Rows without a styleId are read-only references. */
  readonly rows: readonly (
    StylePickerState['options'][number] | { readonly label: string; readonly value: string }
  )[];
  /** A document with no paragraph styles can still supply references to inspect. */
  readonly inspectionOnly: boolean;
  /** A document filter excludes at least one available paragraph style. */
  readonly canShowAll: boolean;
}

const BUILT_IN_HEADING_NAME = /^heading ([1-9])$/;
/** A catalogue key for a built-in paragraph style. @internal */
export type BuiltInStyleKey =
  | 'styles.normal'
  | 'styles.title'
  | 'styles.subtitle'
  | 'styles.noSpacing'
  | 'styles.quote'
  | 'styles.intenseQuote'
  | 'styles.listParagraph';

/** The lowercased `w:name` of each built-in style the picker labels from the catalogue. */
const BUILT_IN_STYLE_KEYS: ReadonlyMap<string, BuiltInStyleKey> = new Map([
  ['normal', 'styles.normal'],
  ['title', 'styles.title'],
  ['subtitle', 'styles.subtitle'],
  ['no spacing', 'styles.noSpacing'],
  ['quote', 'styles.quote'],
  ['intense quote', 'styles.intenseQuote'],
  ['list paragraph', 'styles.listParagraph'],
]);

/**
 * Match built-in names without relying on localized style IDs. Both the toolbar and the
 * standalone picker use these translation keys.
 * @internal
 */
export function builtInParagraphStyleLabel(name: string): {
  readonly key: BuiltInStyleKey | 'styles.headingLevel';
  readonly vars?: { readonly level: number };
} | null {
  const lower = name.toLowerCase();
  const key = BUILT_IN_STYLE_KEYS.get(lower);
  if (key) return { key };
  const heading = BUILT_IN_HEADING_NAME.exec(lower);
  return heading ? { key: 'styles.headingLevel', vars: { level: Number(heading[1]) } } : null;
}

function displayName(style: Style, aliases: boolean, t: TFunction): string {
  if (aliases && style.alternateName) return style.alternateName;
  if (style.type !== 'paragraph' || style.customStyle) return style.name;
  const builtIn = builtInParagraphStyleLabel(style.name);
  return builtIn ? t(builtIn.key, builtIn.vars) : style.name;
}

interface Entry {
  style: Style;
  name: string;
  key: string | number;
}

// w:stylePaneSortMethod (CT_StyleSort, §17.15.1.86), w:val (ST_StyleSort, §17.18.82).
// Equal keys retain catalogue order. Explicit priority applies across quick-style groups.
function sortKey(
  method: string | undefined,
  style: Style,
  name: string,
  definitions: ReadonlyMap<string, Style> | null,
  paired: boolean
): string | number {
  switch (method) {
    case 'name':
      return name;
    case 'priority':
      return style.uiPriority ?? Number.MAX_SAFE_INTEGER; // w:uiPriority (CT_DecimalNumber, §17.7.4.19)
    case 'font':
      return style.preview.fontFamily ?? '';
    case 'basedOn': {
      // w:basedOn (CT_String, §17.7.4.3) requires a parent of the same type.
      const parent = style.basedOn && definitions?.get(style.basedOn);
      return parent && parent !== style && style.type !== 'numbering' && parent.type === style.type
        ? parent.styleId
        : '';
    }
    case 'type':
      return paired ? 'linked' : style.type;
    default:
      return '';
  }
}

// ECMA-376 Part 4 §14.11.5: Transitional ST_StyleSort codes.
const legacySort = new Map([
  ['0000', 'name'],
  ['0001', 'priority'],
  ['0002', 'default'],
  ['0003', 'font'],
  ['0004', 'basedOn'],
  ['0005', 'type'],
]);

const compareNames = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }).compare;
function compare(a: Entry, b: Entry): number {
  if (typeof a.key === 'number' && typeof b.key === 'number') return a.key - b.key;
  return compareNames(String(a.key), String(b.key));
}

/**
 * Read the style picker for the current selection. The default menu includes read-only
 * references. Use `current` for a closed trigger, `choices` for paragraph options alone,
 * or `all` to lift the document filter for this menu. Calls never change the document.
 * `Editor.getDocumentStyles()` always returns the complete, unfiltered catalogue.
 * @public
 */
export function stylePickerState(
  editor: Editor,
  t: TFunction,
  view: 'current' | 'choices' | 'menu' | 'all' = 'menu'
): StylePickerState {
  const catalog = editor.getDocumentStyles();
  const currentId = editor.snapshot().formatting?.styleId;
  const session = (editor as Editor & { readonly surface?: PaginatedSurface | null }).surface
    ?.session;
  const settings = session?.settingsRoot();
  // w:stylePaneFormatFilter (CT_StylePaneFilter, §17.15.1.85). Only explicit
  // ST_OnOff (§22.9.2.7) requests enable filters. Missing settings keep host defaults.
  const filter = wmlChild(settings, 'stylePaneFormatFilter');
  const sort = wmlVal(wmlChild(settings, 'stylePaneSortMethod'));
  const method = sort && (legacySort.get(sort) ?? sort);
  const aliases = styleFilterFlag(filter, 'alternateStyleNames');
  const current =
    currentId && catalog.find((s) => s.type === 'paragraph' && s.styleId === currentId);
  const currentName = current ? displayName(current, aliases, t) : null;
  // A file can define just table or numbering styles. Only these files need
  // a check for read-only rows before we can enable the trigger.
  const noParagraphStyles = !!filter && !catalog.some((style) => style.type === 'paragraph');
  if (view === 'current' && !noParagraphStyles)
    return { currentName, options: [], rows: [], inspectionOnly: false, canShowAll: false };

  const details = view === 'menu' || view === 'current';
  const all = styleFilterFlag(filter, 'allStyles');
  const visible = styleFilterFlag(filter, 'visibleStyles');
  const custom = styleFilterFlag(filter, 'customStyles');
  const inUse = styleFilterFlag(filter, 'stylesInUse');
  const tables = all || styleFilterFlag(filter, 'tableStyles');
  const lists = all || styleFilterFlag(filter, 'numberingStyles');
  const usage = session && filter && view !== 'all' ? styleUsage(session, filter, details) : null;
  const headings = new Set<string>();
  const defined = new Set<string>();
  if (styleFilterFlag(filter, 'top3HeadingStyles') || styleFilterFlag(filter, 'headingStyles')) {
    for (const style of catalog) if (style.type === 'paragraph') defined.add(style.styleId);
  }
  if (styleFilterFlag(filter, 'top3HeadingStyles'))
    for (const id of ['Heading1', 'Heading2', 'Heading3']) headings.add(id);
  if (styleFilterFlag(filter, 'headingStyles')) {
    headings.add('Heading1');
    // Only actual definitions and references count as predecessors. A suggested
    // missing level must not cause the whole chain to appear.
    for (let level = 1; level < 9; level++) {
      const id = 'Heading' + level;
      if (defined.has(id) || usage?.styles.paragraph.has(id)) headings.add('Heading' + (level + 1));
    }
  }

  // w:link (CT_String, §17.7.4.6) presents a reciprocal paragraph and
  // character pair as one row. Keep the paragraph choice if both pass the filter.
  const definitions =
    method === 'type' || method === 'basedOn' || (details && all)
      ? new Map(catalog.map((style) => [style.styleId, style]))
      : null;
  const pairedCharacters = new Set<string>();
  const entries: Entry[] = [];
  let canShowAll = false;
  for (const style of catalog) {
    const { type, styleId } = style;
    if (
      type !== 'paragraph' &&
      (!details || !(type === 'table' ? tables : type === 'numbering' ? lists : all))
    )
      continue;
    const requested = type === 'paragraph' && headings.has(styleId);
    if (type !== 'paragraph' && type !== 'table' && type !== 'numbering' && type !== 'character')
      continue;
    const used = usage?.styles[type];
    const matchesUsage = !inUse || used?.has(styleId) || (style.defaultStyle && used?.has(''));
    const matches = requested || ((!custom || style.customStyle) && matchesUsage);
    // w:hidden (§17.7.4.4) and w:semiHidden (§17.7.4.16) are CT_OnOff. Keep
    // the selected style visible by default. An explicit visible-only filter wins.
    const active = type === 'paragraph' && styleId === currentId;
    if (style.hidden && (!active || visible)) continue;
    const shown =
      (!style.semiHidden && !style.hidden) || (!visible && (all || active || requested));
    if (view !== 'all' && (!shown || !matches)) {
      if (type === 'paragraph' && (visible || inUse || custom)) canShowAll = true;
      continue;
    }
    const name = displayName(style, aliases, t);
    const other = style.linkedStyle ? definitions?.get(style.linkedStyle) : undefined;
    const paired =
      other?.linkedStyle === styleId &&
      ((type === 'paragraph' && other.type === 'character') ||
        (type === 'character' && other.type === 'paragraph'));
    if (paired && type === 'paragraph') pairedCharacters.add(other.styleId);
    entries.push({ style, name, key: sortKey(method, style, name, definitions, paired) });
  }
  if (method && method !== 'default') entries.sort(compare);
  const options: StylePickerState['options'][number][] = [];
  const rows: StylePickerState['rows'][number][] = [];
  for (const { style, name } of entries) {
    if (style.type === 'character' && pairedCharacters.has(style.styleId)) continue;
    if (style.type === 'paragraph') {
      const option = { styleId: style.styleId, name, preview: style.preview };
      options.push(option);
      if (details) rows.push(option);
    } else
      rows.push({
        label: t(
          style.type === 'character'
            ? 'styles.characterStyle'
            : style.type === 'numbering'
              ? 'styles.numberingStyle'
              : 'styles.tableStyle'
        ),
        value: name,
      });
  }
  if (details) {
    const references: StyleReference[] = [];
    for (const id of headings) {
      if (!defined.has(id))
        references.push({
          label: t('styles.undefinedHeading'),
          value: t('styles.headingLevel', { level: id.slice(-1) }),
        });
    }
    if (usage) formatReferences(t, usage, references);
    for (const reference of references) rows.push(reference);
  }
  if (view === 'all')
    return { currentName, options, rows: options, inspectionOnly: false, canShowAll };
  return {
    currentName,
    options,
    rows,
    inspectionOnly: noParagraphStyles && rows.length > 0,
    canShowAll,
  };
}
