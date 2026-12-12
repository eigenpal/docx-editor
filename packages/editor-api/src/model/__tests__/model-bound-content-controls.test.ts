/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A script writes a two-way bound plain text control (`w:dataBinding`, ECMA-376 Part 1,
// §17.5.2.6; `w:text`, §17.5.2.44) through the keystroke's write path, so the value also lands in
// the store node. A bound rich text control still refuses.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { isDocxEditorError } from '../../runtime/errors.ts';
import { serverRuntime } from './support/documents.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const STORE_ID = '{11111111-2222-3333-4444-555555555555}';
const NS = 'urn:example:form';

function control(tag: string, type: string, text: string): string {
  return (
    `<w:sdt><w:sdtPr><w:tag w:val="${tag}"/>` +
    `<w:dataBinding w:prefixMappings="xmlns:ns0='${NS}'" w:xpath="/ns0:form/ns0:${tag}" w:storeItemID="${STORE_ID}"/>` +
    `${type}</w:sdtPr><w:sdtContent><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:sdtContent></w:sdt>`
  );
}

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId2" Type="${OFFICE}/customXml" Target="../customXml/item1.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
    'customXml/item1.xml': strToU8(
      `<ns0:form xmlns:ns0="${NS}"><ns0:court>Leeds</ns0:court><ns0:note>Kept</ns0:note></ns0:form>`
    ),
    'customXml/itemProps1.xml': strToU8(
      `<ds:datastoreItem ds:itemID="${STORE_ID}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs/></ds:datastoreItem>`
    ),
    'customXml/_rels/item1.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OFFICE}/customXmlProps" Target="itemProps1.xml"/></Relationships>`
    ),
  });
}

const DOCUMENT = docx(
  control('court', '<w:text/>', 'Leeds') + control('note', '<w:richText/>', 'Kept')
);

describe('a script writes a bound control', () => {
  test('a bound plain text control takes insertText and writes the store node', async () => {
    const runtime = await serverRuntime(DOCUMENT);
    await runtime.run(async (context) => {
      const court = context.document.contentControls.getByTag('court').getFirst();
      court.insertText('York', 'Replace');
      await context.sync();
    });
    const saved = unzipSync(await runtime.save());
    const store = strFromU8(saved['customXml/item1.xml'] as Uint8Array);
    expect(store).toContain('<ns0:court>York</ns0:court>');
    expect(store).toContain('<ns0:note>Kept</ns0:note>');
    expect(strFromU8(saved['word/document.xml'] as Uint8Array)).toContain('w:dataBinding');
  });

  test('a bound rich text control still refuses the write', async () => {
    const runtime = await serverRuntime(DOCUMENT);
    let code = '';
    try {
      await runtime.run(async (context) => {
        const note = context.document.contentControls.getByTag('note').getFirst();
        note.insertText('Changed', 'Replace');
        await context.sync();
      });
    } catch (error) {
      if (!isDocxEditorError(error)) throw error;
      code = error.code;
    }
    expect(code).not.toBe('');
    const store = strFromU8(unzipSync(await runtime.save())['customXml/item1.xml'] as Uint8Array);
    expect(store).toContain('<ns0:note>Kept</ns0:note>');
  });
});
