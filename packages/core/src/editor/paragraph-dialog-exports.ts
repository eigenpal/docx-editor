// The Paragraph dialog draft helpers the adapters use, re-exported from `index.ts` as one
// group. A name joins the public API only when it is listed here. `TWIPS_PER_INCH` comes from
// the ruler module through `index.ts`.
export {
  twipsToInches,
  formatInches,
  inchesToTwips,
  type TabAlignment,
  type TabLeaderName,
  TAB_ALIGNMENT_LABELS,
  type SpecialIndent,
  specialOf,
  signedFirstLineOf,
  type ParagraphDialogFields,
  seedFields,
  type ParagraphDialogMixed,
  type ParagraphFlagKey,
  NO_MIXED_FIELDS,
  mixedFieldsOf,
  sameTabStops,
  changedFields,
  alignmentAfterDirectionChange,
  DEFAULT_SPECIAL_INDENT_TWIPS,
  lineSpacingLimits,
  clampLineSpacingValue,
  specialByAfterKindChange,
  withTabStop,
  trapTabWithin,
} from './paragraph-dialog-fields.ts';
