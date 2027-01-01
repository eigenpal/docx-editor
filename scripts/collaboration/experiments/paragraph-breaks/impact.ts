// One development rule. The operation manifest remains the source of command
// and story scope. The coverage contract remains the source of unsupported ops.
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import manifest from '../../../../openspec/changes/full-document-yjs-collaboration/authorable-mutation-manifest.json';
import { COLLABORATION_UNCOVERED } from '../../../../packages/core/src/store/store/collaboration-coverage-contract.ts';
import { scenarios, partial, populated } from './cases.ts';
import { histories } from './history.ts';
import { plans, scenarioCoverage } from './coverage.ts';

const root = resolve(import.meta.dir, '../../../..');
const pilot = 'scripts/collaboration/experiments/paragraph-breaks/';
const core = 'packages/core/src/';
const pro = 'packages/pro/src/collaboration/';
const document = pro + 'document/';
const spec = plans.CC;
const boundaryPlan = plans.PB;
const records = '.collaboration/changes/';
const inventory =
  'openspec/changes/full-document-yjs-collaboration/authorable-mutation-manifest.json';

const bodyJoin = {
  key: 'paragraph-join',
  scope:
    'Body paragraphs. Checks cover plain text, one bold mark, and split alignment. Review and cell commands need separate checks.',
  operations: ['joinParagraphs', 'splitParagraph', 'insertText', 'deleteText', 'rejectRevision'],
  requirements: [
    spec + 'specs/collaboration-conflict-checks/spec.md',
    boundaryPlan + 'specs/collaboration-paragraph-boundaries/spec.md',
  ],
  constraints: [
    'openspec/changes/paragraph-text-collaboration/specs/paragraph-text-collaboration/spec.md',
    'openspec/changes/full-document-yjs-collaboration/collaboration-budgets.md',
  ],
  owners: {
    command: [
      core + 'editor/surface-input.ts',
      core + 'editor/paginated-surface.ts',
      core + 'editor/cell-rectangle-clear.ts',
    ],
    capture: [
      core + 'collaboration/document-port.ts',
      core + 'store/store/tree-store.ts',
      core + 'store/store/tree-op-apply.ts',
      core + 'store/store/tree-op-rejection.ts',
      core + 'store/store/tree-op-split-mark.ts',
      core + 'store/store/split-cut-package-edit.ts',
      core + 'store/store/split-cut-tracker.ts',
      core + 'store/store/revision-paragraph-merge.ts',
      core + 'store/package/canonical-primitive-capture.ts',
      core + 'store/package/canonical-primitive-journal.ts',
      core + 'store/package/canonical-primitive-publish.ts',
      core + 'collaboration/primitive-journal.ts',
      core + 'collaboration/replication.ts',
      document + 'journal-split-cuts.ts',
      document + 'projected-merges.ts',
      document + 'projected-journal.ts',
      document + 'projected-text-target.ts',
      document + 'split-text-recording.ts',
    ],
    writer: [
      pro + 'document-journal-intake.ts',
      pro + 'document-journal-writer.ts',
      pro + 'document-identity.ts',
      document + 'seed.ts',
      document + 'journal.ts',
      document + 'journal-projection.ts',
      document + 'paragraph-text-writer.ts',
      document + 'paragraph-text-typing.ts',
      document + 'paragraph-text-apply.ts',
      document + 'paragraph-text-blocks.ts',
      document + 'schema.ts',
    ],
    placement: [
      document + 'embed-holder-choice.ts',
      document + 'materialize.ts',
      document + 'materialize-adoption.ts',
      document + 'materialize-split-projection.ts',
      document + 'split-dedup.ts',
      document + 'split-mark-moves.ts',
      document + 'split-points.ts',
      document + 'split-relisted-order.ts',
      document + 'split-run-ranks.ts',
      document + 'split-sibling-order.ts',
      document + 'split-sibling-pin.ts',
      document + 'split-sibling-run-order.ts',
      document + 'split-text-boundaries.ts',
      document + 'split-text-sources.ts',
      document + 'paragraph-text-marks.ts',
      document + 'paragraph-identity-index.ts',
      document + 'paragraph-text-identity.ts',
      document + 'paragraph-text-reput.ts',
      document + 'paragraph-text-follow.ts',
      document + 'paragraph-text-follow-types.ts',
      document + 'paragraph-text-follow-chain.ts',
      document + 'paragraph-text-follow-reads.ts',
      document + 'paragraph-text-following-copies.ts',
      document + 'paragraph-text-moves.ts',
      document + 'moved-pictures.ts',
      document + 'paragraph-text-split-diff.ts',
      document + 'paragraph-text-neighbors.ts',
      document + 'paragraph-text-moved-nodes.ts',
      document + 'paragraph-text-typed-originals.ts',
      document + 'paragraph-text-deleted-copies.ts',
      document + 'paragraph-text-placement.ts',
      document + 'paragraph-text-adopted-order.ts',
    ],
    invalidation: [
      document + 'registry.ts',
      document + 'registry-adoption.ts',
      document + 'registry-contested-placement.ts',
      document + 'materialize-node-cache.ts',
      document + 'registry-dirty-paths.ts',
      document + 'paragraph-inline-index.ts',
    ],
    history: [
      document + 'history-undone.ts',
      document + 'history-withdrawn-anchor.ts',
      document + 'history-group-capture.ts',
      document + 'history-delivery.ts',
      document + 'queued-text-history.ts',
      pro + 'document-history-selection.ts',
      core + 'editor/surface-remote-caret.ts',
      document + 'history-removed-content.ts',
      document + 'paragraph-text-deletions.ts',
      document + 'tombstone-guard.ts',
      document + 'history-cell-merge.ts',
      document + 'history-deleted-inline.ts',
      document + 'undo-delete-filter.ts',
      document + 'undo-kept-properties.ts',
      document + 'undo-stranded-copies.ts',
      document + 'undo-unlisted-text.ts',
    ],
    fixtures: [
      pro + '__tests__/room-records-support.ts',
      pro + '__tests__/document-held-edit-support.ts',
      pro + '__tests__/document-peer-support.ts',
      pro + '__tests__/document-support.ts',
      pro + '__tests__/history-interruption.ts',
    ],
    readers: [
      pro + 'compact/bridge.ts',
      pro + 'compact/layout.ts',
      pro + 'document-replica.ts',
      document + 'paragraph-text.ts',
      document + 'yjs-items.ts',
      pro + 'document-session.ts',
      pro + 'document-read.ts',
      document + 'paragraph-text-view.ts',
      document + 'selection-anchors.ts',
      pilot + 'editor.ts',
      pilot + 'readings.ts',
    ],
    compatibility: [
      pro + 'document-compatibility.ts',
      'scripts/collaboration/scenarios.mjs',
      'scripts/collaboration/test.mjs',
      'scripts/collaboration/peer.mjs',
      'scripts/collaboration/mixed-coverage.mjs',
      'docs/architecture/collaboration-compatibility.md',
      'docs/api/docx-editor-core/collaboration-replication.api.md',
      'docs/site/content/pro/collaboration-versions.mdx',
    ],
  },
  decisions: [
    records + 'compact-collaboration-rooms.json',
    records + 'collab-join-concurrent-typing.json',
    records + 'collab-undo-after-rejoin.json',
    records + 'collab-undo-join-peer-typing.json',
    records + 'collab-follow-behind-deleted-anchor.json',
    records + 'collab-reject-break-in-joined-paragraph.json',
    records + 'keep-text-after-join-undo.json',
    records + 'limit-joined-anchor-index.json',
    records + 'refresh-text-after-delayed-undo.json',
    records + 'refresh-restored-paragraphs.json',
    records + 'lookup-restored-moves.json',
    records + 'preserve-restored-note-parts.json',
    records + 'protect-interrupted-undo.json',
    records + 'guard-unseen-peer-edits.json',
    records + 'withdrawn-anchor.json',
    records + 'refresh-listener-edits.json',
    records + 'queued-undo-groups.json',
    records + 'record-typing-undo.json',
    records + 'publish-listener-edits-together.json',
  ],
  examples: [
    'empty source',
    'empty destination',
    'identical joins',
    'observed deletion',
    'edited suffix',
  ],
  tests: [
    pro + '__tests__/paragraph-text-repair-surrogate.test.ts',
    pro + '__tests__/compact-listener-endings.test.ts',
    pro + '__tests__/compact-nested-edits.test.ts',
    pro + '__tests__/compact-room.test.ts',
    pro + '__tests__/format-1772-migration.test.ts',
    pro + '__tests__/document-undo-deleted-leftover-paragraph.test.ts',
    core + 'store/__tests__/split-cut-tracker.test.ts',
    core + 'store/__tests__/canonical-primitive-publish.test.ts',
    core + 'store/__tests__/split-cut-package-edit.test.ts',
    pro + '__tests__/format-1661-migration.test.ts',
    pro + '__tests__/read-collaboration-document.test.ts',
    pro + '__tests__/document-concurrent-joins.test.ts',
    pro + '__tests__/document-journal.test.ts',
    pro + '__tests__/document-projected-journal.test.ts',
    pro + '__tests__/document-projected-journal-order.test.ts',
    pro + '__tests__/document-split-deleted-anchor.test.ts',
    pro + '__tests__/document-remote-window-journals.test.ts',
    pro + '__tests__/document-remote-listener-edits.test.ts',
    pro + '__tests__/document-queued-undo-groups.test.ts',
    pro + '__tests__/document-unseen-peer-edits.test.ts',
    pro + '__tests__/paragraph-identity-index.test.ts',
    pro + '__tests__/document-queued-text-history.test.ts',
    pro + '__tests__/paragraph-text-marks.test.ts',
    pro + '__tests__/document-queued-realignment.test.ts',
    pro + '__tests__/document-held-edit-freshness.test.ts',
    pro + '__tests__/document-held-edit-work.test.ts',
    pro + '__tests__/document-cell-selection-undo.test.ts',
    pro + '__tests__/document-comments.test.ts',
    pro + '__tests__/document-join-concurrent-typing.test.ts',
    pro + '__tests__/document-join-adoption-edits.test.ts',
    pro + '__tests__/document-join-restored-side.test.ts',
    pro + '__tests__/document-restored-content-redo.test.ts',
    pro + '__tests__/document-paragraph-changes-editors.test.ts',
    pro + '__tests__/document-restored-note-targets.test.ts',
    pro + '__tests__/document-search-secondary-peers.test.ts',
    pro + '__tests__/document-undo-cross-paragraph-delete.test.ts',
    pro + '__tests__/document-undo-inserted-paragraph.test.ts',
    pro + '__tests__/document-undo-join-peer-typing.test.ts',
    pro + '__tests__/document-withdrawn-anchor.test.ts',
    pro + '__tests__/document-undo-rejoin-cycle-fuzz.test.ts',
    pro + '__tests__/document-table-merge-split.test.ts',
    pro + '__tests__/document-omitted-block-redo.test.ts',
    pro + '__tests__/document-undo-split-editors.test.ts',
    pro + '__tests__/document-undo-split-incremental.test.ts',
    pro + '__tests__/document-undone-letter-follows-its-neighbor.test.ts',
    pro + '__tests__/paragraph-text-follow-chain.test.ts',
    pro + '__tests__/paragraph-text-marks.test.ts',
    pro + '__tests__/paragraph-text-restored-hops.test.ts',
    pro + '__tests__/paragraph-text-typing.test.ts',
    pro + '__tests__/document-cell-rectangle-typing.test.ts',
    pro + '__tests__/document-blank-cell-history.test.ts',
    pro + '__tests__/paragraph-text-placement.test.ts',
    pro + '__tests__/paragraph-text-adopted-order.test.ts',
    pro + '__tests__/document-delayed-undo.test.ts',
    pro + '__tests__/document-restored-text-view.test.ts',
    pro + '__tests__/document-undo-own-delete-joined.test.ts',
    pro + '__tests__/paragraph-text-reput.test.ts',
    pro + '__tests__/document-split-collaboration.test.ts',
    'scripts/collaboration/mixed-coverage.test.ts',
    pilot + 'baseline.test.ts',
    pilot + 'type-after-undo.test.ts',
    pilot + 'check.test.mjs',
    pilot + 'review-records.test.ts',
    pilot + 'readings.test.ts',
    pilot + 'sequence.test.ts',
    pilot + 'ownership.test.ts',
    pilot + 'editor.test.ts',
    pilot + 'inside-undo.test.ts',
    pilot + 'equal-text.test.ts',
    pilot + 'impact.test.ts',
  ],
};

export type Rule = typeof bodyJoin;
const isFile = (path: string) =>
  statSync(resolve(root, path), { throwIfNoEntry: false })?.isFile() === true;

// The staging branch carries these owners together. A partial set must
// report missing files. A checkout before that change has none of them.
export function joinRule(has: (path: string) => boolean): Rule {
  const rule = structuredClone(bodyJoin);
  const owners = {
    capture: [core + 'store/store/paragraph-join-intent.ts'],
    writer: [
      document + 'empty-join-anchor.ts',
      document + 'joined-edit.ts',
      document + 'paragraph-text-diff.ts',
      document + 'paragraph-text-splice.ts',
    ],
    compatibility: [
      pro + 'room-migration.ts',
      pro + 'document-bootstrap.ts',
      'scripts/collaboration/worker.mjs',
    ],
    placement: [
      document + 'empty-join-placement.ts',
      document + 'empty-join-order.ts',
      document + 'text-join-target.ts',
    ],
    invalidation: [document + 'join-sequences.ts'],
    fixtures: [pro + '__tests__/document-empty-join-support.ts'],
  };
  const tests = [
    pro + '__tests__/document-empty-paragraph-join.test.ts',
    pro + '__tests__/document-join-delayed-edits.test.ts',
    pro + '__tests__/joined-after-field.test.ts',
    pro + '__tests__/format-1672-migration.test.ts',
    pro + '__tests__/document-join-duplicate-redo.test.ts',
    pro + '__tests__/document-join-redo-owners.test.ts',
    pro + '__tests__/document-join-through-empty-paragraphs.test.ts',
    pro + '__tests__/paragraph-copy-priority.test.ts',
  ];
  const decision = records + 'empty-paragraph-join-follows.json';
  if ([decision, ...tests, ...Object.values(owners).flat()].some(has)) {
    for (const role of Object.keys(owners) as (keyof typeof owners)[])
      rule.owners[role].push(...owners[role]);
    rule.decisions.push(
      decision,
      records + 'check-previous-room-export.json',
      records + 'follow-typing-across-joins.json',
      records + 'keep-joined-text-on-redo.json',
      records + 'restore-join-on-redo.json'
    );
    rule.tests.push(...tests);
  }
  return rule;
}

export const paragraphJoin = joinRule(isFile);

export function verifyRule(rule: Rule, has = isFile) {
  const issues: string[] = [];
  for (const role of Object.keys(paragraphJoin.owners) as (keyof Rule['owners'])[]) {
    if (!rule.owners[role]?.length) issues.push('Missing owner for ' + role);
  }
  const paths = [
    ...Object.values(rule.owners).flat(),
    ...rule.tests,
    ...rule.decisions,
    ...rule.requirements,
    ...rule.constraints,
    spec + 'tasks.md',
    boundaryPlan + 'tasks.md',
    inventory,
    pilot + 'known-failures.jsonl',
    pilot + 'history-model.ts',
    pilot + 'compare.ts',
    pilot + 'update-size.ts',
  ];
  for (const path of paths) {
    if (!has(path)) issues.push('Missing path ' + path);
  }
  for (const kind of rule.operations) {
    if (!manifest.operations.some((row) => row.kind === kind))
      issues.push('Missing operation ' + kind);
  }
  for (const example of rule.examples) {
    if (!scenarios.some((row) => row.name === example)) issues.push('Missing fixture ' + example);
  }
  return issues;
}

// Include both names of a rename. The policy's changedPaths() supplies them.
// Unknown implementation changes select every pilot case and leave a visible gap.
export function impact(
  paths: string[] | undefined,
  relevant: (path: string) => boolean,
  rule = paragraphJoin
) {
  const owners = new Map<string, string>();
  for (const [role, files] of Object.entries(rule.owners))
    for (const path of files) owners.set(path, role);
  for (const test of rule.tests) owners.set(test, 'regression');
  for (const path of rule.constraints) owners.set(path, 'existing contract');
  for (const record of rule.decisions) owners.set(record, 'compatibility decision');
  const reasons = [];
  const gaps: string[] = [];
  const unmapped: string[] = [];
  for (const path of [...new Set(paths?.map((value) => value.replace(/^\.\//, '')))].sort()) {
    const role = owners.get(path);
    if (role) reasons.push({ path, role });
    else if (path === 'bun.lock' || /^(?:packages\/(?:core|pro)\/)?package\.json$/.test(path))
      reasons.push({ path, role: 'dependencies' });
    else if (path === inventory || path === core + 'store/store/collaboration-coverage-contract.ts')
      reasons.push({ path, role: 'operation coverage' });
    else if (path.startsWith(boundaryPlan)) reasons.push({ path, role: 'boundary plan' });
    else if (path.startsWith(pilot) || path.startsWith(spec))
      reasons.push({ path, role: 'experiment' });
    else if (
      relevant(path) ||
      path.startsWith(pro) ||
      path.startsWith('scripts/collaboration/') ||
      path.startsWith('.collaboration/')
    ) {
      // Outside this pilot we still show every check, without blocking an
      // unrelated engine edit. Report every unowned join dependency.
      const inScope =
        path.startsWith(document + 'split-') ||
        path.startsWith(document + 'projected-') ||
        path.startsWith(document + 'journal-projection') ||
        path.startsWith(core + 'store/store/split-') ||
        /\/(?:paragraph-text-|text-join-|empty-join-|paragraph-join-|cell-rectangle-|journal-split-|registry-adoption|materialize-adoption|registry-contested-|undo-stranded-|projected-merge)/.test(
          path
        );
      (inScope ? gaps : unmapped).push(path);
      reasons.push({ path, role: inScope ? 'unknown dependency' : 'unmapped' });
    }
  }
  const issues = verifyRule(rule);
  const coverage = issues.length ? { issues: [], rows: [] } : scenarioCoverage(rule.tests);
  issues.push(...coverage.issues);
  const selected = paths === undefined || reasons.length > 0;
  const unsupported = new Set<string>(COLLABORATION_UNCOVERED.opKinds.keys());
  return {
    selection:
      paths?.length === 0
        ? 'no changes'
        : !selected
          ? 'unrelated'
          : gaps.length
            ? 'all pilot cases with gaps'
            : unmapped.length
              ? 'all pilot cases with unmapped paths'
              : 'all pilot cases',
    reasons,
    gaps,
    unmapped,
    issues,
    rule: !selected
      ? null
      : {
          key: rule.key,
          scope: rule.scope,
          owners: rule.owners,
          requirements: rule.requirements,
          constraints: rule.constraints,
          coverage: coverage.rows,
          decisions: rule.decisions,
          operations: manifest.operations
            .filter((op) => rule.operations.includes(op.kind))
            .map(({ kind, commandExposure, storyScopes }) => ({
              kind,
              commandExposure,
              storyScopes,
              replay: kind === 'rejectRevision' ? 'planned' : 'plain text only',
            })),
          unsupported: [...unsupported],
          outsidePilot: manifest.operations
            .filter((op) => !rule.operations.includes(op.kind) && !unsupported.has(op.kind))
            .map((op) => op.kind),
          examples: rule.examples,
          cases: scenarios.map(({ name }) => name),
          partial: partial.map(({ name }) => name),
          populated: populated.map(({ name }) => name),
          histories: [...histories()].map(({ name }) => name),
          commands: rule.tests.map((path) => 'bun test ./' + path),
          baseline: `bun ./${pilot}compare.ts --baseline`,
          diagnostics: [
            `bun ./${pilot}compare.ts --verify-editor`,
            `bun ./${pilot}compare.ts --partial --verify-editor`,
            `bun ./${pilot}compare.ts --populated --verify-editor`,
            `bun ./${pilot}compare.ts --history --verify-editor`,
            `bun ./${pilot}update-size.ts`,
          ],
        },
  };
}
