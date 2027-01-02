import { demoExporters } from '../../shared/menu-exporters';
// The FLAGSHIP demo: the provider-first composition API, end to end.
//
// Everything on screen is composed under `<DocxEditor.Root>`: the library's compound
// toolbar (the full default chrome registry), the library's compound MENU BAR (with a demo-owned row
// appended into File and the whole Help menu replaced), and a demo-owned header shell
// around them — brand, title, status, Open/New/Save buttons, the perf HUD — built from
// nothing but the public hooks (`useDocxEditor`, `useEditorEvent`, `useFontFamily`).
// Between them they show both halves of the contract: packaged chrome you customize in
// place, and arbitrary React that composes under Root.
//
// The library chrome's styling comes from the CORE stylesheet (`docx-toolbar` and
// `docx-menubar` families); this demo styles only its own header.

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  DocxEditor,
  LocaleProvider,
  useDocxEditor,
  useFonts,
  useEditorCaret,
  useEditorEvent,
  useEditorState,
  type EditorCaret,
} from '@docx-editor.dev/react';
// PRO: comments + tracked changes ship in @docx-editor.dev/pro. Register the
// review module on the Root and mount the pane; without the module the same
// document still opens (final-state view) and the review toolbar controls
// disable with the engine's own "requires the pro review module" reason.
import { browserSpellcheckModule, customNodesModule, reviewModule } from '@docx-editor.dev/pro';
import { drawingModule } from '@docx-editor.dev/pro/drawing';
import { hyphenationModule } from '@docx-editor.dev/pro/hyphenation';
import { DEMO_HYPHENATION_PATTERNS } from '../../shared/demo-hyphenation';
import { CustomNodeContextMenu, DocxEditorReview } from '@docx-editor.dev/pro/react';
import { useWebrtcCollaboration } from '@docx-editor.dev/pro/react/webrtc';
import { blankDocumentBytes } from '@docx-editor.dev/core/editor';
import { demoCatalog, demoDirection, demoLocale } from '../../shared/demo-language';
import { packagedFonts } from '@docx-editor.dev/fonts';
import { demoFonts } from '../../shared/demo-fonts';
import { emojiFonts } from '@docx-editor.dev/fonts/emoji';
import { googleFonts } from '@docx-editor.dev/fonts/google';
import { BrandLogo } from '../../shared/BrandLogo';
import { AdapterSwitcher } from '../../shared/AdapterSwitcher';
import { sourceUrlFor } from '../../shared/config';
import { DEMO_GITHUB_MARK } from '../../shared/demo-icons';
import { storedRulers, saveRulers, watchZoomCorner, DEMO_ZOOM_MODE } from '../../shared/demo-view';
import { DemoExportMenu } from './DemoExportMenu';
import { ReviewSettings, storedReviewPane, useStoredReviewPane } from './ReviewSettings';
import { DemoSidePanel, useChartPaneRequests } from './DemoSidePanel';
import { DemoIcon } from './DemoIcon';
import type { DemoPanelTab } from '../../shared/demo-tabs';
import { exampleText as t } from '../../shared/example-text';
import { DrawingsE2eBridge } from './DrawingsE2eBridge';
import { ReviewWritesE2eBridge } from './ReviewWritesE2eBridge';
import { keepCaret } from './demoButtons';
import { DemoHeaderButton } from './DemoHeaderButton';
import { CollaborationCaretLabelDemo, CollaborationControl } from './CollaborationDemo';
import {
  citationCardAt,
  CitationCardActions,
  CitationDialog,
  CitationPopover,
  DEMO_CITATION,
  type CitationCard,
  type CitationFormState,
} from './DemoCitation';

// ─────────────────────────────────────────────────────────────────────────────
// Shared bits
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The pro capabilities this demo registers. Modules are read once, when the instance is
 * built, so the array is hoisted: one rebuilt inline each render is ignored, not applied.
 * `reviewModule()` enables markup rendering, suggesting mode, and the review pane;
 * `customNodesModule` shows `defineCustomNode`: an inline content control tagged
 * `docx:citation?...` is recognized as a typed node carrying the payload above (open
 * e2e/fixtures/sdt-custom-tag-original.docx to see one). `drawingModule()` paints charts,
 * DrawingML diagrams saved without a drawing, glow and reflection effects, VML text paths, and
 * EMF/WMF pictures. `hyphenationModule()` hyphenates text in documents that turn on automatic
 * hyphenation, in each language of `DEMO_HYPHENATION_PATTERNS`. Each accepts `{ licenseKey }` —
 * optional while licensing is honor-system.
 */
const PRO_MODULES = [
  drawingModule(),
  hyphenationModule({ patterns: DEMO_HYPHENATION_PATTERNS }),
  // The example starts with the pane closed, so comments show as margin miniatures; the
  // header's settings panel saves other choices over that.
  reviewModule({ pane: storedReviewPane() }),
  // The browser's spellchecker and proofing extensions check the pages.
  browserSpellcheckModule(),
  customNodesModule({
    nodes: [DEMO_CITATION],
    // A payload comes from a file the sender wrote, so a mismatch is an ordinary property of an
    // ordinary document rather than a bug. The chip still renders; this is how the host finds
    // out its data is missing.
    onDiagnostic: (diagnostic) => {
      console.warn(`custom node ${diagnostic.name}: ${diagnostic.issues.join(', ')}`);
    },
  }),
];

/** Hand DOCX bytes to the browser as a download. */
function downloadDocx(bytes: ArrayBuffer | Uint8Array, name: string): void {
  // `BlobPart`, not `ArrayBuffer`: `saveForExport` answers a `Uint8Array`, and casting its
  // `.buffer` would hand the browser the whole backing store rather than the view — silently
  // corrupt for any view with an offset or a shorter length.
  const blob = new Blob([bytes as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

// ─────────────────────────────────────────────────────────────────────────────
// Perf HUD: keep the timing button opposite the zoom controls in either direction.
// ─────────────────────────────────────────────────────────────────────────────

/** `4.2ms` under ten, whole milliseconds above — small numbers are where tenths matter. */
const ms = (value: number) => `${value < 10 ? value.toFixed(1) : Math.round(value)}ms`;

/** The last pass's readout, pre-formatted; `key` makes value equality one compare. */
interface PerfRow {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  /** Plain-language explanation of what the metric tracks, shown as the row tooltip. */
  readonly tip: string;
  readonly muted?: boolean;
}

interface PerfReading {
  key: string;
  rows: readonly PerfRow[];
}

const PERF_TIPS = {
  layout:
    'Engine time placing paragraphs into pages for the last pass. placed N/M = paragraphs re-laid-out vs. total in the document; reused = pages carried over untouched from the previous layout.',
  paint: 'Engine time building and swapping the page DOM for the pages the pass changed.',
  selection: 'Engine time writing the model selection (caret/highlight) back into the browser.',
  frame:
    "Browser time from the commit to the frame it actually presented — the browser's own style, layout and composite after the DOM swap. Measured with a double requestAnimationFrame stamp.",
  input:
    'Keystroke to next paint, from the Event Timing API. delay = how long the event sat queued before its handler ran. The browser only reports events over 16ms, so quiet typing may not update this.',
  stale: 'Layout passes discarded because the document changed again before they could publish.',
  fonts:
    'Which measurer produced this layout. shaped = HarfBuzz over real font bytes (accurate wrap points); fixed = monospace estimate, the zero-config fallback.',
  rev: 'Document revision — the number of committed transactions this session.',
} as const;

/**
 * The surface perf readout: layout / paint / selection
 * timings with the reuse counters, straight off the surface's own `state().perf`.
 * `editor.surface` is the DocxEditorInstance escape hatch — fine for a demo HUD.
 *
 * `perf` is deliberately NOT part of the facade snapshot (it moves on every pass and
 * would break the snapshot identity contract), so the snapshot pattern can never see
 * it — the HUD reads the surface on its OWN clock instead: a re-read after commits
 * and selection moves (`useEditorEvent`), plus a light poll while expanded to catch
 * paint-only passes (scroll rematerialization) that fire no facade event at all.
 * The value-equality guard means re-renders track changed numbers, not the clock,
 * and the collapsed chip neither polls nor re-renders. Collapsed it is a small
 * circular document chip on the outline toggle's disc recipe.
 */
function PerfHud() {
  const editor = useDocxEditor();
  const [open, setOpen] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  const [reading, setReading] = useState<PerfReading | null>(null);

  // Browser-side numbers the engine cannot see: how long the browser took to PRESENT
  // the frame after a commit's DOM swap, and keystroke-to-paint via the Event Timing
  // API. Held in refs so measurement never re-renders on its own; `refresh` folds the
  // latest values into the reading.
  const frameMsRef = useRef<number | null>(null);
  const inputRef = useRef<{ readonly durationMs: number; readonly delayMs: number } | null>(null);

  const refresh = useCallback(() => {
    if (!openRef.current) return;
    const state = editor?.surface?.state();
    if (!state) return;
    const { perf } = state;
    const frameMs = frameMsRef.current;
    const input = inputRef.current;
    const fontState = editor?.fontMeasurement();
    const fontValue = fontState ? (fontState.resolving ? 'resolving…' : fontState.measurer) : '';
    const key = [
      perf.layoutMs,
      perf.paintMs,
      perf.selectionMs,
      perf.placed,
      perf.total,
      perf.reusedPages,
      perf.staleDiscards,
      state.revision,
      frameMs?.toFixed(1) ?? '',
      input ? `${input.durationMs.toFixed(0)}/${input.delayMs.toFixed(1)}` : '',
      fontValue,
    ].join('|');
    setReading((previous) => {
      if (previous?.key === key) return previous;
      const rows: PerfRow[] = [
        {
          id: 'layout',
          label: 'layout',
          value: `${ms(perf.layoutMs)} (placed ${perf.placed}/${perf.total}, reused ${perf.reusedPages})`,
          tip: PERF_TIPS.layout,
        },
        { id: 'paint', label: 'paint', value: ms(perf.paintMs), tip: PERF_TIPS.paint },
        {
          id: 'selection',
          label: 'selection',
          value: ms(perf.selectionMs),
          tip: PERF_TIPS.selection,
        },
      ];
      if (frameMs !== null) {
        rows.push({ id: 'frame', label: 'dom frame', value: ms(frameMs), tip: PERF_TIPS.frame });
      }
      if (input) {
        rows.push({
          id: 'input',
          label: 'input',
          value: `${ms(input.durationMs)} (delay ${ms(input.delayMs)})`,
          tip: PERF_TIPS.input,
        });
      }
      if (perf.staleDiscards > 0) {
        rows.push({
          id: 'stale',
          label: 'stale',
          value: String(perf.staleDiscards),
          tip: PERF_TIPS.stale,
        });
      }
      if (fontValue) {
        rows.push({
          id: 'fonts',
          label: 'fonts',
          value: fontValue,
          tip: PERF_TIPS.fonts,
          muted: fontValue === 'fixed',
        });
      }
      rows.push({
        id: 'rev',
        label: 'rev',
        value: String(state.revision),
        tip: PERF_TIPS.rev,
        muted: true,
      });
      return { key, rows };
    });
  }, [editor]);

  // Commit -> presented frame: stamped at the change event, resolved after two animation
  // frames (the first fires once the task's DOM work is done, the second after the frame
  // the browser actually painted).
  const measureFrame = useCallback(() => {
    if (!openRef.current) return;
    const began = performance.now();
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        frameMsRef.current = performance.now() - began;
        refresh();
      });
    });
  }, [refresh]);

  // Commits and selection moves re-read right away; the pass they announce may still
  // be in flight, and the poll below picks up its numbers when it lands.
  useEditorEvent('change', refresh);
  useEditorEvent('change', measureFrame);
  useEditorEvent('selectionChange', refresh);

  // Keystroke-to-paint, only while expanded. `durationThreshold` 16 is the API minimum;
  // entries report the full hardware-input -> next-paint span plus the queuing delay.
  useEffect(() => {
    if (!open) return undefined;
    if (
      typeof PerformanceObserver === 'undefined' ||
      !PerformanceObserver.supportedEntryTypes?.includes('event')
    ) {
      return undefined;
    }
    const observer = new PerformanceObserver((list) => {
      let latest: PerformanceEventTiming | null = null;
      for (const entry of list.getEntries() as PerformanceEventTiming[]) {
        if (entry.name === 'keydown' || entry.name === 'beforeinput' || entry.name === 'input') {
          latest = entry;
        }
      }
      if (latest) {
        inputRef.current = {
          durationMs: latest.duration,
          delayMs: latest.processingStart - latest.startTime,
        };
        refresh();
      }
    });
    observer.observe({ type: 'event', durationThreshold: 16 } as PerformanceObserverInit);
    return () => observer.disconnect();
  }, [open, refresh]);

  useEffect(() => {
    if (!open) return undefined;
    refresh();
    const id = window.setInterval(refresh, 500);
    return () => window.clearInterval(id);
  }, [open, refresh]);

  if (!editor) return null;
  return (
    <div
      className="absolute bottom-3 start-3 z-50 flex flex-col items-start gap-2"
      data-testid="composed-perf"
    >
      {open && reading ? (
        <dl
          className="m-0 whitespace-nowrap rounded-lg border border-[var(--doc-border)] bg-[var(--doc-surface)] px-3 py-2 text-[11.5px] leading-[18px] text-[var(--doc-text)] shadow-[var(--doc-shadow-lg)] [font-variant-numeric:tabular-nums]"
          role="status"
        >
          {reading.rows.map((row) => (
            <div key={row.id} className="flex cursor-help items-baseline gap-2.5" title={row.tip}>
              <dt className="w-16 flex-none text-[var(--doc-text-muted)]">{row.label}</dt>
              <dd className={`m-0${row.muted ? ' text-[var(--doc-text-muted)]' : ''}`}>
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      <button
        type="button"
        className="docx-outline-toggle"
        aria-label={open ? 'Hide performance metrics' : 'Show performance metrics'}
        title={open ? 'Hide performance metrics' : 'Show performance metrics'}
        aria-expanded={open}
        onMouseDown={keepCaret}
        onClick={() => setOpen((current) => !current)}
      >
        <svg viewBox="0 -960 960 960" width={18} height={18} aria-hidden="true">
          <path
            d="M320-240h320v-80H320v80Zm0-160h320v-80H320v80ZM240-80q-33 0-56.5-23.5T160-160v-640q0-33 23.5-56.5T240-880h320l240 240v480q0 33-23.5 56.5T720-80H240Zm280-520v-200H240v640h480v-440H520ZM240-800v200-200 640-640Z"
            fill="currentColor"
          />
        </svg>
      </button>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// The chrome under Root: the demo's top bar, and the library toolbar as a dock
// ─────────────────────────────────────────────────────────────────────────────

/** Save the document as a download named after the title. */
function useSaveDocument(title: string): () => void {
  const editor = useDocxEditor();
  return () => {
    void editor?.save().then((buffer) => {
      const base = title.trim() || 'document';
      downloadDocx(buffer, `${base}.docx`);
    });
  };
}

function EditorChrome({
  title,
  onTitleChange,
  onInsertCitation,
  showAdapterSwitcher,
  collaborating,
  collaborationControl,
  panelOpen,
  onTogglePanel,
}: {
  title: string;
  onTitleChange: (next: string) => void;
  onInsertCitation: (at: EditorCaret | null) => void;
  showAdapterSwitcher: boolean;
  collaborating: boolean;
  collaborationControl: ReactNode;
  panelOpen: boolean;
  onTogglePanel: () => void;
}) {
  const editor = useDocxEditor();
  // While a large file opens, the previous document is still mounted: Open and New wait.
  const opening = useEditorState((snapshot) => snapshot.isOpening === true);
  // Where the caret is, as a paragraph and an offset — the shape the write APIs take as
  // their `at`. `snapshot.selection` cannot answer this (it addresses paragraphs by id and
  // carries no offsets), and reading it used to mean reaching into `editor.surface`, an
  // escape hatch documented for chrome. The value is reference-stable, so capturing it in
  // a menu handler is safe.
  const caret = useEditorCaret();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [showPageSetup, setShowPageSetup] = useState(false);
  const saveDocument = useSaveDocument(title);
  // What an export is doing, beside the file name. It clears itself.
  const [status, setStatus] = useState('');
  useEffect(() => {
    if (!status) return undefined;
    const timer = window.setTimeout(() => setStatus(''), 2600);
    return () => window.clearTimeout(timer);
  }, [status]);

  const openFile = (file: File) => {
    if (collaborating) return;
    // The title follows the opened file, so the top bar names the document actually on
    // screen — and the download Save writes names itself after it too.
    onTitleChange(file.name.replace(/\.docx$/i, ''));
    void file.arrayBuffer().then((buffer) => {
      editor?.load(new Uint8Array(buffer));
    });
  };
  // A right-to-left interface starts new documents right to left, in the interface language.
  const newDocument = () => {
    const rtl = demoDirection() === 'rtl';
    const language = demoCatalog?._lang;
    if (!collaborating)
      editor?.load(
        blankDocumentBytes(
          rtl
            ? {
                direction: 'rtl',
                ...(typeof language === 'string' ? { bidiLanguage: language } : {}),
              }
            : {}
        )
      );
  };
  const busy = !editor || collaborating || opening;

  return (
    // The top bar sits on the canvas, as in the editor at docx-editor.dev. The formatting
    // toolbar is not here: it floats over the page column (`DocumentDock`).
    <div className="demo-chrome">
      <header className="demo-topbar">
        <div className="demo-topbar__brand">
          <BrandLogo byline={false} />
          {showAdapterSwitcher ? (
            <span className="demo-topbar__adapter">
              <AdapterSwitcher current="react" />
            </span>
          ) : null}
        </div>
        <span className="demo-topbar__divider" aria-hidden="true" />
        <div className="demo-file">
          <input
            className="demo-title"
            value={title}
            onChange={(event) => onTitleChange(event.target.value)}
            aria-label="Document title"
            spellCheck={false}
          />
          <span className="demo-file__ext" aria-hidden="true">
            .docx
          </span>
          <span className="demo-file__status" role="status" aria-live="polite">
            {status}
          </span>
        </div>

        {/* `DocxEditor.Menu` is the packaged bar: every row is a chrome slot, so it shares
            its label, icon, command and enabled state with the toolbar control for the same
            capability, and a row the engine cannot honour yet shows the engine's own reason.
            Two customizations demonstrate the ladder:

            - a demo-owned "New" row placed into the File menu by name;
            - the whole Help menu replaced in place, because documentation is the product's,
              not the library's.

            Open is handled by the demo (it owns the file input the Open button uses); Save
            routes to the same download the Save button runs. */}
        <DocxEditor.Menu
          className="demo-menubar"
          exporters={demoExporters}
          fileName={title}
          onOpen={collaborating ? undefined : () => fileInputRef.current?.click()}
          onSave={saveDocument}
          onPageSetup={() => setShowPageSetup(true)}
        >
          {/* preset={false}: the demo wants New BETWEEN Open and Save, and stating the
              order is clearer than merging into it. */}
          <DocxEditor.Menu.File preset={false}>
            <DocxEditor.Menu.Open />
            <DocxEditor.Menu.Row onSelect={newDocument} disabled={busy}>
              New
            </DocxEditor.Menu.Row>
            <DocxEditor.Menu.Save />
            <DocxEditor.Menu.Submenu labelKey="toolbar.export">
              <DocxEditor.Menu.ExportMarkdown />
              <DocxEditor.Menu.ExportPdf />
            </DocxEditor.Menu.Submenu>
            <DocxEditor.Menu.Print />
            <DocxEditor.Menu.Separator />
            <DocxEditor.Menu.PageSetup />
          </DocxEditor.Menu.File>
          {/* Row-level override: the packaged rows stay, one is swapped in place. */}
          <DocxEditor.Menu.Insert>
            <DocxEditor.Menu.Row
              icon={<span aria-hidden="true">✎</span>}
              onSelect={() => window.alert('A host action, in the packaged menu.')}
            >
              Clause library
            </DocxEditor.Menu.Row>
          </DocxEditor.Menu.Insert>
          {/* Help is the host's: drop the packaged report row, keep the menu. */}
          <DocxEditor.Menu.Help>
            <DocxEditor.Menu.ReportIssue hidden />
            <a
              className="docx-toolbar__menu-item docx-menubar__item"
              href="https://docx-editor.dev/docs"
              target="_blank"
              rel="noreferrer"
              role="menuitem"
            >
              <span className="docx-menubar__item-icon" aria-hidden="true" />
              <span className="docx-menubar__item-label">Documentation</span>
            </a>
          </DocxEditor.Menu.Help>
          {/* A menu the library knows nothing about, with the host's own id and label —
              here it carries the PRO custom-node insert. One call authors a tagged,
              contentLocked control at the caret: a recognized citation chip in this editor,
              and in other editors a control whose text cannot be typed over. */}
          <DocxEditor.Menu.Menu id="my-menu" label="My Menu">
            {/* `Menu.Group` is a real `role="group"` taking its heading as the accessible
                name, so rows a product ADDS are visibly its own without a hand-rolled
                heading breaking the menu's ownership of its items. */}
            <DocxEditor.Menu.Group label="Custom elements">
              <DocxEditor.Menu.Row
                onSelect={() => {
                  if (!editor) return;
                  // Capture the caret NOW: the dialog's inputs take focus, and inserting
                  // at "wherever the selection is by then" lands the chip wrong.
                  onInsertCitation(caret);
                }}
              >
                Insert citation
              </DocxEditor.Menu.Row>
            </DocxEditor.Menu.Group>
          </DocxEditor.Menu.Menu>
        </DocxEditor.Menu>

        <div className="demo-topbar__actions">
          <a
            className="demo-header-action demo-header-action--outline demo-source"
            href={sourceUrlFor('Vite')}
            target="_blank"
            rel="noreferrer"
            aria-label={t('demoTopbar.sourceTitle')}
            title={t('demoTopbar.sourceTitle')}
          >
            <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
              <path d={DEMO_GITHUB_MARK} />
            </svg>
            <span className="demo-header-action__label">{t('demoTopbar.source')}</span>
          </a>
          {/* Editing, suggesting, or viewing: the packaged control, alone in its own bar. */}
          <DocxEditor.Toolbar preset={false} className="demo-modebar">
            <DocxEditor.Toolbar.EditingMode />
          </DocxEditor.Toolbar>
          {collaborationControl}
          <span className="demo-topbar__divider" aria-hidden="true" />
          <DemoHeaderButton
            aria-label={t('demoTopbar.openDocx')}
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
          >
            <DemoIcon name="open" />
            <span className="demo-header-action__label">{t('demoTopbar.open')}</span>
          </DemoHeaderButton>
          <DemoHeaderButton aria-label={t('demoTopbar.new')} disabled={busy} onClick={newDocument}>
            <DemoIcon name="new" />
            <span className="demo-header-action__label">{t('demoTopbar.new')}</span>
          </DemoHeaderButton>
          <DemoExportMenu title={title} onStatus={setStatus} />
          {/* One toggle, always in this place: it shows the side panel and hides it. */}
          <DemoHeaderButton
            variant="icon"
            aria-expanded={panelOpen}
            aria-controls={panelOpen ? 'demo-side-panel' : undefined}
            aria-label={t(panelOpen ? 'demoTopbar.panelClose' : 'demoTopbar.panelOpen')}
            title={t(panelOpen ? 'demoTopbar.panelClose' : 'demoTopbar.panelOpen')}
            onClick={onTogglePanel}
          >
            <DemoIcon name={panelOpen ? 'panelClose' : 'panelOpen'} />
          </DemoHeaderButton>
        </div>
      </header>

      {/* Opening a document is a FILE READ the user drives — never a fetched URL. */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        style={{ display: 'none' }}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) openFile(file);
          // Cleared so choosing the SAME file twice fires a change event again.
          event.target.value = '';
        }}
      />

      {/* Offers a field update when the document asks for one on open. */}
      <DocxEditor.FieldUpdateNotice />

      {/* Explains a file that did not open, with an action to try another one. */}
      <DocxEditor.OpenFailure
        actions={() => (
          <DocxEditor.OpenFailure.Action
            variant="primary"
            dismiss
            onClick={() => fileInputRef.current?.click()}
          >
            Open another file
          </DocxEditor.OpenFailure.Action>
        )}
      />

      {/* File > Page setup: the library dialog, applied as one undo step. */}
      <DocxEditor.PageSetupDialog open={showPageSetup} onClose={() => setShowPageSetup(false)} />
    </div>
  );
}

/**
 * The library toolbar as a floating dock over the page column. Editing mode lives in the top
 * bar and zoom in the corner of the canvas, so the dock hides those two in place and keeps its
 * room for formatting.
 */
function DocumentDock({ title }: { title: string }) {
  const saveDocument = useSaveDocument(title);
  return (
    <div className="demo-dock">
      {/* The workspace shows DocxEditor.WriteLockNotice, so the bar does not repeat it. */}
      <DocxEditor.Toolbar className="demo-docbar" onSave={saveDocument} writeLockStatus={false}>
        <DocxEditor.Toolbar.EditingMode hidden />
        <DocxEditor.Toolbar.Zoom hidden />
      </DocxEditor.Toolbar>
    </div>
  );
}

/**
 * Work every editor instance needs, once, under the Root: the saved review settings, and the
 * Chart pane requests that open the side panel.
 */
function DemoEditorEffects({ onChartPane }: { onChartPane: (tab: DemoPanelTab) => void }) {
  useStoredReviewPane();
  useChartPaneRequests(onChartPane);
  return null;
}

/**
 * The context-fed horizontal ruler: the row under the dock, on the gray `--doc-bg`
 * canvas, centered over the page column. It follows an
 * open navigation pane on its own — the part reads the pane's published shift —
 * so this row carries no pane-aware class of its own.
 */
function RulerRow() {
  // NOT `aria-hidden`: the ruler carries four operable indent sliders, and hiding the row
  // from assistive tech would hide them along with it.
  return (
    <div className="demo-ruler-row">
      <DocxEditor.HorizontalRuler />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// The demo surface
// ─────────────────────────────────────────────────────────────────────────────

// `?lang=ar` (or any shipped locale code) translates the chrome; the settings panel sets it.
// Under `LocaleProvider` the library parts mirror on their own for a right-to-left catalog;
// the demo's own header is not a library part, so the wrapper takes the catalog direction.
// Regional settings (dates, measurement unit) follow the interface language.
const DEMO_LOCALE = demoLocale();

interface DemoProps {
  fixtureUrl: string;
  bytes: Uint8Array | undefined;
  loadError: Error | null;
}

type DemoRoom = Pick<
  ReturnType<typeof useWebrtcCollaboration>,
  'document' | 'modules' | 'session' | 'pending' | 'connect' | 'leave'
>;

export function ComposedEditorDemo(props: DemoProps) {
  // `unsyncedChanges` changes on each edit and acknowledgment. These controls
  // only need the room, its lifecycle, and the document. Keep their props stable.
  const room = useWebrtcCollaboration({ modules: PRO_MODULES });
  const { modules, session, pending, connect, leave } = room;
  return (
    <DemoSurface
      {...props}
      // In a room, the session supplies the document. After it, this holds the bytes to keep.
      document={session ? null : room.document}
      modules={modules}
      session={session}
      pending={pending}
      connect={connect}
      leave={leave}
    />
  );
}

const DemoSurface = memo(function DemoSurface({
  fixtureUrl,
  bytes,
  loadError,
  ...collaboration
}: DemoProps & DemoRoom) {
  const showAdapterSwitcher =
    Boolean(import.meta.env.DEV) || import.meta.env.VITE_ENABLE_FRAMEWORK_SWITCHER === 'true';
  const [colorMode, setColorMode] = useState<'light' | 'dark'>('light');
  // Named after the document it opens with, and after whichever file is opened later.
  const [title, setTitle] = useState(
    () =>
      fixtureUrl
        .split('/')
        .pop()
        ?.replace(/\.docx$/i, '') ?? 'Document'
  );
  const [showOutline, setShowOutline] = useState(false);
  // The rulers are off, as in the studio at docx-editor.dev; Settings turns them on.
  const [rulers, setRulers] = useState(storedRulers);
  const changeRulers = useCallback((show: boolean) => {
    setRulers(show);
    saveRulers(show);
  }, []);
  // The side panel: closed at first, on the Settings tab when opened. Insert > Chart and
  // Edit chart open it on the Chart tab (`DemoEditorEffects`).
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<DemoPanelTab>('settings');
  const showPanel = useCallback((tab: DemoPanelTab) => {
    setPanelTab(tab);
    setPanelOpen(true);
  }, []);
  // The citation details card, owned HERE so both openers share it: a click on the chip
  // (`CustomNodeChrome.onNodeClick`) and the context menu's Edit row (`onEditNode`).
  const [citationCard, setCitationCard] = useState<CitationCard | null>(null);
  const closeCitationCard = useCallback(() => setCitationCard(null), []);
  // The insert/edit FORM — My Menu inserts at the captured caret, the context menu's
  // Edit row rewrites the node in place via `updateCustomNode`.
  const [citationForm, setCitationForm] = useState<CitationFormState | null>(null);
  const closeCitationForm = useCallback(() => setCitationForm(null), []);

  // The parent fetches the fixture while this component loads.
  // The engine calls the resolvers after the parse with the
  // families this fixture declares. A family loads when the document names it, or when it
  // is the document's default face — Calibri here, so Carlito comes along whatever the
  // fixture says. What it avoids is loading all five eager families up front.
  //
  // ORDER IS PRECEDENCE, and this direction is the point. `packagedFonts()` answers first
  // from bytes inside `@docx-editor.dev/fonts`, so a document naming Calibri never touches
  // the network. `googleFonts()` sees what the packaged origin already covers and fetches
  // only the rest, so composing the two never downloads the same face twice. Reverse them
  // and a local byte would lose to a CDN round trip.
  //
  // The catalog IS a third party: naming a family the bundle does not carry costs a
  // request to jsdelivr. The family name never becomes part of that URL — it is a lookup
  // key against a closed, commit-pinned catalog — and a failed fetch degrades to the fixed
  // measurer rather than breaking the document.
  //
  // `cjk: true` serves the East Asian families (SimSun, MS Mincho, Malgun Gothic, and their
  // localized names) with one regional Noto Sans face each, only when the document names
  // one. They load in the background: the first paint never waits for 4-8 MB faces, and
  // the document lays out again when they arrive.
  //
  // Give the opening page a chance to use its packaged faces before it appears.
  // Keep the catalog available even when downloads stall.
  const origins = useFonts(packagedFonts(), googleFonts({ cjk: true }), emojiFonts());
  const fonts = useMemo(() => demoFonts(origins), [origins]);

  const activeDocument = collaboration.session ? null : (collaboration.document ?? bytes);

  return (
    <LocaleProvider {...(demoCatalog ? { i18n: demoCatalog } : {})}>
      <div
        className={`docx-editor demo-app${colorMode === 'dark' ? ' dark' : ''}`}
        data-testid="composed-mount"
        dir={demoDirection()}
      >
        {loadError ? (
          // A failed fetch is NOT a loading state: it is terminal, and routing it through
          // the polite live region would announce it as progress. Its own assertive region.
          <div className="demo-loading" role="alert">
            {`Could not load the document: ${loadError.message}`}
          </div>
        ) : (
          // Authoring is ambient: comments and tracked changes take their `@w:author` from
          // `author`, the way the Office.js API sources it from context. A real app supplies
          // the signed-in user; a demo supplies a name so replies can be written at all.
          //
          // In a room that name is the one the author typed when they joined. Two names for one
          // person is a bug the document keeps: the room showed "Timur" while every comment they
          // wrote was signed "Demo Reviewer", and `@w:author` is what a reviewer opening the file
          // elsewhere reads months later.
          <DocxEditor.Root
            key={collaboration.session?.documentId ?? 'local-document'}
            {...(activeDocument ? { document: activeDocument } : {})}
            author={collaboration.session?.identity.name ?? 'Demo Reviewer'}
            // The demo always opens ready to type: without an explicit mode, a document
            // carrying `w:trackRevisions` opens in suggesting (the Root follows the file).
            mode="edit"
            {...(DEMO_LOCALE ? { locale: DEMO_LOCALE } : {})}
            zoomMode={DEMO_ZOOM_MODE}
            modules={collaboration.modules}
            fonts={fonts}
            onFontError={(error) => console.warn(`[fonts] ${error.code}: ${error.message}`)}
          >
            <DemoEditorEffects onChartPane={showPanel} />
            <EditorChrome
              title={title}
              onTitleChange={setTitle}
              panelOpen={panelOpen}
              onTogglePanel={() => setPanelOpen((open) => !open)}
              onInsertCitation={(at) => setCitationForm({ mode: 'insert', at })}
              showAdapterSwitcher={showAdapterSwitcher}
              collaborating={collaboration.session !== null}
              collaborationControl={
                <CollaborationControl
                  session={collaboration.session}
                  pending={collaboration.pending}
                  connect={collaboration.connect}
                  leave={collaboration.leave}
                />
              }
            />
            {/* The workspace: the page column with its dock, and the side panel beside it. */}
            <div className="demo-workspace">
              <section ref={watchZoomCorner} className="demo-docpane" aria-label="Document">
                <DocumentDock title={title} />
                {/* Fills below the toolbar while the pages after the first ones load. */}
                <DocxEditor.LoadingBar />
                {rulers ? <RulerRow /> : null}
                {/* The viewport stays FULL-WIDTH so the vertical ruler (an absolute
              child of the scroll container, pinned at left: 0) never moves. The
              navigation pane floats over the gutter to the LEFT of the centered
              page and moves the document only when the window is too narrow to
              hold both — it owns that measurement, so the demo supplies nothing
              but the positioned row it anchors to. */}
                <div className="demo-main">
                  <DocxEditor.Navigation
                    open={showOutline}
                    onOpenChange={setShowOutline}
                    paneWidth={280}
                  />
                  <DocxEditor.Viewport className="demo-viewport">
                    {/* The vertical ruler rides INSIDE the scroll container as an
                  absolutely positioned child, so it scrolls with the document and
                  its top offset lines up with the first page's top edge. */}
                    {rulers ? (
                      <div className="demo-vruler">
                        <DocxEditor.VerticalRuler />
                      </div>
                    ) : null}
                    {/* Furniture / note chrome — sugar `<DocxEditor chrome>` mounts these; a
                  composed tree must place them by name or enter/exit has no overlay UI. */}
                    <DocxEditor.HeaderFooterChrome />
                    <DocxEditor.NotesChrome />
                    <DocxEditor.Content />
                    {/* The right-click menu, with the PRO custom-node section on top: pointing
                  at a citation chip shows its data and "Edit Citation" above the packaged
                  rows. Chips are content-locked, so the menu is the editing entry point. */}
                    <DocxEditor.ContextMenu>
                      <CustomNodeContextMenu
                        onEditNode={(node) =>
                          node.nodeId
                            ? setCitationForm({
                                mode: 'edit',
                                nodeId: node.nodeId,
                                data: node.data,
                              })
                            : setCitationCard(citationCardAt(node, 'open'))
                        }
                      />
                    </DocxEditor.ContextMenu>
                    {/* The menu that a row, column, or table grip opens, from the same parts. */}
                    <DocxEditor.TableMenu />
                    <DrawingsE2eBridge />
                    <ReviewWritesE2eBridge />
                    {/* Custom remote-caret labels (PRO): the engine positions and colours each
                  label, the demo renders its content — name plus a live page count read
                  through `useEditorState`, proving the label runs inside the provider
                  tree with the opened document in reach. */}
                    <CollaborationCaretLabelDemo session={collaboration.session} />
                    {/* The link popover. Inside the viewport so it stays with the page while
                  scrolling. `<DocxEditor>` mounts it for you; a composition like this one
                  places it by name, exactly like the rulers above. */}
                    <DocxEditor.HyperLink />
                    <DocxEditor.Equation />
                    {/* The review rail (PRO): tracked changes and comments as cards beside the
                  page, with accept / reject / reply. Imported from
                  `@docx-editor.dev/pro/react` and enabled by the `reviewModule()` on the
                  Root. Inside the viewport for the same reason as the popover — it
                  scrolls with the document rather than chasing it. */}
                    <DocxEditorReview card={{ className: 'demo-review-card' }}>
                      {/* Host content inside every card: `useReviewItem()` scopes it to
                    citation cards, the packaged parts stay. A custom node's card carries
                    `data-node-name`, so `demo-review-card[data-node-name='citation']`
                    styles citations without inspecting its own children to find them. */}
                      <CitationCardActions />
                    </DocxEditorReview>
                  </DocxEditor.Viewport>
                  {/* Absolute in `.demo-main`, the positioned row. Placed inside the viewport, it would
                still render into this row, so it never scrolls away with the pages. */}
                  <DocxEditor.PageNumber />
                  {/* Why edits are refused at the caret (viewing mode, protection, a locked
                control), pinned over the bottom of the workspace like the page number. */}
                  <DocxEditor.WriteLockNotice />
                  {/* Why the last key, paste, or command was refused, in the same place. */}
                  <DocxEditor.RefusalNotice />
                  {/* The library's loading overlay, pinned over the workspace (`.demo-main` is
                the positioned ancestor). Zero conditions wired here: the engine opens a
                big file behind one painted frame and reports `isOpening`, so picking a
                large document through Open DOCX shows this screen instead of freezing
                on the old one. It renders nothing while the document is on screen. */}
                  <DocxEditor.Loading overlay />
                  {/* Floating diagnostics chrome, above the overlay panels. */}
                  <PerfHud />
                  <CitationPopover
                    card={citationCard}
                    onOpen={setCitationCard}
                    onClose={closeCitationCard}
                  />
                  {citationForm ? (
                    <CitationDialog form={citationForm} onClose={closeCitationForm} />
                  ) : null}
                </div>
                {/* Zoom, in the corner of the canvas. */}
                <DocxEditor.Toolbar preset={false} className="demo-zoombar">
                  <DocxEditor.Toolbar.Zoom />
                </DocxEditor.Toolbar>
              </section>
              {panelOpen ? (
                <>
                  {/* Where the panel covers the page, a press beside it closes it. */}
                  <button
                    type="button"
                    className="demo-scrim"
                    tabIndex={-1}
                    aria-hidden="true"
                    onClick={() => setPanelOpen(false)}
                  />
                  <DemoSidePanel
                    tab={panelTab}
                    onTabChange={setPanelTab}
                    onClose={() => setPanelOpen(false)}
                    settings={
                      <ReviewSettings
                        colorMode={colorMode}
                        onColorModeChange={setColorMode}
                        rulers={rulers}
                        onRulersChange={changeRulers}
                      />
                    }
                  />
                </>
              ) : null}
            </div>
            {/* Late font warnings must not move the page under the reader. */}
            <DocxEditor.FontNotice />
          </DocxEditor.Root>
        )}
      </div>
    </LocaleProvider>
  );
});
