// Single source of truth for every published package's API Extractor
// configuration. Consumed by `scripts/api-extractor.mjs` (the root
// driver behind `api:extract` / `api:check`) and `scripts/build-docs-json.mjs`
// (the docs JSON orchestrator).
//
// Adding a new published package means adding one entry here. The
// per-package wrappers under `packages/*/scripts/` are gone — each
// package's `package.json` just calls the root driver with
// `--package <name>`.

import path from 'node:path';

export const PACKAGES = [
  {
    name: '@docx-editor.dev/docx-to-pdf',
    root: 'packages/docx-to-pdf',
    pkgSlug: 'docx-editor-docx-to-pdf',
    tsconfigPath: 'packages/docx-to-pdf/tsconfig.api.json',
    // These nested types belong to Core. Package-owned types must remain exported.
    forgottenExports: {
      logLevel: 'warning',
      allowlist: {
        index: [
          'FontBackedExportCapabilities',
          'FontFaceRequest',
          'FontLoadFailure',
          'FontOrigin',
          'FontResolver',
          'FontSource',
          'MarkedFontResolver',
          'OoxmlPackageRejection',
          'OpenFontBackedDocumentForExportOptions',
          'OpenFontBackedDocumentForExportResult',
        ],
      },
    },
  },
  {
    name: '@docx-editor.dev/i18n',
    root: 'packages/i18n',
    pkgSlug: 'docx-editor-i18n',
  },
  {
    name: '@docx-editor.dev/react',
    root: 'packages/react',
    pkgSlug: 'docx-editor-react',
    // Strips dev-time `paths` so Extractor follows `@docx-editor.dev/...` via
    // node_modules instead of through source mappings (the source
    // imports JSON locale data Extractor can't analyze).
    tsconfigPath: 'packages/react/tsconfig.api.json',
  },
  {
    name: '@docx-editor.dev/vue',
    root: 'packages/vue',
    pkgSlug: 'docx-editor-vue',
    tsconfigPath: 'packages/vue/tsconfig.api.json',
  },
  {
    name: '@docx-editor.dev/editor-api',
    root: 'packages/editor-api',
    pkgSlug: 'docx-editor-editor-api',
    // Strips dev-time `paths` for the same reason the React entry does: Extractor should
    // read the built `dist/*.d.ts` as a consumer would, not follow `@docx-editor.dev/...`
    // back into workspace source.
    tsconfigPath: 'packages/editor-api/tsconfig.api.json',
    // The one package whose entries are ROLLED UP into a single `.d.ts` each, so a
    // "forgotten export" here means what it says: a name a public signature hands a consumer
    // that the consumer cannot import to write the signature down. The blanket silence exists
    // for the barrel-and-per-file adapters, where the same message is mostly noise.
    forgottenExports: {
      logLevel: 'warning',
      protectedExportFiles: ['src/runtime/public.ts', 'src/model/index.ts'],
      // The agent entry's helpers take the object model's own `RequestContext` and `Paragraph`,
      // which a consumer imports from the root entry. Its declarations name them from there.
      crossEntry: { agent: ['Paragraph', 'RequestContext'] },
      allowlist: {
        index: [
          'BorderAuthor',
          'BorderEdge',
          'BorderField',
          'CommentBase',
          'ContentControlScope',
          'ContextInternals',
          'HandleCollection',
          'ItemCollection',
          'ModelObject',
          'ObjectAddress',
          'ObjectPath',
          'PromisedItem',
          'QueuedAction',
          'ResolvedLoadOptions',
          'RuntimeManagedObject',
          'RuntimeSession',
          'SpanOwner',
        ],
        browser: [
          'BorderAuthor',
          'BorderEdge',
          'BorderField',
          'CommentBase',
          'ContentControlScope',
          'ContextInternals',
          'HandleCollection',
          'ItemCollection',
          'ModelObject',
          'ObjectAddress',
          'ObjectPath',
          'PromisedItem',
          'QueuedAction',
          'ResolvedLoadOptions',
          'RuntimeManagedObject',
          'RuntimeSession',
          'SpanOwner',
        ],
      },
    },
  },
  // Every package builds a `dist` and points `exports.types` at the `.d.ts` in it, so the
  // reference below is extracted from the same declarations a consumer installs.
  {
    name: '@docx-editor.dev/core',
    root: 'packages/core',
    pkgSlug: 'docx-editor-core',
    tsconfigPath: 'packages/core/tsconfig.api.json',
    // Unsupported-content signatures reference types owned by the layout/store subpaths.
    // Keep those graphs at their owning entry points, as with the existing facade escape hatches.
    forgottenExports: {
      logLevel: 'warning',
      allowlist: {
        editor: ['AnchoredDrawingRecord', 'EquationSpanRecord', 'InlineDrawingRecord', 'LayoutBox'],
        index: ['UnsupportedElementRule'],
        layout: ['UnsupportedContentRecord', 'UnsupportedContentResolver'],
        output: [
          'AnchoredDrawingRecord',
          'EquationSpanRecord',
          'InlineDrawingRecord',
          'LayoutBox',
          'OoxmlElement',
        ],
      },
    },
  },
  {
    name: '@docx-editor.dev/pro',
    root: 'packages/pro',
    pkgSlug: 'docx-editor-pro',
    tsconfigPath: 'packages/pro/tsconfig.api.json',
    // Rolled up into one `.d.ts` per entry, exactly like `editor-api` — so the same reasoning
    // applies: a forgotten export here is a name a public signature hands a consumer that the
    // consumer cannot import to write the signature down. `StandardSchemaV1` reached the
    // published surface unexported on eight declarations, and nothing said so.
    forgottenExports: {
      logLevel: 'warning',
      allowlist: {
        // Owned by `core` and imported from there — a consumer CAN name these, just not
        // through this package, which is the boundary `contracts/modules.ts` documents.
        index: ['Editor', 'EditorModule', 'ExecResult', 'OoxmlPart', 'EditorCollaborationSession'],
        // The react entry is a compound-parts barrel: every `Review*` here is a namespace
        // member reachable as `DocxEditorReview.Card`, and the three custom-node types are
        // re-exports of names the package's own index publishes. This is the noise case the
        // comment above describes; the gate earns its keep on `index`.
        react: [
          'ActivatedCustomNode',
          'AnyCustomNodeDefinition',
          'CollaborationAvatar',
          'CollaborationAvatars',
          'CollaborationCaretLabels',
          'CollaborationStatusNotice',
          'CustomNodeDefinition',
          'EditDiagnosticCode',
          'Editor',
          'EditorCollaborationSession',
          'EditorModule',
          'ReviewAccept',
          'ReviewAddComment',
          'ReviewAuthor',
          'ReviewAvatar',
          'ReviewBalloon',
          'ReviewCard',
          'ReviewDelete',
          'ReviewDraft',
          'ReviewEmpty',
          'ReviewItemPlacement',
          'ReviewItemQuery',
          'ReviewList',
          'ReviewMarkers',
          'ReviewRefusal',
          'ReviewReject',
          'ReviewReopen',
          'ReviewResolve',
          'ReviewReplies',
          'ReviewReply',
          'ReviewRoot',
          'ReviewSummary',
          'ReviewTime',
        ],
        // Vue compounds follow the same rule as React. Custom-node types come from this
        // package's main entry, and editor contracts come from core.
        vue: [
          'ActivatedCustomNode',
          'AnyCustomNodeDefinition',
          'CustomNodeDefinition',
          'EditDiagnosticCode',
          'Editor',
          'EditorCollaborationSession',
          'EditorModule',
          'ReviewItemPlacement',
          'ReviewItemQuery',
        ],
        // Owned by core or by this package's other entries. The collaboration barrel
        // names them in signatures but does not re-export them.
        collaboration: [
          'AutomationHost',
          'CollaborationFailureCode',
          'CollaborationIdentity',
          'CollaborationParticipant',
          'CollaborationRemoteSelection',
          'CollaborationStatus',
          'CollaborationStatusSnapshot',
          'EditorCollaborationSession',
          'EditorModule',
          'ProLicenseOptions',
          'ServerAutomationHostOptions',
          'ServerAutomationHostResult',
        ],
        // The drawing module is an editor module; the contract is core's.
        drawing: ['EditorModule'],
        // The hyphenation module is an editor module; the contract is core's.
        hyphenation: ['EditorModule'],
        'collaboration-webrtc': [
          'CollaborationIdentity',
          'CollaborationBootstrap',
          'DocumentCollaborationHandle',
        ],
        'collaboration-hocuspocus': [
          'CollaborationIdentity',
          'CollaborationBootstrap',
          'DocumentCollaborationHandle',
        ],
        // The WebRTC hook entries take an identity, hand back a host session, and
        // append a module. Failure codes come from core. Session is this package's
        // collaboration entry. A host already depends on core to mount an editor.
        'react-webrtc': [
          'CollaborationBootstrap',
          'CollaborationFailure',
          'CollaborationFailureCode',
          'CollaborationIdentity',
          'CollaborationParticipant',
          'CollaborationRemoteSelection',
          'CollaborationStatus',
          'CollaborationStatusSnapshot',
          'EditorModule',
        ],
        'vue-webrtc': [
          'CollaborationBootstrap',
          'CollaborationFailure',
          'CollaborationFailureCode',
          'CollaborationIdentity',
          'CollaborationParticipant',
          'CollaborationRemoteSelection',
          'CollaborationStatus',
          'CollaborationStatusSnapshot',
          'EditorModule',
        ],
        // The Hocuspocus hook entries mirror the WebRTC ones exactly.
        'react-hocuspocus': [
          'CollaborationBootstrap',
          'CollaborationFailure',
          'CollaborationFailureCode',
          'CollaborationIdentity',
          'CollaborationParticipant',
          'CollaborationRemoteSelection',
          'CollaborationStatus',
          'CollaborationStatusSnapshot',
          'EditorModule',
        ],
        'vue-hocuspocus': [
          'CollaborationBootstrap',
          'CollaborationFailure',
          'CollaborationFailureCode',
          'CollaborationIdentity',
          'CollaborationParticipant',
          'CollaborationRemoteSelection',
          'CollaborationStatus',
          'CollaborationStatusSnapshot',
          'EditorModule',
        ],
      },
    },
  },
  {
    name: '@docx-editor.dev/fonts',
    root: 'packages/fonts',
    pkgSlug: 'docx-editor-fonts',
    tsconfigPath: 'packages/fonts/tsconfig.api.json',
  },
  {
    name: '@docx-editor.dev/fonts-cjk',
    root: 'packages/fonts-cjk',
    pkgSlug: 'docx-editor-fonts-cjk',
    tsconfigPath: 'packages/fonts-cjk/tsconfig.api.json',
  },
  {
    name: '@docx-editor.dev/hyphenation-patterns',
    root: 'packages/hyphenation-patterns',
    pkgSlug: 'docx-editor-hyphenation-patterns',
  },
  {
    name: '@docx-editor.dev/docx-to-markdown',
    root: 'packages/docx-to-markdown',
    pkgSlug: 'docx-editor-docx-to-markdown',
    tsconfigPath: 'packages/docx-to-markdown/tsconfig.api.json',
    // This entry is a rolled-up public facade. Direct core types are deliberately re-exported;
    // nested implementation types remain nameable from the declared `core` dependency and are
    // allowlisted here so a newly introduced package-owned forgotten export still fails the gate.
    forgottenExports: {
      logLevel: 'warning',
      allowlist: {
        // The filesystem subpath consumes the result type exported by the main facade.
        node: ['MarkdownExportResult'],
        index: [
          'BlockFragmentRecord',
          'ContentControlBoundaryRecord',
          'DocumentProperties',
          'DrawingClipFallback',
          'DrawingInsets',
          'DrawingPoint',
          'DrawingImageEffects',
          'DrawingTextArtRecord',
          'FontFaceRequest',
          'FontLoadFailure',
          'FontResolver',
          'FontSource',
          'MarkedFontResolver',
          'FontOrigin',
          'HeaderFooterParts',
          'HeaderFooterSectionResolution',
          'HeadlessThemeFonts',
          'ImageResourceLimits',
          'ListMarkerPictureRecord',
          'NoteAreaRecord',
          'OoxmlElement',
          'OoxmlPackage',
          'OoxmlPackageRejection',
          'OoxmlPart',
          'PageRecord',
          'PreservedImageMime',
          'RenderableImageMime',
          'ResolvedRunStyle',
          'RevisionKind',
          'SectionBreakMarkRecord',
          'SemanticDrawingLayer',
          'SemanticRootStoryKind',
          'SemanticStoryKind',
          'SemanticStoryVisit',
          'StoryDrawingContext',
          'StrikeoutStrokePt',
          'SupportedImageMime',
          'TextOutline',
          'TextboxStoryFallbackReason',
          'ValidatedImageBytesHandle',
          'VectorShapeComponent',
          'relationshipTargetIn',
        ],
      },
    },
  },
  {
    name: '@docx-editor.dev/telemetry',
    root: 'packages/telemetry',
    pkgSlug: 'docx-editor-telemetry',
    tsconfigPath: 'packages/telemetry/tsconfig.api.json',
    forgottenExports: {
      logLevel: 'warning',
      allowlist: {
        // Owned by `core` and imported from there, like the pro entries above.
        index: ['CollaborationFailureCode', 'CollaborationStatus', 'EditorCommand', 'EditorModule'],
        // The exporter contract lives in the main entry, which every exporter's user already
        // imports `createTelemetry` from; each entry re-exports only what its calls take.
        otel: [
          'Attributes',
          'MetricDefinition',
          'MetricRecord',
          'TelemetryEvent',
          'TelemetryExporterContext',
        ],
        sentry: [
          'Attributes',
          'EditorDiagnostic',
          'MetricDefinition',
          'MetricRecord',
          'TelemetryEventContext',
          'TelemetryExporterContext',
        ],
        prometheus: [
          'Attributes',
          'MetricDefinition',
          'MetricRecord',
          'TelemetryEvent',
          'TelemetryExporterContext',
        ],
        server: [
          'Attributes',
          'MetricDefinition',
          'MetricRecord',
          'TelemetryEvent',
          'TelemetryExporterContext',
        ],
        hocuspocus: [
          'Attributes',
          'MetricDefinition',
          'MetricRecord',
          'TelemetryEvent',
          'TelemetryExporterContext',
        ],
        // The route re-exports `TelemetryEvent`, which the main entry and core define.
        ingest: ['EditorDiagnostic', 'TelemetryEventContext'],
      },
    },
  },
];

// Derived: build invocation hint shown in `api:check` drift error
// output. Every package builds via the same `bun run --filter` shape,
// so it's computed from `name` rather than duplicated per entry.
export function buildHintFor(pkg) {
  return `bun run --filter '${pkg.name}' build`;
}

// Derived: where API Extractor writes (and reads-for-drift-check) the
// committed `<slug>.api.md` snapshots. Same path for all packages — one
// directory per package under `docs/api/`. Co-located with the rest of
// the docs tree, rather than the API Extractor default
// `<packageRoot>/etc/`.
export function reportDirFor(pkg, repoRoot) {
  return path.join(repoRoot, 'docs', 'api', pkg.pkgSlug);
}

export function packageByName(name) {
  return PACKAGES.find((p) => p.name === name);
}
