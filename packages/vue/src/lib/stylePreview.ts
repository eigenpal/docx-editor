/**
 * Paragraph-style preview + option resolution — shared between the React and
 * Vue toolbars so the style-picker dropdown looks and behaves identically.
 *
 * Pure logic only: no i18n and no framework CSS types. The returned preview is
 * a plain `{ fontSize, lineHeight, fontWeight?, fontStyle?, color? }` object,
 * which is structurally assignable to both React's `CSSProperties` and Vue's
 * inline-style record, so neither adapter needs a cast. Name localization stays
 * in the adapters (they own the i18n `t()` boundary).
 * @packageDocumentation
 * @public
 */
import type { Editor } from '@docx-editor.dev/core/contracts/editor';

/**
 * One entry of `Editor.getDocumentStyles()` — the engine's document-style
 * summary the picker consumes. Derived from the contract, not re-declared.
 * @public
 */
export type DocumentStyleSummary = ReturnType<Editor['getDocumentStyles']>[number];

/**
 * Inline preview style for a paragraph-style dropdown item.
 * @public
 */
export interface StylePreviewProps {
  fontSize: string;
  lineHeight: string;
  fontWeight?: 'bold';
  fontStyle?: 'italic';
  color?: string;
}

/**
 * A resolved paragraph-style option, with extracted visual fields, in whatever
 * order the engine's catalog answered (standard gallery order, not `styles.xml`
 * order). Adapters add their own localized label on top of `name`.
 * @public
 */
export interface ResolvedStyleOption {
  styleId: string;
  name: string;
  priority: number;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
}

/** Dropdown preview sizes (px) for well-known styles. @public */
export const STYLE_PREVIEW_SIZES: Record<string, number> = {
  Title: 26,
  Subtitle: 18,
  Heading1: 24,
  Heading2: 18,
  Heading3: 16,
  Heading4: 14,
  Heading5: 13,
  Heading6: 13,
  Normal: 14,
};

/** Styles rendered bold in the dropdown preview by default. @public */
export const STYLE_DEFAULT_BOLD: ReadonlySet<string> = new Set([
  'Title',
  'Heading1',
  'Heading2',
  'Heading3',
]);

/** Default preview text color (hex, no `#`) for styles that don't set one. @public */
export const STYLE_DEFAULT_COLOR: Record<string, string> = { Subtitle: '666666' };

/** Google-Docs heading preview color. @public */
export const HEADING_COLOR = '#4a6c8c';

/**
 * Build the inline preview style for a style option. `fontSize` is in
 * half-points (OOXML); known styles use {@link STYLE_PREVIEW_SIZES} instead.
 * @public
 */
export function getStylePreviewProps(input: {
  styleId: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
}): StylePreviewProps {
  const known = STYLE_PREVIEW_SIZES[input.styleId];
  const fontSize = known
    ? `${known}px`
    : `${Math.min(Math.max(input.fontSize ? input.fontSize / 2 : 11, 11), 20)}px`;
  const props: StylePreviewProps = { fontSize, lineHeight: '1.3' };
  if (input.bold ?? STYLE_DEFAULT_BOLD.has(input.styleId)) props.fontWeight = 'bold';
  if (input.italic) props.fontStyle = 'italic';
  const color = input.color ?? STYLE_DEFAULT_COLOR[input.styleId];
  if (color) props.color = `#${color}`;
  else if (input.styleId.startsWith('Heading')) props.color = HEADING_COLOR;
  return props;
}

/** The standard `w:name` for a built-in heading: lowercase, with the level after it. */
const BUILT_IN_HEADING_NAME = /^heading ([1-9])$/;

/**
 * The label a picker shows for one paragraph style.
 *
 * Producers write built-in headings with a LOWERCASE `w:name` — `heading 4`, never
 * `Heading 4` — and a UI title-cases them. A picker printing `w:name` verbatim
 * reads `Heading 1, Heading 2, Heading 3, heading 4, heading 5` on any document defining
 * more than three, because only the first three have a localized label of their own.
 *
 * Built-in headings only. Every other name belongs to the document and is shown exactly
 * as it was authored, because a custom style's name is the user's own words.
 * @public
 */
export function paragraphStyleDisplayName(name: string, styleId: string): string {
  const label = name || styleId;
  const heading = BUILT_IN_HEADING_NAME.exec(label);
  return heading ? `Heading ${heading[1]}` : label;
}

/** A catalogue key for a built-in paragraph style. */
type BuiltInStyleKey =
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
 * The catalogue label for a built-in paragraph style, from its `w:name`, or null for any other
 * style. A document stores the English `w:name` of a built-in style whatever language wrote it,
 * so a picker in another locale needs the catalogue label. The match uses the name, not the
 * style id, because a style id can be localized (`Ttulo1`), and it ignores case (`heading 1`
 * and `Heading 1` both occur). The adapters call `t()` with the answer, so this file stays free
 * of i18n.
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

/**
 * Filter the engine's document-style summaries to the paragraph styles and
 * shape them for the picker, keeping the catalog's own order. The summary
 * carries no visibility field and this projection ignores its `preview`, so
 * every option shares the default priority and the preview falls back to the
 * well-known per-style sizes; the live picker (`ParagraphStyle`) reads
 * `preview` directly instead. Returns `[]` when there are no styles (adapters
 * fall back to presets).
 * @public
 */
export function resolveParagraphStyleOptions(
  styles: readonly DocumentStyleSummary[] | undefined
): ResolvedStyleOption[] {
  if (!styles || styles.length === 0) return [];
  return styles
    .filter((s) => s.type === 'paragraph' && !s.hidden && !s.semiHidden)
    .map((s) => ({
      styleId: s.styleId,
      name: paragraphStyleDisplayName(s.name, s.styleId),
      priority: 99,
    }));
}
