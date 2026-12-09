// Paginated React editor harness for table-editing Playwright acceptance (Task 12).
//
// Activated with `?e2e=1&fixture=table-editing-nested.docx`. Publishes
// `window.__DOCX_EDITOR_E2E__` over real Editor APIs — no test-only mutation paths.

import { useEffect, useRef } from 'react';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import { DocxEditor, useDocxEditor, useDocxSource } from '@docx-editor.dev/react';
// FONTS ARE EAGER HERE, deliberately, unlike the demos. `packagedFonts()` resolves after
// the parse and the editor re-paginates when the faces land, which inside a benchmark is a
// surface remount in the middle of the measurement and an "open to ready" that reports
// ready before the document is measured with its real fonts. `defaultFonts` settles before
// the first layout, so every run measures the same thing.
import { defaultFonts } from '@docx-editor.dev/fonts';
import { browserSpellcheckModule } from '@docx-editor.dev/pro';
import { createDocxEditorE2EHook } from './table-editing-e2e-hook.ts';
import {
  installProofingExtensionSimulator,
  PROOFING_APPLY_STRATEGIES,
  type ProofingApplyStrategy,
  type ProofingExtensionSimulator,
} from '../../../shared/proofing-extension-simulator.ts';

declare global {
  interface Window {
    __PROOFING_SIMULATOR__?: ProofingExtensionSimulator;
  }
}

// `&spellcheck=1` registers the browser spellcheck module. `&proofingSim=<strategy>` also
// installs the proofing extension simulator with that fix strategy.
const params = new URLSearchParams(window.location.search);
const SPELLCHECK_MODULES =
  params.get('spellcheck') === '1' ? [browserSpellcheckModule()] : undefined;
const simulatorStrategy = PROOFING_APPLY_STRATEGIES.find(
  (strategy) => strategy === params.get('proofingSim')
) as ProofingApplyStrategy | undefined;

function E2EBridge() {
  const editor = useDocxEditor();
  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;

  useEffect(() => {
    window.__DOCX_EDITOR_E2E__ = createDocxEditorE2EHook(() => editorRef.current);
    const simulator = simulatorStrategy
      ? installProofingExtensionSimulator({ strategy: simulatorStrategy })
      : undefined;
    if (simulator) window.__PROOFING_SIMULATOR__ = simulator;
    return () => {
      delete window.__DOCX_EDITOR_E2E__;
      simulator?.dispose();
      delete window.__PROOFING_SIMULATOR__;
    };
  }, []);

  return null;
}

export function TableEditingE2EHarness({ fixtureUrl }: { fixtureUrl: string }) {
  const {
    document: bytes,
    fonts,
    error: loadError,
  } = useDocxSource(fixtureUrl, {
    fonts: defaultFonts,
  });

  return (
    <div className="docx-editor demo-app" data-testid="table-editing-e2e-mount">
      {bytes ? (
        <DocxEditor.Root
          document={bytes}
          {...(fonts ? { fonts } : {})}
          {...(SPELLCHECK_MODULES ? { modules: SPELLCHECK_MODULES } : {})}
        >
          <E2EBridge />
          <header className="demo-header" data-testid="table-editing-e2e-header">
            <strong>Table editing E2E harness</strong>
          </header>
          <DocxEditor.Toolbar />
          <DocxEditor.Viewport className="demo-viewport">
            <DocxEditor.Content />
            <DocxEditor.ContextMenu />
          </DocxEditor.Viewport>
        </DocxEditor.Root>
      ) : loadError ? (
        <div role="alert">{`Could not load fixture: ${loadError.message}`}</div>
      ) : (
        <DocxEditor.Loading>
          <DocxEditor.Loading.Spinner />
          <span>Loading fixture…</span>
        </DocxEditor.Loading>
      )}
    </div>
  );
}
