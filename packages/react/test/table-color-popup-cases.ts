// Shared fixture and pointer helpers for the table color popup tests in both adapters
// (`table-color-popup.test.tsx` here, `packages/vue/test/table-color-popup.test.ts`).
//
// The table has a table style whose odd row band fills its cells (ECMA-376 Part 1, 17.7.6.6
// `tblStylePr`, `band1Horz`), and cell A1 has direct shading (17.4.32 `shd`, `CT_Shd`, in
// 17.4.69 `tcPr`, `CT_TcPr`). Clear cell fill removes the direct shading, so A1 shows the band
// fill of the style again.

import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const STYLES_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';

/** The band fill of the table style, `RRGGBB`. */
export const BAND_FILL = 'D9E2F3';
/** The direct fill of cell A1, `RRGGBB`. */
export const DIRECT_FILL = 'FF0000';

const STYLES =
  '<w:style w:type="table" w:styleId="Banded"><w:name w:val="Banded"/>' +
  '<w:tblPr><w:tblStyleRowBandSize w:val="1"/></w:tblPr>' +
  `<w:tblStylePr w:type="band1Horz"><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="${BAND_FILL}"/></w:tcPr></w:tblStylePr>` +
  '</w:style>';

const cell = (text: string, tcPr = ''): string =>
  `<w:tc>${tcPr}<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;

const BODY =
  '<w:tbl><w:tblPr><w:tblStyle w:val="Banded"/>' +
  '<w:tblLook w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>' +
  '</w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="3600"/></w:tblGrid>' +
  '<w:tr>' +
  cell('A1', `<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="${DIRECT_FILL}"/></w:tcPr>`) +
  cell('B1') +
  '</w:tr><w:tr>' +
  cell('A2') +
  cell('B2') +
  '</w:tr></w:tbl><w:p/>';

/** A banded table with a direct fill on A1. */
export const BANDED_TABLE_SOURCE: Uint8Array = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '</Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/_rels/document.xml.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rIdStyles" Type="${STYLES_REL}" Target="styles.xml"/></Relationships>`
  ),
  'word/styles.xml': strToU8(`<w:styles xmlns:w="${W}">${STYLES}</w:styles>`),
  'word/document.xml': strToU8(`<w:document xmlns:w="${W}"><w:body>${BODY}</w:body></w:document>`),
});

/** The `w:tcPr` of the cell that holds `text` in saved document bytes, or '' when it has none. */
export function savedCellProperties(bytes: ArrayBuffer, text: string): string {
  const xml = strFromU8(unzipSync(new Uint8Array(bytes))['word/document.xml']!);
  const cells = xml.match(/<w:tc>.*?<\/w:tc>/g) ?? [];
  const found = cells.find((value) => value.includes(`>${text}<`)) ?? '';
  return found.match(/<w:tcPr>.*?<\/w:tcPr>/)?.[0] ?? '';
}

/** The painted background of the cell that holds `text`, as `RRGGBB`, or null. */
export function paintedCellFill(container: Element, text: string): string | null {
  const cells = [...container.querySelectorAll<HTMLElement>('.docx-table-cell')];
  const found = cells.find((element) => element.textContent?.includes(text));
  const css = found?.style.backgroundColor ?? '';
  if (!css) return null;
  const hex = css.match(/^#([0-9a-f]{6})$/i)?.[1];
  if (hex) return hex.toUpperCase();
  const rgb = css.match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/);
  if (!rgb) return css;
  return rgb
    .slice(1, 4)
    .map((value) => Number(value).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

/**
 * The events of one mouse click, in browser order. `step` runs each dispatch, so a framework
 * test can render between events: a popup that closes on pointerdown then unmounts the target
 * before the click, as it does in a browser.
 */
export async function pointerClick(
  target: Element,
  step: (dispatch: () => void) => Promise<void> | void
): Promise<void> {
  const init = { bubbles: true, cancelable: true, composed: true, button: 0 };
  const PointerCtor =
    (globalThis as { PointerEvent?: typeof MouseEvent }).PointerEvent ?? MouseEvent;
  await step(() => target.dispatchEvent(new PointerCtor('pointerdown', init)));
  await step(() => target.dispatchEvent(new MouseEvent('mousedown', init)));
  await step(() => target.dispatchEvent(new PointerCtor('pointerup', init)));
  await step(() => target.dispatchEvent(new MouseEvent('mouseup', init)));
  // A browser fires no click on a target that left the document after pointerdown.
  if (!target.isConnected) return;
  await step(() => target.dispatchEvent(new MouseEvent('click', init)));
}
