// The diagnostics and the console message for a document whose automatic hyphenation
// (`w:autoHyphenation`, ECMA-376 Part 1, §17.15.1.10) cannot work: no hyphenation module, or no
// patterns for a `w:lang` language (§17.3.2.20, `CT_Language`; `ST_Lang`, §22.9.2.6).
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import type { EditorDiagnostic } from '../../contracts/diagnostics.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { installHyphenationProvider } from '../../layout/hyphenation/hyphenation-languages.ts';
import { testHyphenationProvider } from '../../layout/__tests__/hyphenation-test-provider.ts';
import {
  HYPHENATION_GUIDE_URL,
  hyphenationSetupMessage,
  resetHyphenationSetupWarningForTests,
} from '../hyphenation-setup-warning.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const PREFIX = '[docx-editor] This document turns on automatic hyphenation';

function docx(settings: string, languages: readonly string[]): Uint8Array {
  const runs = languages
    .map((tag) => `<w:p><w:r><w:rPr><w:lang w:val="${tag}"/></w:rPr><w:t>Text</w:t></w:r></w:p>`)
    .join('');
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${MAIN}.document.main+xml"/>` +
        `<Override PartName="/word/settings.xml" ContentType="${MAIN}.settings+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId2" Type="${R}/settings" Target="settings.xml"/></Relationships>`
    ),
    'word/settings.xml': strToU8(`<w:settings xmlns:w="${W}">${settings}</w:settings>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${runs || '<w:p/>'}</w:body></w:document>`
    ),
  });
}

const HYPHENATED = '<w:autoHyphenation/>';

const editors: DocxEditorInstance[] = [];
let warnings: string[] = [];
let warn: ReturnType<typeof spyOn>;

beforeEach(() => {
  resetHyphenationSetupWarningForTests();
  installHyphenationProvider(null);
  warnings = [];
  warn = spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    const text = args.length > 1 && args[0] === '%s' ? String(args[1]) : String(args[0]);
    if (text.startsWith(PREFIX)) warnings.push(text);
  });
});

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  warn.mockRestore();
  installHyphenationProvider(null);
  document.body.replaceChildren();
});

function open(bytes: Uint8Array, listen: boolean): { events: EditorDiagnostic[] } {
  const events: EditorDiagnostic[] = [];
  const container = document.createElement('div');
  document.body.append(container);
  const modules = listen
    ? [{ id: 'listener', onDiagnostic: (event: EditorDiagnostic) => events.push(event) }]
    : [];
  editors.push(createDocxEditor({ container, document: bytes, modules, fonts: [] }));
  return { events };
}

const codes = (events: readonly EditorDiagnostic[]) =>
  events.filter((event) => event.kind === 'hyphenation').map((event) => event.code);

describe('diagnostics', () => {
  test('a document that turns on hyphenation without a module reports module-required once', () => {
    const { events } = open(docx(HYPHENATED, ['de-DE']), true);
    expect(codes(events)).toEqual(['hyphenation.module-required']);
    // A provider event that changes nothing does not report again.
    installHyphenationProvider(null);
    expect(codes(events)).toEqual(['hyphenation.module-required']);
    expect(JSON.stringify(events)).not.toContain('de-DE');
  });

  test('a document without automatic hyphenation reports nothing', () => {
    const { events } = open(docx('', ['fi-FI']), true);
    installHyphenationProvider(testHyphenationProvider);
    expect(codes(events)).toEqual([]);
  });

  test('a module without patterns for a language reports unsupported-language', () => {
    installHyphenationProvider(testHyphenationProvider);
    const { events } = open(docx(HYPHENATED, ['de-DE', 'fi-FI']), true);
    expect(codes(events)).toEqual(['hyphenation.unsupported-language']);
    expect(JSON.stringify(events)).not.toContain('fi-FI');
  });

  test('a module with patterns for every language reports nothing', () => {
    installHyphenationProvider(testHyphenationProvider);
    const { events } = open(docx(HYPHENATED, ['de-DE', 'nb-NO']), true);
    expect(codes(events)).toEqual([]);
  });

  test('a module installed after the open checks the document again', () => {
    const { events } = open(docx(HYPHENATED, ['de-DE', 'fi-FI']), true);
    expect(codes(events)).toEqual(['hyphenation.module-required']);
    installHyphenationProvider(testHyphenationProvider);
    expect(codes(events)).toEqual([
      'hyphenation.module-required',
      'hyphenation.unsupported-language',
    ]);
  });

  test('each opened document reports again', () => {
    const { events } = open(docx(HYPHENATED, ['de-DE']), true);
    editors[0]!.load(docx(HYPHENATED, ['da-DK']));
    expect(codes(events)).toEqual(['hyphenation.module-required', 'hyphenation.module-required']);
  });

  test('a destroyed editor stops listening for a provider', () => {
    const { events } = open(docx(HYPHENATED, ['fi-FI']), true);
    editors.splice(0).forEach((editor) => editor.destroy());
    installHyphenationProvider(testHyphenationProvider);
    expect(codes(events)).toEqual(['hyphenation.module-required']);
  });
});

describe('console', () => {
  test('without a listener, each code prints once per page', () => {
    open(docx(HYPHENATED, ['de-DE']), false);
    open(docx(HYPHENATED, ['da-DK']), false);
    expect(warnings).toEqual([hyphenationSetupMessage('hyphenation.module-required')]);
    expect(warnings[0]).toContain('hyphenationModule()');
    expect(warnings[0]).toContain(HYPHENATION_GUIDE_URL);
    expect(warnings[0]).toContain('Optional hyphens still work.');
  });

  test('a host that listens for diagnostics keeps the console quiet', () => {
    open(docx(HYPHENATED, ['de-DE']), true);
    installHyphenationProvider(testHyphenationProvider);
    open(docx(HYPHENATED, ['fi-FI']), true);
    expect(warnings).toEqual([]);
  });

  test('the unsupported-language message names at most three tags and counts the rest', () => {
    installHyphenationProvider(testHyphenationProvider);
    open(docx(HYPHENATED, ['fi-FI', 'fr-FR', 'it-IT', 'es-ES', 'pt-PT', 'de-DE']), false);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('fi-FI, fr-FR, it-IT (+2 more)');
    expect(warnings[0]).not.toContain('de-DE');
    expect(warnings[0]).toContain('Optional hyphens still work.');
  });

  test('the message prints a tag only as letters, digits, and hyphens', () => {
    expect(
      hyphenationSetupMessage('hyphenation.unsupported-language', ['fi-FI%s', `x${'a'.repeat(60)}`])
    ).toContain(`fi-FIs, x${'a'.repeat(34)}…`);
  });
});
