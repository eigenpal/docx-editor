// Every store and host refusal reason maps to a stable public code, with or without a detail
// after it, and each store reason that reaches the pages reads as a sentence the reader's
// language has.

import { expect, test } from 'bun:test';
import { createT, en, localizeDisabledReason } from '@docx-editor.dev/i18n';
import { knownReasonTokens, storeEditDiagnosticCode } from '../../automation/diagnostics.ts';
import { STORE_REJECTION_REASONS } from '../command-protection.ts';
import { diagnosticCodeOfRefusal } from '../diagnostic-codes.ts';
import { FIELD_CODE_JOIN_REFUSAL } from '../field-code-join-refusal.ts';
import { FIELD_CODE_PASTE_NOTICE, FIELD_CODE_SPLIT_REFUSAL } from '../hidden-mark-joins.ts';

test('every store reason keeps its code when the store adds a detail', () => {
  const store = knownReasonTokens().filter(
    (token) => !token.includes(':') && storeEditDiagnosticCode(token) !== null
  );
  expect(store.length).toBeGreaterThan(100);
  for (const token of store) {
    // The hosts join a detail as `reason: detail`; the detail never selects the code.
    expect([token, storeEditDiagnosticCode(`${token}: some-detail`)]).toEqual([
      token,
      storeEditDiagnosticCode(token),
    ]);
  }
});

test('nesting and revision refusals name their own codes', () => {
  expect(storeEditDiagnosticCode('resource-limit: depth')).toBe('edit.resource-limit');
  expect(storeEditDiagnosticCode('unsupported-revision: tracked-control-with-revisions')).toBe(
    'edit.revision-unsupported'
  );
  // The editor's field instruction refusals lead with this token.
  for (const sentence of [
    FIELD_CODE_SPLIT_REFUSAL,
    FIELD_CODE_PASTE_NOTICE,
    FIELD_CODE_JOIN_REFUSAL,
  ])
    expect(diagnosticCodeOfRefusal(sentence)).toBe('edit.field-structure');
  expect(storeEditDiagnosticCode('unsupported: tracked-control-with-equation')).toBe(
    'edit.unsupported-content'
  );
});

test('each store reason sentence keeps its code and has a translation', () => {
  const t = createT(en);
  for (const [token, sentence] of Object.entries(STORE_REJECTION_REASONS)) {
    expect([token, diagnosticCodeOfRefusal(sentence)]).toEqual([
      token,
      diagnosticCodeOfRefusal(token),
    ]);
  }
  for (const token of ['resource-limit', 'unsupported-revision', 'deleted-content-control']) {
    const shown = localizeDisabledReason(STORE_REJECTION_REASONS[token]!, t);
    expect(shown).not.toBe(STORE_REJECTION_REASONS[token]);
    expect(shown).toMatch(/^[A-Z].*\.$/);
  }
});
