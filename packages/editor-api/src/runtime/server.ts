/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A runtime over DOCX bytes, with no browser anywhere.
//
// `async` even though opening a package is synchronous today. Opening a document is exactly the
// operation that acquires resources — and a caller who wrote `await` can be handed a runtime that
// streams, fetches or hands the work to a worker later, without their code changing. A
// synchronous signature would make that a breaking change.
//
// UNTRUSTED BYTES. A `.docx` is a zip of XML an attacker controls end to end, and every one of
// those defences lives in the core reader this calls: decompression-ratio and size caps, part and
// relationship path validation, DTD/entity-free XML. This module adds no parsing of its own, and
// malformed input comes back as `InvalidArgument`. Resource refusals use a stable API limit
// name without forwarding file-controlled details or internal parser messages.

import { serverPagination, type ServerPaginationOptions } from './pagination.ts';
export type { ServerPaginationOptions } from './pagination.ts';
import { createServerAutomationHost, openDiagnosticCode } from '@docx-editor.dev/core/automation';
import { blankDocumentBytes } from '@docx-editor.dev/core/automation';
import type { CompareDocumentsEngine } from '@docx-editor.dev/core/automation';
import type {
  CollaborationModuleContribution,
  EditorCollaborationSession,
} from '@docx-editor.dev/core/collaboration';
import { fail, type DocxEditorErrorInit } from './errors.ts';
import { createRuntime, type DocxEditorServerRuntime, type RevisionTextView } from './runtime.ts';
import { runtimeDiagnostics, type RuntimeDiagnostic } from './diagnostics.ts';

/**
 * Capability module accepted by {@link createServer}. Collaboration attaches
 * through a collaboration contribution. Other contributions are ignored here.
 *
 * @public
 */
export interface EditorModule {
  readonly id: string;
  readonly collaboration?: CollaborationModuleContribution;
  /**
   * Review contribution. Its compare engine enables `Document.compareFromBase64`; the rest of
   * the contribution is ignored here.
   */
  readonly review?: { readonly compareDocuments?: CompareDocumentsEngine };
  /**
   * Told about this runtime's anonymous diagnostics: the open, and each refused batch with a
   * known reason. A telemetry module's listener fits here unchanged.
   */
  readonly onDiagnostic?: (event: RuntimeDiagnostic) => void;
}

function collaborationModelOf(
  modules: readonly EditorModule[] | undefined
): CollaborationModuleContribution | undefined {
  if (!modules) return undefined;
  for (const module of modules) {
    if (module.collaboration) return module.collaboration;
  }
  return undefined;
}

/** Resource limits for the DOCX archive. */
export interface DocumentZipLimits {
  /** Most entries the archive may contain. */
  readonly maxEntries: number;
  /** Most bytes the archive may decompress to in total. */
  readonly maxTotalBytes: number;
  /**
   * Highest tolerated ratio of the archive's total uncompressed bytes to its own byte
   * length — the zip-bomb guard. Applies once the total exceeds 8 MiB, so a small
   * archive is never refused for compressing well.
   */
  readonly maxRatio?: number;
}

/** Resource limits for each parsed XML part. */
export interface DocumentXmlLimits {
  /** Most bytes any one XML part may be. */
  readonly maxBytes: number;
  /**
   * Most elements any one XML part may contain. Defaults to the engine budget
   * (10,000,000); callers may raise it up to the engine ceiling (50,000,000).
   */
  readonly maxElements?: number;
}

/** Resource budgets applied while opening DOCX bytes, subject to engine ceilings. */
export interface DocumentLimits {
  /** Archive-level caps. */
  readonly zip?: DocumentZipLimits;
  /** Per-part XML caps. */
  readonly xml?: DocumentXmlLimits;
  /** Most XML parts the package may hold. */
  readonly maxXmlParts?: number;
  /** Most relationships the package may declare. */
  readonly maxRelationships?: number;
}

/**
 * How `DocxEditor.createServer` opens a document.
 *
 * Opening DOCX bytes is a bounded parse: decompression-ratio and size caps, part and relationship
 * path validation, DTD- and entity-free XML. Malformed input returns `InvalidArgument`.
 * Resource refusals return `ResourceLimitExceeded`, with `limit` identifying the exceeded cap.
 * File-controlled details and internal parser messages are never included.
 *
 * The bounded parse is complete when this promise resolves. The runtime does not retain the
 * caller's `Uint8Array`, so the caller may reuse or transfer that input buffer afterward.
 *
 * @public
 */
export interface CreateServerOptions {
  /**
   * Open read-only when the document recommends it (default), or explicitly choose editing.
   * This choice never lifts write protection or an enforced editing restriction.
   */
  readonly readOnlyRecommendation?: 'view' | 'edit';
  /** Font-aware pagination required to calculate PAGE/NUMPAGES fields headlessly. */
  readonly pagination?: ServerPaginationOptions;
  /**
   * Capability modules to register. Collaboration attaches only through a
   * collaboration contribution on this list. A module with `onDiagnostic`, such as a telemetry
   * module, receives the anonymous diagnostics of this runtime: the open, and each refused
   * batch with a known reason.
   */
  readonly modules?: readonly EditorModule[];
  /**
   * Budgets for the bounded reader — archive size, part count, and XML elements.
   *
   * Omitted means the engine defaults. Lower budgets for untrusted input, or raise
   * `xml.maxElements` for larger documents when the host has sufficient memory.
   * Engine ceilings still apply.
   */
  readonly limits?: DocumentLimits;
  /**
   * Who comments and tracked text edits written by this runtime are recorded as.
   *
   * Required for comment writes and `document.changeTrackingMode = 'TrackMineOnly'`: `CT_TrackChange` makes `@w:author` mandatory and a server has no
   * signed-in user, so a runtime opened without this refuses these operations rather than putting a
   * placeholder name into someone's document.
   */
  readonly author?: string;
  /**
   * Revision view for ordinary Office.js-compatible `text` loads and `search()` calls.
   *
   * Omitted means `allMarkup`.
   */
  readonly revisionTextView?: RevisionTextView;
}

/**
 * Open DOCX bytes, or `'blank'` for the standard blank template that the editor adapters open
 * for `document="blank"`: one empty paragraph, the default styles, and a Letter page.
 */
export async function createServer(
  source: Uint8Array | 'blank',
  options: CreateServerOptions = {}
): Promise<DocxEditorServerRuntime> {
  // Host creation, not the Office.js object model: `'blank'` is the adapters' document value.
  // Any other string is refused rather than read as bytes.
  if (typeof source === 'string' && source !== 'blank') fail({ code: 'InvalidArgument' });
  if (
    options.readOnlyRecommendation !== undefined &&
    options.readOnlyRecommendation !== 'view' &&
    options.readOnlyRecommendation !== 'edit'
  ) {
    fail({ code: 'InvalidArgument' });
  }
  const bytes = source === 'blank' ? blankDocumentBytes() : source;
  const diagnostics = runtimeDiagnostics(
    (options.modules ?? []).flatMap((module) => (module.onDiagnostic ? [module.onDiagnostic] : []))
  );
  const started = Date.now();
  // Invalid caller budgets are argument errors, not document resource refusals. The package
  // reader checks them with the same rule as `createDocxEditor` and refuses them with
  // `invalid-limits`, which carries no `limit`, so the refusal below is `InvalidArgument`.
  const collaborationModel = collaborationModelOf(options.modules);
  const compareDocuments = options.modules?.find((module) => module.review?.compareDocuments)
    ?.review?.compareDocuments;
  let opened: ReturnType<typeof createServerAutomationHost>;
  try {
    opened = createServerAutomationHost(bytes, {
      ...(options.pagination ? { pagination: serverPagination(options.pagination) } : {}),
      ...(options.readOnlyRecommendation
        ? { readOnlyRecommendation: options.readOnlyRecommendation }
        : {}),
      ...(options.limits === undefined ? {} : { limits: options.limits }),
      ...(collaborationModel === undefined ? {} : { collaborationModel }),
      ...(compareDocuments === undefined ? {} : { compareDocuments }),
    });
  } catch (error) {
    // An engine fault, not a refusal: reported as an open that failed, then rethrown.
    diagnostics?.openCrashed(bytes, error);
    throw error;
  }
  if (!opened.ok) {
    const limits: Partial<Record<typeof opened.reason, DocxEditorErrorInit['limit']>> = {
      'too-many-entries': 'zip.maxEntries',
      'too-large': 'xml.maxBytes',
      'too-many-elements': 'xml.maxElements',
      'too-deep': 'xml.maxDepth',
      'too-many-xml-parts': 'maxXmlParts',
      'too-many-relationships': 'maxRelationships',
    };
    const limit = opened.limit ?? limits[opened.reason];
    diagnostics?.openRejected(bytes, opened.reason, opened.limit, opened.detail);
    fail({
      code: limit === undefined ? 'InvalidArgument' : 'ResourceLimitExceeded',
      target: 'createServer',
      ...(limit === undefined ? {} : { limit }),
      diagnostic: openDiagnosticCode(opened.reason, opened.limit),
    });
  }
  diagnostics?.opened(bytes, Date.now() - started);
  return createRuntime({
    host: opened.host,
    save: true,
    ...(options.author === undefined ? {} : { author: options.author }),
    ...(options.revisionTextView === undefined
      ? {}
      : { revisionTextView: options.revisionTextView }),
    ...(diagnostics
      ? {
          onRefusal: (error, operations) => diagnostics.refused(error, opened.host, operations),
          onException: (error, operations) => diagnostics.crashed(error, opened.host, operations),
        }
      : {}),
  });
}

/** Options for {@link createCollaborative}. @public */
export type CreateCollaborativeOptions = CreateServerOptions;

/**
 * Open one DOM-free canonical replica and attach it through the module seam.
 *
 * @public
 */
export function createCollaborative(
  bytes: Uint8Array,
  collaboration: EditorCollaborationSession,
  options: CreateCollaborativeOptions = {}
): Promise<DocxEditorServerRuntime> {
  return createServer(bytes, {
    ...options,
    modules: [
      ...(options.modules ?? []),
      { id: 'collaboration', collaboration: { session: collaboration } },
    ],
  });
}
