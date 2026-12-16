// Take test points from the painted rules, independently of the editor's hit test.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

// No cell starts in the narrow grid column to the left of the visible divider.
// w:gridSpan (CT_DecimalNumber, ECMA-376 Part 1 §17.4.17) joins the columns.
function table() {
  const edges = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((side) => `<w:${side} w:val="single" w:sz="4"/>`)
    .join('');
  const grid = [1800, 120, 90, 1830].map((width) => `<w:gridCol w:w="${width}"/>`).join('');
  const cell = (span: number, text: string) =>
    `<w:tc><w:tcPr><w:gridSpan w:val="${span}"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  return (
    '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/>' +
    `<w:tblBorders>${edges}</w:tblBorders></w:tblPr><w:tblGrid>${grid}</w:tblGrid>` +
    `<w:tr>${cell(4, 'Heading')}</w:tr><w:tr>${cell(2, 'First')}${cell(2, 'Second')}</w:tr>` +
    `<w:tr>${cell(2, 'Third')}${cell(2, 'Fourth')}</w:tr></w:tbl>`
  );
}

// w:footerReference (CT_HdrFtrRef, §17.10.2) opens a separate w:ftr (CT_HdrFtr,
// §17.10.3). Its editing decoration must not shift a border off the hit target.
const bytes = zipSync({
  '[Content_Types].xml': strToU8(
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      `<Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/>` +
      `<Override PartName="/word/footer1.xml" ContentType="${type}.footer+xml"/></Types>`
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${rel}"><Relationship Id="main" Type="${r}/officeDocument" Target="word/document.xml"/></Relationships>`
  ),
  'word/_rels/document.xml.rels': strToU8(
    `<Relationships xmlns="${rel}"><Relationship Id="foot" Type="${r}/footer" Target="footer1.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${table()}<w:sectPr>` +
      '<w:footerReference w:type="default" r:id="foot"/><w:pgSz w:w="10500" w:h="11000"/>' +
      '<w:pgMar w:top="1000" w:bottom="2500" w:left="1000" w:right="1000" w:footer="500"/></w:sectPr></w:body></w:document>'
  ),
  'word/footer1.xml': strToU8(`<w:ftr xmlns:w="${w}">${table()}</w:ftr>`),
});

async function checkBorders(page: Page, table: Locator) {
  // The font pass can replace the table. Read its origin and rules together.
  await table.scrollIntoViewIfNeeded();
  const { left, top, strokes } = await table.evaluate((element) => {
    const { left, top } = element.getBoundingClientRect();
    const strokes = Array.from(element.querySelectorAll('[data-edge][data-stroke]'), (el) => {
      const b = el.getBoundingClientRect();
      return { side: el.getAttribute('data-edge'), x: b.x + b.width / 2, y: b.y + b.height / 2 };
    });
    return { left, top, strokes };
  });
  expect(strokes.length).toBeGreaterThan(10);
  const handle = page.locator('.docx-table-furniture [style*="resize"]');
  for (const { side, x, y } of strokes) {
    await page.mouse.move(10, 300);
    await page.mouse.move(x, y);
    if (Math.abs(x - left) < 1.5 || Math.abs(y - top) < 1.5) {
      await expect(handle).toHaveCount(0);
      continue;
    }
    const vertical = side === 'right' || side === 'left';
    const cursor = vertical ? 'col-resize' : 'row-resize';
    const actual = await page.evaluate(
      ({ x, y }) => getComputedStyle(document.elementFromPoint(x, y)!).cursor,
      { x, y }
    );
    expect(actual, `${side} at ${x}, ${y}`).toBe(cursor);
    await expect(handle).toHaveAttribute('data-active', 'true');
    const box = (await handle.boundingBox())!;
    const offset = vertical ? box.x + box.width / 2 - x : box.y + box.height / 2 - y;
    expect(Math.abs(offset)).toBeLessThan(1.5);
    await page.mouse.down();
    await expect(page.locator('.docx-table-resize-preview')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(page.locator('.docx-table-resize-preview')).toHaveCount(0);
  }
}

test('every painted rule offers the expected resize cursor in the active story', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 1200 });
  await page.route('**/resize-targets.docx', (route) =>
    route.fulfill({ body: Buffer.from(bytes) })
  );
  await page.goto(
    `http://localhost:${test.info().config.metadata.reactPort}/?fixture=resize-targets.docx`
  );
  const body = page.locator('.docx-page-content .docx-table-fragment');
  const footer = page.locator('[data-docx-hf="footer"] .docx-table-fragment');
  await expect(body).toBeVisible();
  await expect(footer).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await checkBorders(page, body);

  // The merged heading has no divider. Immediately below it, dragging the
  // same grid line moves both rows, even before the hover delay expires.
  const cells = body.locator('[data-cell-id]');
  const heading = (await cells.nth(0).boundingBox())!;
  const first = (await cells.nth(1).boundingBox())!;
  const x = first.x + first.width;
  const y = first.y + first.height / 2;
  await page.mouse.move(x, heading.y + heading.height / 2);
  await expect(page.locator('.docx-table-divider-handle')).toHaveCount(0);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 4, y);
  await page.mouse.up();
  for (const index of [1, 3]) {
    await expect
      .poll(async () => (await cells.nth(index).boundingBox())?.width)
      .toBeCloseTo(first.width - 4, 1);
  }
  expect(await cells.first().boundingBox()).toEqual(heading);

  const before = await footer.boundingBox();
  await footer.getByText('Heading', { exact: true }).dblclick();
  await expect(page.locator('[data-docx-hf-active]')).toBeVisible();
  expect(await footer.boundingBox()).toEqual(before);
  await checkBorders(page, footer);
});
