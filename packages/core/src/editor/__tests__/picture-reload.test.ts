// The same document loaded again shows its pictures at once, in the box their extent reserves.
//
// A host that applies a server result reloads the editor with the changed bytes. The pictures
// in it are the same bytes as before: the editor decoded them already, so the reload lays them
// out ready instead of pending, with no second decode. While a picture is pending its box is
// already the size `wp:extent` (CT_PositiveSize2D, §20.4.2.7) states, so the text around it does not move when it arrives.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import {
  paragraphFragmentsOf,
  type InlineDrawingRecord,
  type SemanticLayout,
} from '../../layout/semantic-records.ts';
import { validateRasterHeader, type ImageDecodePort } from '../../store/package/image-resources.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { createEditorPictureCache } from '../editor-picture-cache.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';

const PNG_1X1 = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (c) => c.charCodeAt(0)
);

function docx(): Uint8Array {
  const picture =
    `<w:r><w:drawing><wp:inline><wp:extent cx="1828800" cy="914400"/>` +
    `<wp:docPr id="1" name="pic"/><a:graphic>` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="rId2"/></pic:blipFill><pic:spPr/></pic:pic>` +
    `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="png" ContentType="image/png"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}"><w:body>` +
        `<w:p><w:r><w:t>Before</w:t></w:r>${picture}</w:p><w:p><w:r><w:t>After</w:t></w:r></w:p>` +
        '<w:sectPr/></w:body></w:document>'
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL_NS}"><Relationship Id="rId2" Type="${R}/image" Target="media/image1.png"/></Relationships>`
    ),
    'word/media/image1.png': PNG_1X1,
  });
}

/** A list item whose marker is a picture bullet (`w:numPicBullet`, §17.9.20). */
function pictureBulletDocx(): Uint8Array {
  const V = 'urn:schemas-microsoft-com:vml';
  const O = 'urn:schemas-microsoft-com:office:office';
  const T = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="png" ContentType="image/png"/>' +
        `<Override PartName="/word/document.xml" ContentType="${T}.document.main+xml"/>` +
        `<Override PartName="/word/numbering.xml" ContentType="${T}.numbering+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/>` +
        '<w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Item</w:t></w:r></w:p>' +
        '<w:sectPr/></w:body></w:document>'
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL_NS}"><Relationship Id="rId3" Type="${R}/numbering" Target="numbering.xml"/></Relationships>`
    ),
    'word/numbering.xml': strToU8(
      `<w:numbering xmlns:w="${W}" xmlns:v="${V}" xmlns:r="${R}" xmlns:o="${O}">` +
        '<w:numPicBullet w:numPicBulletId="0"><w:pict><v:shape id="_x0000_i1030" ' +
        'type="#_x0000_t75" style="width:9pt;height:9pt" o:bullet="t">' +
        '<v:imagedata r:id="rId1"/></v:shape></w:pict></w:numPicBullet>' +
        '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/>' +
        '<w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlPicBulletId w:val="0"/>' +
        '<w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>' +
        '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>' +
        '</w:numbering>'
    ),
    'word/_rels/numbering.xml.rels': strToU8(
      `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${R}/image" Target="media/bullet.png"/></Relationships>`
    ),
    'word/media/bullet.png': PNG_1X1,
  });
}

function bulletOf(layout: SemanticLayout) {
  const picture = paragraphFragmentsOf(layout.pages[0]!)[0]?.marker?.picture;
  if (!picture) throw new Error('no picture bullet laid out');
  return picture;
}

function countingPort(): ImageDecodePort & { calls: number } {
  const port = {
    calls: 0,
    async decode(bytes: Uint8Array, mime: Parameters<ImageDecodePort['decode']>[1]) {
      port.calls += 1;
      const header = validateRasterHeader(bytes, mime);
      if (!header) throw new Error('header required');
      return { pixelWidth: header.pixelWidth, pixelHeight: header.pixelHeight, dpiX: 96, dpiY: 96 };
    },
  };
  return port;
}

function pictureIn(layout: SemanticLayout): { drawing: InlineDrawingRecord; afterY: number } {
  let drawing: InlineDrawingRecord | undefined;
  let afterY = -1;
  for (const block of layout.pages[0]!.fragments) {
    if (block.kind === 'table') continue;
    for (const line of block.lines) {
      drawing ??= line.drawings?.[0];
      if (line.spans.some((span) => span.text === 'After')) afterY = line.box.y;
    }
  }
  if (!drawing) throw new Error('no picture laid out');
  return { drawing, afterY };
}

async function until(check: () => boolean): Promise<void> {
  const end = Date.now() + 5_000;
  while (!check() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 5));
}

describe('a picture loaded again', () => {
  test('is ready in the first layout of the reload, without a second decode', async () => {
    const port = countingPort();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({ container, document: docx(), imageDecodePort: port });
    try {
      const pending = pictureIn(editor.surface!.layout());
      expect(pending.drawing.resource.kind).toBe('pending');
      await until(() => pictureIn(editor.surface!.layout()).drawing.resource.kind === 'ready');
      const ready = pictureIn(editor.surface!.layout());
      expect(ready.drawing.resource.kind).toBe('ready');
      // The pending box is the extent's size, so nothing after the picture moved.
      expect(ready.drawing.box).toEqual(pending.drawing.box);
      expect(ready.afterY).toBe(pending.afterY);
      expect(port.calls).toBe(1);

      editor.load(docx());
      const reloaded = pictureIn(editor.surface!.layout());
      expect(reloaded.drawing.resource.kind).toBe('ready');
      expect(reloaded.drawing.box).toEqual(ready.drawing.box);
      expect(port.calls).toBe(1);
    } finally {
      editor.destroy();
      container.remove();
    }
  });
});

describe('a picture bullet loaded again', () => {
  test('is ready in the first layout of the reload, without a second decode', async () => {
    const port = countingPort();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: pictureBulletDocx(),
      imageDecodePort: port,
    });
    try {
      expect(bulletOf(editor.surface!.layout()).resource.kind).toBe('pending');
      await until(() => bulletOf(editor.surface!.layout()).resource.kind === 'ready');
      const ready = bulletOf(editor.surface!.layout());
      expect(port.calls).toBe(1);

      editor.load(pictureBulletDocx());
      const reloaded = bulletOf(editor.surface!.layout());
      expect(reloaded.resource.kind).toBe('ready');
      expect(reloaded.box).toEqual(ready.box);
      expect(port.calls).toBe(1);
    } finally {
      editor.destroy();
      container.remove();
    }
  });
});

describe('createEditorPictureCache', () => {
  test('surfaces share one URL per picture, and an unused URL outlives the grace period only', async () => {
    const revoked: string[] = [];
    const cache = createEditorPictureCache((url) => revoked.push(url), 20);
    let minted = 0;
    const mint = () => `blob:picture-${(minted += 1)}`;
    const first = cache.urls.acquire('a', mint);
    // The reload's surface takes the URL before the first one lets go of it.
    expect(cache.urls.acquire('a', mint)).toBe(first);
    cache.urls.release(first);
    cache.urls.release(first);
    // Released by both, then taken again within the grace period: the same URL, not revoked.
    expect(cache.urls.acquire('a', mint)).toBe(first);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(revoked).toEqual([]);
    cache.urls.release(first);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(revoked).toEqual([first]);
    // After the revoke, the content mints a new URL.
    expect(cache.urls.acquire('a', mint)).not.toBe(first);
    expect(minted).toBe(2);
  });

  test('a URL the cache did not mint is revoked at once', () => {
    const revoked: string[] = [];
    const cache = createEditorPictureCache((url) => revoked.push(url), 20);
    cache.urls.release('blob:foreign');
    expect(revoked).toEqual(['blob:foreign']);
  });
});
