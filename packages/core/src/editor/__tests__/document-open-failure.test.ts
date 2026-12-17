import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import type { DocumentOpenDiagnosticCode } from '../../automation/diagnostic-vocabulary.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { blankDocumentBytes } from '../../store/package/blank-document.ts';
import { createDocumentOpenFailureState, documentOpenFailure } from '../document-open-failure.ts';
import { createEditorDiagnostics } from '../editor-diagnostics.ts';
import { resolveEditorModules } from '../../contracts/modules.ts';

describe('snapshot().openFailure', () => {
  test('reads null before any document and after a document opens', () => {
    const editor = createDocxEditor({ container: document.createElement('div') });
    expect(editor.snapshot().openFailure).toBeNull();
    editor.load(blankDocumentBytes());
    expect(editor.snapshot().openFailure).toBeNull();
  });

  test('reports a refused open as a stable code, never the engine text', () => {
    const editor = createDocxEditor({ container: document.createElement('div') });
    editor.on('error', () => {});
    editor.load(strToU8('not a zip'));
    const failure = editor.snapshot().openFailure;
    expect(failure).toEqual({ code: 'open.zip-corrupt', reason: 'damaged' });
    expect(Object.isFrozen(failure)).toBe(true);
    expect(editor.snapshot().parseError).not.toBeNull();
  });

  test('a second refusal of the same bytes is a new object', () => {
    const editor = createDocxEditor({ container: document.createElement('div') });
    editor.on('error', () => {});
    const bytes = strToU8('not a zip');
    editor.load(bytes);
    const first = editor.snapshot().openFailure;
    editor.load(bytes);
    const second = editor.snapshot().openFailure;
    expect(second).toEqual(first!);
    expect(second).not.toBe(first);
  });

  test('stays reference-stable while nothing moves', () => {
    const editor = createDocxEditor({ container: document.createElement('div') });
    editor.on('error', () => {});
    editor.load(strToU8('not a zip'));
    expect(editor.snapshot().openFailure).toBe(editor.snapshot().openFailure);
  });

  test('a later open clears it', () => {
    const editor = createDocxEditor({ container: document.createElement('div') });
    editor.on('error', () => {});
    editor.load(strToU8('not a zip'));
    expect(editor.snapshot().openFailure).not.toBeNull();
    editor.load(blankDocumentBytes());
    expect(editor.snapshot().openFailure).toBeNull();
    expect(editor.snapshot().parseError).toBeNull();
  });

  test('zero bytes open as a blank one-page document', () => {
    for (const empty of [new Uint8Array(0), new ArrayBuffer(0)]) {
      const editor = createDocxEditor({
        container: document.createElement('div'),
        document: empty,
      });
      expect(editor.snapshot().openFailure).toBeNull();
      expect(editor.snapshot().parseError).toBeNull();
      expect(editor.surface!.state().pageCount).toBe(1);
    }
    const loaded = createDocxEditor({ container: document.createElement('div') });
    loaded.load(new Uint8Array(0));
    expect(loaded.snapshot().openFailure).toBeNull();
    expect(loaded.surface!.state().pageCount).toBe(1);
  });

  test('a compound file reads as the legacy format or as password-protected', () => {
    const compound = (stream: string): Uint8Array => {
      const bytes = new Uint8Array(512 * 3);
      bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
      const entry = 512 + 128;
      for (let i = 0; i < stream.length; i++) bytes[entry + i * 2] = stream.charCodeAt(i);
      bytes[entry + 0x40] = (stream.length + 1) * 2;
      bytes[entry + 0x42] = 2;
      return bytes;
    };
    const editor = createDocxEditor({ container: document.createElement('div') });
    editor.on('error', () => {});
    editor.load(compound('WordDocument'));
    expect(editor.snapshot().openFailure).toEqual({
      code: 'open.legacy-binary-format',
      reason: 'legacy-format',
    });
    editor.load(compound('EncryptedPackage'));
    expect(editor.snapshot().openFailure).toEqual({
      code: 'open.password-protected',
      reason: 'password-protected',
    });
  });

  test('a source that is not bytes reads as not a .docx document', () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: 'Blank' as 'blank',
    });
    expect(editor.snapshot().openFailure).toEqual({
      code: 'open.unsupported-source',
      reason: 'not-docx',
    });
  });

  test('load() of a source that is not bytes reports it when nothing is mounted', () => {
    const editor = createDocxEditor({ container: document.createElement('div') });
    editor.on('error', () => {});
    editor.load('not-a-source' as 'blank');
    expect(editor.snapshot().openFailure).toEqual({
      code: 'open.unsupported-source',
      reason: 'not-docx',
    });
    expect(editor.snapshot().isLoading).toBe(false);
  });

  test('a refusal outside a mount emits, so event-driven hosts see it', () => {
    const editor = createDocxEditor({ container: document.createElement('div') });
    editor.on('error', () => {});
    let emitted = 0;
    editor.on('selectionChange', () => (emitted += 1));
    editor.load('not-a-source' as 'blank');
    expect(emitted).toBeGreaterThan(0);
  });

  test('load() of a source that is not bytes keeps a mounted document and no refusal', () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: blankDocumentBytes(),
    });
    editor.on('error', () => {});
    editor.load('not-a-source' as 'blank');
    expect(editor.snapshot().openFailure).toBeNull();
    expect(editor.surface).not.toBeNull();
  });

  test('a new open clears the previous refusal before a large document is scheduled', () => {
    const editor = createDocxEditor({ container: document.createElement('div') });
    editor.on('error', () => {});
    editor.load(strToU8('not a zip'));
    expect(editor.snapshot().openFailure).not.toBeNull();
    // Large enough that the open yields a frame before it parses.
    editor.load(new Uint8Array(600 * 1024));
    expect(editor.snapshot().isOpening).toBe(true);
    expect(editor.snapshot().openFailure).toBeNull();
  });

  for (const action of ['flush', 'replace'] as const) {
    test(`a refusal after ${action} publishes the end of a scheduled open once`, () => {
      const editor = createDocxEditor({ container: document.createElement('div') });
      editor.on('error', () => {});
      try {
        editor.load(new Uint8Array(600 * 1024));
        expect(editor.snapshot().isOpening).toBe(true);
        let failures = 0;
        editor.on('selectionChange', () => {
          const snapshot = editor.snapshot();
          if (!snapshot.isOpening && snapshot.openFailure) failures++;
        });
        if (action === 'flush') editor.scrollToPage(1);
        else editor.load(strToU8('not a zip'));
        expect(failures).toBe(1);
      } finally {
        editor.destroy();
      }
    });
  }

  test('a crashed open reports open.failed and publishes it', () => {
    let published = 0;
    const state = createDocumentOpenFailureState(() => (published += 1));
    state.crash();
    expect(state.failure).toEqual({ code: 'open.failed', reason: 'unknown' });
    expect(state.parseError).not.toBeNull();
    expect(published).toBe(1);
  });

  test('diagnostics call onOpenCrash once for an open that throws in a later slice', () => {
    let crashes = 0;
    const diagnostics = createEditorDiagnostics({
      modules: resolveEditorModules([]),
      events: { emitDiagnostic: () => {}, on: () => () => {} },
      onOpenCrash: () => (crashes += 1),
    });
    // No open in flight: a font remount that throws is not a refused open.
    diagnostics.openCrashed(new Error('remount'));
    expect(crashes).toBe(0);
    diagnostics.openStarted(blankDocumentBytes());
    expect(() =>
      diagnostics.continueOpen(() => {
        throw new Error('layout');
      })
    ).toThrow('layout');
    expect(crashes).toBe(1);
  });

  test('every open code has a reason', () => {
    const codes: Record<DocumentOpenDiagnosticCode, string> = {
      'open.zip-corrupt': 'damaged',
      'open.zip-invalid-entry-name': 'damaged',
      'open.xml-malformed': 'damaged',
      'open.content-types-invalid': 'damaged',
      'open.relationships-invalid': 'damaged',
      'open.unsupported-source': 'not-docx',
      'open.missing-main-document': 'not-docx',
      'open.zip-entry-limit': 'too-large',
      'open.zip-size-limit': 'too-large',
      'open.zip-ratio-limit': 'too-large',
      'open.xml-part-size-limit': 'too-large',
      'open.xml-depth-limit': 'too-large',
      'open.xml-element-limit': 'too-large',
      'open.relationship-limit': 'too-large',
      'open.part-limit': 'too-large',
      'open.xml-dtd-forbidden': 'blocked',
      'open.invalid-limits': 'unknown',
      'open.failed': 'unknown',
    };
    for (const [code, reason] of Object.entries(codes)) {
      expect(documentOpenFailure(code as DocumentOpenDiagnosticCode).reason).toBe(reason as never);
    }
  });
});

describe('package kinds at open', () => {
  const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
  const RELS_DEFAULT =
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>';

  test('a workbook renamed to .docx reads as not a .docx document', () => {
    const editor = createDocxEditor({ container: document.createElement('div') });
    editor.on('error', () => {});
    editor.load(
      zipSync({
        '[Content_Types].xml': strToU8(
          `<Types xmlns="${CT}">${RELS_DEFAULT}<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`
        ),
        '_rels/.rels': strToU8(
          `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="xl/workbook.xml"/></Relationships>`
        ),
        'xl/workbook.xml': strToU8(
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>'
        ),
      })
    );
    expect(editor.snapshot().openFailure).toEqual({
      code: 'open.missing-main-document',
      reason: 'not-docx',
    });
    editor.destroy();
  });

  test('a main part stored in another letter case opens and saves under its stored name', async () => {
    const editor = createDocxEditor({ container: document.createElement('div') });
    editor.load(
      zipSync({
        '[Content_Types].xml': strToU8(
          `<Types xmlns="${CT}">${RELS_DEFAULT}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
        ),
        '_RELS/.RELS': strToU8(
          `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
        ),
        'Word/Document.xml': strToU8(
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Stored name</w:t></w:r></w:p></w:body></w:document>'
        ),
      })
    );
    expect(editor.snapshot().openFailure).toBeNull();
    expect(editor.surface?.session.bodyText()).toContain('Stored name');
    const names = Object.keys(unzipSync(new Uint8Array(await editor.save()))).sort();
    expect(names).toEqual(['Word/Document.xml', '[Content_Types].xml', '_RELS/.RELS'].sort());
    editor.destroy();
  });

  test('an unreadable custom XML part keeps its relationships part after an edit and save', async () => {
    const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const itemRels = `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/customXmlProps" Target="itemProps1.xml"/></Relationships>`;
    const editor = createDocxEditor({ container: document.createElement('div') });
    editor.load(
      zipSync({
        '[Content_Types].xml': strToU8(
          `<Types xmlns="${CT}">${RELS_DEFAULT}<Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/></Types>`
        ),
        '_rels/.rels': strToU8(
          `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
        ),
        'word/document.xml': strToU8(
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p></w:body></w:document>'
        ),
        'word/_rels/document.xml.rels': strToU8(
          `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${R}/customXml" Target="../customXml/item1.xml"/></Relationships>`
        ),
        'customXml/item1.xml': strToU8('<root><a>truncated'),
        'customXml/_rels/item1.xml.rels': strToU8(itemRels),
        'customXml/itemProps1.xml': strToU8(
          '<ds:datastoreItem ds:itemID="{0B6E2C4A-1F3D-4E5A-8B7C-9D0E1F2A3B4C}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"/>'
        ),
      })
    );
    expect(editor.snapshot().openFailure).toBeNull();
    expect(editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
    const saved = unzipSync(new Uint8Array(await editor.save()));
    expect(Object.keys(saved)).toContain('customXml/_rels/item1.xml.rels');
    expect(new TextDecoder().decode(saved['customXml/item1.xml'])).toBe('<root><a>truncated');
    editor.destroy();
  });
});
