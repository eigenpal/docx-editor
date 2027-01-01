// A VML text box that fits its text (`v:textbox` style `mso-fit-shape-to-text`, ECMA-376
// Part 4, 19.1.2.22) saves the height the pages show it at, in its shape's `style` height
// (19.1.2.16 rect). The live document, its revision, and the undo history do not change.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { addingSettings } from './saved-page-view-fixture.ts';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { forEachSemanticDrawing } from '../../layout/semantic-record-queries.ts';
import { serializeOoxmlPart } from '../../store/package/ooxml-serialize.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { registerFinalLayout } from '../vml-fit-save.ts';
import { createDocxEditor } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const V = 'urn:schemas-microsoft-com:vml';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const HDR = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const box = (height: string, fit: string | null, story = p('Line one') + p('Line two')) =>
  `<w:p><w:r><w:t>Host</w:t></w:r><w:r><w:pict><v:rect id="Box" style="position:absolute;margin-left:0;margin-top:20pt;width:260pt;height:${height};z-index:1;mso-position-horizontal-relative:margin;mso-position-vertical-relative:paragraph">` +
  `<v:textbox${fit === null ? '' : ` style="mso-fit-shape-to-text:${fit}"`}><w:txbxContent>${story}</w:txbxContent></v:textbox></v:rect></w:pict></w:r></w:p>`;

function docx(body: string, header?: string): Uint8Array {
  const ns = `xmlns:w="${W}" xmlns:r="${R}" xmlns:v="${V}"`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdH" Type="${HDR}" Target="header1.xml"/></Relationships>`
    ),
    'word/header1.xml': strToU8(`<w:hdr ${ns}>${header ?? p('Head')}</w:hdr>`),
    'word/document.xml': strToU8(
      `<w:document ${ns}><w:body>${body}${p('Filler')}<w:sectPr>${header ? '<w:headerReference w:type="default" r:id="rIdH"/>' : ''}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`
    ),
  });
}

function mount(bytes: Uint8Array): PaginatedSurface {
  const result = mountPaginatedSurface(document.createElement('div'), bytes, { scale: 1 });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  return result.surface;
}

/** Laid-out box heights in points, in layout order. */
function laidOutHeights(surface: PaginatedSurface): number[] {
  const heights: number[] = [];
  forEachSemanticDrawing(surface.layout(), ({ drawing }) => {
    if (drawing.textboxStory) heights.push(drawing.textboxStory.extentHeight ?? Number.NaN);
  });
  return heights;
}

/** Each `style` height in a saved part, in document order. */
function savedHeights(bytes: Uint8Array, part = 'word/document.xml'): string[] {
  const xml = strFromU8(unzipSync(bytes)[part]!);
  return [...xml.matchAll(/<v:rect [^>]*style="[^"]*?height:([^;"]+)/g)].map((m) => m[1]!);
}

const pt = (value: number) => `${Number(value.toFixed(2))}pt`;

describe('saving a VML text box that fits its text', () => {
  test('an XML prompt never changes saved box heights in the body or a header', () => {
    const story = (cue: string) =>
      '<w:p><w:r><w:t>Start </w:t></w:r>' + cue + '<w:r><w:t> End</w:t></w:r></w:p>';
    const prompt =
      '<w:customXml w:element="Route"><w:customXmlPr><w:placeholder w:val="' +
      'Long name '.repeat(7) +
      '"/></w:customXmlPr></w:customXml>';
    for (const header of [false, true]) {
      const load = (cue: string) => {
        const shape = box('110pt', 't', story(cue));
        return mount(header ? docx(p('Body'), shape) : docx(shape));
      };
      const live = load(prompt),
        plain = load('');
      const part = header ? 'word/header1.xml' : 'word/document.xml';
      expect(laidOutHeights(live)[0]!).toBeGreaterThan(laidOutHeights(plain)[0]!);
      expect(savedHeights(live.save(), part)).toEqual(savedHeights(plain.save(), part));
    }
  });

  test('changing the reading scale does not resize a saved text box', () => {
    const bytes = docx(box('110pt', 't'));
    const reading = mount(
      addingSettings(
        bytes,
        '<w:readModeInkLockDown w:actualPg="0" w:w="540" w:h="690" w:fontSz="200%"/>'
      )
    );
    const printed = mount(bytes);
    expect(savedHeights(reading.save())).toEqual(savedHeights(printed.save()));
  });

  test('a hidden header still saves its fitted text box height', () => {
    const bytes = docx(p('Body'), box('110pt', 't'));
    const compact = mount(addingSettings(bytes, '<w:doNotDisplayPageBoundaries/>'));
    const header = 'word/header1.xml';
    expect(savedHeights(compact.save(), header)).toEqual(savedHeights(mount(bytes).save(), header));
  });

  test('a box authored too tall saves its laid-out height', () => {
    const surface = mount(docx(box('110pt', 't')));
    const [height] = laidOutHeights(surface);
    expect(height).toBeGreaterThan(20);
    expect(height).toBeLessThan(100);
    expect(savedHeights(surface.save())).toEqual([pt(height!)]);
  });

  test('a box authored too short saves its laid-out height', () => {
    const surface = mount(docx(box('20pt', 'true')));
    const [height] = laidOutHeights(surface);
    expect(savedHeights(surface.save())).toEqual([pt(height!)]);
  });

  test('the save adds no undo step or revision and leaves the live tree as authored', () => {
    const surface = mount(docx(box('110pt', 't')));
    const [before] = laidOutHeights(surface);
    const revision = surface.state().revision;
    const canUndo = surface.state().canUndo;
    const saved = surface.save();
    expect(surface.state().revision).toBe(revision);
    expect(surface.state().canUndo).toBe(canUndo);
    // The live tree keeps the authored value.
    expect(serializeOoxmlPart(surface.session.part())).toContain('height:110pt');
    expect(savedHeights(saved)).toEqual([pt(before!)]);
  });

  test('a box whose height already matches is written as authored', () => {
    const first = mount(docx(box('110pt', 't')));
    const fitted = savedHeights(first.save())[0]!;
    const again = mount(docx(box(fitted, 't')));
    expect(savedHeights(again.save())).toEqual([fitted]);
  });

  test('a box that does not fit its text keeps its height', () => {
    expect(savedHeights(mount(docx(box('110pt', null))).save())).toEqual(['110pt']);
    expect(savedHeights(mount(docx(box('110pt', 'f'))).save())).toEqual(['110pt']);
    expect(savedHeights(mount(docx(box('110pt', 'false'))).save())).toEqual(['110pt']);
  });

  test('a box in a header saves its laid-out height in the header part', () => {
    const surface = mount(docx(p('Body'), box('110pt', 't')));
    const [height] = laidOutHeights(surface);
    expect(height).toBeLessThan(100);
    expect(savedHeights(surface.save(), 'word/header1.xml')).toEqual([pt(height!)]);
  });

  test('a box with a table story saves its laid-out height', () => {
    const cell = (text: string) =>
      `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;
    const table =
      '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      `<w:tr>${cell('A1')}${cell('B1')}</w:tr><w:tr>${cell('A2')}${cell('B2')}</w:tr></w:tbl>`;
    const surface = mount(docx(box('20pt', 't', p('Top') + table + p('Bottom'))));
    const [height] = laidOutHeights(surface);
    expect(height).toBeGreaterThan(60);
    expect(savedHeights(surface.save())).toEqual([pt(height!)]);
  });
});

// A save before the text is measured with its final fonts would write a height from fallback
// metrics, which differs from the final layout. Such a save keeps the authored height.
describe('saving before the layout is final', () => {
  test('a surface whose fonts are not final keeps the authored height', () => {
    const surface = mount(docx(box('110pt', 't')));
    let final = false;
    registerFinalLayout(surface, () => final);
    expect(savedHeights(surface.save())).toEqual(['110pt']);
    final = true;
    expect(savedHeights(surface.save())[0]).not.toBe('110pt');
  });

  test('an editor that measures with fallback metrics keeps the authored height', async () => {
    const container = document.createElement('div');
    const editor = createDocxEditor({ container, document: docx(box('110pt', 't')) });
    expect(editor.fontMeasurement().measurer).toBe('fixed');
    expect(savedHeights(new Uint8Array(await editor.save()))).toEqual(['110pt']);
    editor.destroy();
  });
});
