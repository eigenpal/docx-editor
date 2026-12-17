import './styles.css';
import { loadDemoEditor } from '../../shared/demo-catalog';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useDocxSource } from '@docx-editor.dev/react';
import { PreviewBanner } from '../../shared/PreviewBanner';

// One surface: what a visitor sees is what a consumer installs.
const params = new URLSearchParams(location.search);
const base = import.meta.env.BASE_URL;

// What a visitor sees by default is the demo document built by `scripts/demo-doc/build.ts`
// — the same content as the comprehensive fixture, rebranded and colour-tuned for public
// viewing. It ships in this app's `public/`, so it is served without the fixture plugin.
const DEFAULT_DOCUMENT = params.get('textboxes') === '1' ? 'textboxes.docx' : 'sample.docx';

// `?fixture=<name>.docx` swaps in a fixture instead, served straight from `e2e/fixtures/`
// by a vite plugin so the demo and the e2e suite read the SAME bytes. Sanitized to a bare
// `.docx` basename so the value can never become a path-traversal or cross-origin URL.
const fixtureParam = params.get('fixture') ?? '';
const documentName = /^[\w.-]+\.docx$/.test(fixtureParam) ? fixtureParam : DEFAULT_DOCUMENT;

type EditorModule = typeof import('./ComposedEditorDemo.tsx');

function EditorPage({ fixtureUrl }: { fixtureUrl: string }) {
  // Start one cancellable request while the component loads. A separate fetch
  // preload can make WebKit download the same document twice on slow connections.
  const { document, error } = useDocxSource(fixtureUrl);
  const [module, setModule] = useState<EditorModule | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    // Suspense can keep a fallback visible for hundreds of milliseconds after
    // the import completes. The shell can switch as soon as the module arrives.
    let active = true;
    void loadDemoEditor(import('./ComposedEditorDemo.tsx')).then(
      (loaded) => {
        if (active) setModule(loaded);
      },
      (reason) => {
        if (!active) return;
        console.error(reason);
        setFailed(true);
      }
    );
    return () => {
      active = false;
    };
  }, []);
  if (failed) {
    return (
      <div className="loading" role="alert">
        Could not load the editor. Reload the page to try again.
      </div>
    );
  }
  if (!module) {
    return (
      <div className="loading" role="status">
        <div className="loading-spinner" />
        <span>Loading editor...</span>
      </div>
    );
  }
  return <module.ComposedEditorDemo fixtureUrl={fixtureUrl} bytes={document} loadError={error} />;
}

// `?treeFirst=1` is a Playwright harness, not a demo surface — see the header of
// `./test-harness/TreeSurfaceHarness`. Dynamically imported, so it stays out of the
// demo bundle.
const treeHarness = params.get('treeFirst') === '1';
// `?e2e=1` mounts the paginated React editor with `window.__DOCX_EDITOR_E2E__`.
const tableE2E = params.get('e2e') === '1';
// `?perfE2e=1` mounts the same bridge with review-heavy production chrome for benchmarks.
const performanceE2E = params.get('perfE2e') === '1';

const container = document.getElementById('app');
if (container) {
  const root = createRoot(container);
  void (async () => {
    const View =
      params.get('refresh') === '1'
        ? (await import('./RefreshDemo')).RefreshDemo
        : params.get('bulkReview') === '1'
          ? (await import('./BulkReviewDemo')).BulkReviewDemo
          : params.get('dialogs') === '1'
            ? (await import('./DialogCustomizationDemo')).DialogCustomizationDemo
            : params.get('popout') === '1'
              ? (await import('./PopoutDemo')).PopoutDemo
              : treeHarness
                ? (await import('./test-harness/TreeSurfaceHarness.tsx')).TreeSurfaceHarness
                : performanceE2E
                  ? (await import('./test-harness/PerformanceE2EHarness.tsx')).PerformanceE2EHarness
                  : tableE2E
                    ? (await import('./test-harness/TableEditingE2EHarness.tsx'))
                        .TableEditingE2EHarness
                    : EditorPage;
    root.render(
      <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
        <PreviewBanner />
        <View fixtureUrl={`${base}${documentName}`} />
      </div>
    );
  })();
}
