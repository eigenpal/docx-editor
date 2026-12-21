import {
  createDialogParts,
  useDialogDocument,
  DialogFrame,
  type DialogCustomizationProps,
  type UseDialogReturn,
} from './dialog-parts';
// The Page Setup dialog as a context-fed part (`DocxEditor.PageSetupDialog`).
//
// Size preset, orientation and margins — the fields a Page Setup dialog
// exposes — read from `usePageSetup()`. Apply writes the changed fields back as ONE
// `setPageSetup` command, so the whole dialog is a single undo step. The host
// owns visibility (`open`/`onClose`); the engine owns everything else.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useTranslation } from '../i18n';
import { usePageSetup } from './usePageSetup';
import {
  isComposingKeyEvent,
  formatMeasurement,
  isHTMLElementNode,
  MEASUREMENT_UNIT_LABELS,
  pageSetupDialogChanges,
  pageSetupDialogDraft,
  twipsToMeasurement,
  type PageSetupDialogDraft,
} from '@docx-editor.dev/core/editor';
import { useMeasurementUnit } from './measurement-unit-context';
import { MeasurementInput } from './MeasurementInput';

/**
 * Common page sizes in twips, PORTRAIT-normalized (width < height). Matching tolerates
 * ±20 twips and ignores orientation, so a landscape A4 still reads as "A4".
 */
const PAGE_SIZES = [
  { labelKey: 'dialogs.pageSetup.pageSizeNames.letter' as const, width: 12240, height: 15840 },
  { labelKey: 'dialogs.pageSetup.pageSizeNames.a4' as const, width: 11906, height: 16838 },
  { labelKey: 'dialogs.pageSetup.pageSizeNames.legal' as const, width: 12240, height: 20160 },
  { labelKey: 'dialogs.pageSetup.pageSizeNames.a3' as const, width: 16838, height: 23811 },
  { labelKey: 'dialogs.pageSetup.pageSizeNames.a5' as const, width: 8391, height: 11906 },
  { labelKey: 'dialogs.pageSetup.pageSizeNames.b5' as const, width: 9979, height: 14175 },
  { labelKey: 'dialogs.pageSetup.pageSizeNames.executive' as const, width: 10440, height: 15120 },
] as const;

/** 22 in, the largest margin the field offers. */
const MAX_MARGIN_TWIPS = 31680;

function findPageSizeIndex(w: number, h: number): number {
  const pw = Math.min(w, h);
  const ph = Math.max(w, h);
  return PAGE_SIZES.findIndex(
    (size) => Math.abs(size.width - pw) < 20 && Math.abs(size.height - ph) < 20
  );
}

/** Props for `DocxEditor.PageSetupDialog`. @public */
export interface DocxEditorPageSetupDialogProps extends DialogCustomizationProps {
  /** Whether the dialog is shown. The host owns this state. */
  open: boolean;
  /** Called on Cancel, Escape, overlay click, and after a successful Apply. */
  onClose: () => void;
}

const DEFAULT_WIDTH = 12240;
const DEFAULT_HEIGHT = 15840;
const DEFAULT_MARGIN = 1440;

/**
 * Page Setup dialog: size preset, orientation, and margins in the Root's measurement unit.
 * Reads the section through `usePageSetup()`. Apply writes only the changed fields, as one
 * undoable command, so "Whole document" keeps the other values of each section.
 *
 * @public
 */
function PageSetupDialogRoot({
  open,
  onClose,
  className,
  style,
  children,
  preset = true,
}: DocxEditorPageSetupDialogProps): ReactElement | null {
  const { t } = useTranslation();
  const validDocument = useDialogDocument(open, onClose);
  const { pageSetup, isEnabled, apply } = usePageSetup();
  // Display only: the draft stays in twips, and only the fields convert.
  const { unit, locale } = useMeasurementUnit();
  const unitLabel = t(MEASUREMENT_UNIT_LABELS[unit]);
  const [pageWidth, setPageWidth] = useState(DEFAULT_WIDTH);
  const [pageHeight, setPageHeight] = useState(DEFAULT_HEIGHT);
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('portrait');
  const [marginTop, setMarginTop] = useState(DEFAULT_MARGIN);
  const [marginBottom, setMarginBottom] = useState(DEFAULT_MARGIN);
  const [marginLeft, setMarginLeft] = useState(DEFAULT_MARGIN);
  const [marginRight, setMarginRight] = useState(DEFAULT_MARGIN);
  const [refused, setRefused] = useState(false);
  const [scope, setScope] = useState<'document' | 'section'>('document');
  const panelRef = useRef<HTMLDialogElement | null>(null);

  // Seed the form from the document when the dialog OPENS — not on every section tick,
  // or a concurrent edit would fight the user's typing. `'loading'` covers a dialog
  // mounted open before the document finishes loading: the first non-null section
  // re-seeds once, so Apply can never stamp placeholder defaults over a real document.
  const seeded = useRef<'no' | 'loading' | 'yes'>('no');
  // The values the form opened with. Apply sends only the fields that differ from them, so
  // "Whole document" does not copy this section's other values to sections that differ.
  const initial = useRef<PageSetupDialogDraft | null>(null);
  // True when the dialog closes after OK: the frame then focuses the document, so typing and
  // undo work at once. Cancel and Escape focus the control that opened the dialog.
  const returnToDocument = useRef(false);
  useEffect(() => {
    if (!open) {
      seeded.current = 'no';
      // After the frame's cleanup has read it: a host that keeps the dialog mounted reuses it.
      returnToDocument.current = false;
      return;
    }
    // A document unload while open (host called `load()`) drops the section to null:
    // forget the seed so the NEXT document's section re-seeds instead of the old one
    // being stamped over it.
    if (seeded.current === 'yes' && pageSetup === null) {
      seeded.current = 'no';
      return;
    }
    if (seeded.current === 'yes' || (seeded.current === 'loading' && pageSetup === null)) return;
    setRefused(false);
    const seed = pageSetupDialogDraft(pageSetup);
    initial.current = seed;
    setPageWidth(seed.pageWidthTwips);
    setPageHeight(seed.pageHeightTwips);
    setOrientation(seed.orientation);
    setMarginTop(seed.marginTopTwips);
    setMarginBottom(seed.marginBottomTwips);
    setMarginLeft(seed.marginLeftTwips);
    setMarginRight(seed.marginRightTwips);
    setScope('document');
    seeded.current = pageSetup === null ? 'loading' : 'yes';
  }, [open, pageSetup]);

  // Focus the panel on open so Escape works before any field is clicked.

  const handlePageSizeChange = useCallback(
    (index: number) => {
      const size = PAGE_SIZES[index];
      if (!size) return;
      // Presets are portrait-normalized; the current orientation decides the stored order.
      setPageWidth(orientation === 'landscape' ? size.height : size.width);
      setPageHeight(orientation === 'landscape' ? size.width : size.height);
    },
    [orientation]
  );

  const handleOrientationChange = useCallback(
    (next: 'portrait' | 'landscape') => {
      if (next === orientation) return;
      setOrientation(next);
      setPageWidth(pageHeight);
      setPageHeight(pageWidth);
    },
    [orientation, pageWidth, pageHeight]
  );

  const handleApply = useCallback(() => {
    if (!isEnabled) return;
    if (!validDocument()) {
      onClose();
      return;
    }
    // A refused write (margins that swallow the page) keeps the dialog OPEN: `apply`
    // is honest about op-layer rejections, so closing here would claim success.
    const draft: PageSetupDialogDraft = {
      pageWidthTwips: pageWidth,
      pageHeightTwips: pageHeight,
      orientation,
      marginTopTwips: marginTop,
      marginRightTwips: marginRight,
      marginBottomTwips: marginBottom,
      marginLeftTwips: marginLeft,
    };
    const changes = initial.current ? pageSetupDialogChanges(initial.current, draft) : draft;
    // Nothing changed: there is nothing to write, and the engine refuses an empty command.
    const accepted = Object.keys(changes).length === 0 || apply({ ...changes, scope });
    setRefused(!accepted);
    if (!accepted) return;
    returnToDocument.current = true;
    onClose();
  }, [
    isEnabled,
    validDocument,
    apply,
    pageWidth,
    pageHeight,
    orientation,
    marginTop,
    marginRight,
    marginBottom,
    marginLeft,
    scope,
    onClose,
  ]);

  if (!open) return null;

  const sizeIndex = findPageSizeIndex(pageWidth, pageHeight);

  const marginRow = (
    labelKey: 'top' | 'bottom' | 'left' | 'right',
    value: number,
    set: (twips: number) => void
  ) => (
    <div
      data-docx-part="field"
      data-docx-field={`margin${labelKey[0]!.toUpperCase()}${labelKey.slice(1)}`}
      className="docx-dialog__row"
    >
      <label className="docx-dialog__label">{t(`dialogs.pageSetup.${labelKey}`)}</label>
      <MeasurementInput
        className="docx-dialog__input"
        min={0}
        max={twipsToMeasurement(MAX_MARGIN_TWIPS, unit)}
        step={0.1}
        unit={unit}
        twips={value}
        onLengthChange={(twips) => set(Math.max(0, twips))}
        aria-label={t(`dialogs.pageSetup.${labelKey}`)}
      />
      <span className="docx-dialog__unit">{unitLabel}</span>
    </div>
  );

  const values: PageSetupDialogFields = {
    pageWidth,
    pageHeight,
    orientation,
    marginTop,
    marginBottom,
    marginLeft,
    marginRight,
    scope,
  };
  const setters = {
    pageWidth: setPageWidth,
    pageHeight: setPageHeight,
    orientation: handleOrientationChange,
    marginTop: setMarginTop,
    marginBottom: setMarginBottom,
    marginLeft: setMarginLeft,
    marginRight: setMarginRight,
    scope: setScope,
  };
  const state: UsePageSetupDialogReturn = {
    values,
    setValue(name, value) {
      (setters[name] as (next: typeof value) => void)(value);
    },
    errors: refused ? { form: t('dialogs.paragraph.refused') } : {},
    isEnabled,
    apply: handleApply,
    cancel: onClose,
  };
  return (
    <DialogFrame
      kind="pageSetup"
      className={className}
      style={style}
      panelRef={panelRef}
      returnToDocument={returnToDocument}
      label={t('dialogs.pageSetup.title')}
      onClose={onClose}
      onKeyDown={(event) => {
        if (isComposingKeyEvent(event.nativeEvent)) return;
        if (event.key === 'Escape') onClose();
        if (
          event.key === 'Enter' &&
          isHTMLElementNode(event.target) &&
          event.target.localName === 'input' &&
          isEnabled
        ) {
          event.preventDefault();
          handleApply();
        }
      }}
    >
      <parts.Composition
        state={state}
        preset={preset}
        defaults={
          <>
            <div data-docx-part="header" className="docx-dialog__header">
              <span data-docx-part="title" className="docx-dialog__title">
                {t('dialogs.pageSetup.title')}
              </span>
            </div>

            <div data-docx-part="body" className="docx-dialog__body">
              <div className="docx-dialog__section-label">{t('dialogs.pageSetup.pageSize')}</div>

              <div data-docx-part="field" data-docx-field="pageSize" className="docx-dialog__row">
                <label className="docx-dialog__label">{t('dialogs.pageSetup.sizeLabel')}</label>
                <select
                  className="docx-dialog__select"
                  value={sizeIndex}
                  onChange={(event) => handlePageSizeChange(Number(event.target.value))}
                  aria-label={t('dialogs.pageSetup.sizeLabel')}
                >
                  {PAGE_SIZES.map((size, index) => (
                    <option key={size.labelKey} value={index}>
                      {t('dialogs.pageSetup.pageSizeOption', {
                        name: t(size.labelKey),
                        width: formatMeasurement(size.width, unit, locale),
                        height: formatMeasurement(size.height, unit, locale),
                        unit: unitLabel,
                      })}
                    </option>
                  ))}
                  {sizeIndex < 0 && <option value={-1}>{t('dialogs.pageSetup.custom')}</option>}
                </select>
              </div>

              <div
                data-docx-part="field"
                data-docx-field="orientation"
                className="docx-dialog__row"
              >
                <label className="docx-dialog__label">{t('dialogs.pageSetup.orientation')}</label>
                <select
                  className="docx-dialog__select"
                  value={orientation}
                  onChange={(event) =>
                    handleOrientationChange(event.target.value as 'portrait' | 'landscape')
                  }
                  aria-label={t('dialogs.pageSetup.orientation')}
                >
                  <option value="portrait">{t('dialogs.pageSetup.portrait')}</option>
                  <option value="landscape">{t('dialogs.pageSetup.landscape')}</option>
                </select>
              </div>

              <div className="docx-dialog__section-label docx-dialog__section-label--spaced">
                {t('dialogs.pageSetup.margins')}
              </div>
              {marginRow('top', marginTop, setMarginTop)}
              {marginRow('bottom', marginBottom, setMarginBottom)}
              {marginRow('left', marginLeft, setMarginLeft)}
              {marginRow('right', marginRight, setMarginRight)}

              <div data-docx-part="field" data-docx-field="scope" className="docx-dialog__row">
                <label className="docx-dialog__label">{t('dialogs.pageSetup.applyTo')}</label>
                <select
                  className="docx-dialog__select"
                  value={scope}
                  onChange={(event) => setScope(event.target.value as 'document' | 'section')}
                  aria-label={t('dialogs.pageSetup.applyTo')}
                >
                  <option value="document">{t('dialogs.pageSetup.applyToDocument')}</option>
                  <option value="section">{t('dialogs.pageSetup.applyToSection')}</option>
                </select>
              </div>
            </div>

            <div data-docx-part="footer" className="docx-dialog__footer">
              <span data-docx-part="error" role="alert" className="docx-dialog__error">
                {refused ? t('dialogs.paragraph.refused') : null}
              </span>
              <button
                type="button"
                className="docx-dialog__button docx-dialog__cancel"
                data-docx-part="cancel"
                onClick={onClose}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="docx-dialog__button docx-dialog__apply"
                disabled={!isEnabled}
                data-docx-part="apply"
                onClick={handleApply}
              >
                {t('common.apply')}
              </button>
            </div>
          </>
        }
      >
        {children}
      </parts.Composition>
    </DialogFrame>
  );
}

/** Draft page dimensions and margins use twips. @public */
export interface PageSetupDialogFields {
  pageWidth: number;
  pageHeight: number;
  orientation: 'portrait' | 'landscape';
  marginTop: number;
  marginBottom: number;
  marginLeft: number;
  marginRight: number;
  scope: 'document' | 'section';
}
/** Page Setup draft and actions. @public */
export interface UsePageSetupDialogReturn extends UseDialogReturn<PageSetupDialogFields> {}
const parts = createDialogParts<
  Exclude<keyof PageSetupDialogFields, 'pageWidth' | 'pageHeight'> | 'pageSize',
  UsePageSetupDialogReturn
>();
/**
 * Read the enclosing Page Setup dialog draft.
 *
 * Call it in a child of the dialog. It does not open the dialog. To open the dialog from your
 * own toolbar, keep its `open` state and render `DocxEditor.PageSetupDialog` with `open` and
 * `onClose`. Take the button's enabled state from `usePageSetup().isEnabled`.
 *
 * @public
 */
export function usePageSetupDialog(): UsePageSetupDialogReturn {
  return parts.useState();
}
/** Page Setup with replaceable controls and layout. @public */
export const DocxEditorPageSetupDialog = Object.assign(PageSetupDialogRoot, {
  Header: parts.Header,
  Title: parts.Title,
  Body: parts.Body,
  Footer: parts.Footer,
  Apply: parts.Apply,
  Cancel: parts.Cancel,
  Error: parts.Error,
  Field: parts.Field,
});
