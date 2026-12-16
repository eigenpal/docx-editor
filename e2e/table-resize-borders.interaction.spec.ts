// Take test points from the painted rules, independently of the editor's hit test.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

// No cell starts in the narrow grid column to the left of the visible divider.
// w:gridSpan (CT_DecimalNumber, ECMA-376 Part 1 §17.4.17) joins the columns.
function table(borderSize = 4) {
  const edges = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((side) => `<w:${side} w:val="single" w:sz="${borderSize}"/>`)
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
const documentBytes = (body: string) =>
  zipSync({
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
      `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${body}<w:sectPr>` +
        '<w:footerReference w:type="default" r:id="foot"/><w:pgSz w:w="10500" w:h="11000"/>' +
        '<w:pgMar w:top="1000" w:bottom="2500" w:left="1000" w:right="1000" w:footer="500"/></w:sectPr></w:body></w:document>'
    ),
    'word/footer1.xml': strToU8(`<w:ftr xmlns:w="${w}">${table()}</w:ftr>`),
  });

// A visible guide alone does not prove that the handle receives the press.
function cursorAt(page: Page, x: number, y: number) {
  return page.evaluate(({ x, y }) => getComputedStyle(document.elementFromPoint(x, y)!).cursor, {
    x,
    y,
  });
}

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
    expect(await cursorAt(page, x, y), `${side} at ${x}, ${y}`).toBe(cursor);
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

async function openTable(page: Page, content: string) {
  await page.setViewportSize({ width: 1400, height: 1200 });
  const bytes = documentBytes(content);
  await page.route('**/resize-targets.docx', (route) =>
    route.fulfill({ body: Buffer.from(bytes) })
  );
  await page.goto(
    `http://localhost:${test.info().config.metadata.reactPort}/?fixture=resize-targets.docx&e2e=1`
  );
  await expect(page.locator('.docx-page-content .docx-table-fragment').first()).toBeVisible();
  // The editor replaces the initial table after it loads the font metrics.
  await page.waitForFunction(() => window.__DOCX_EDITOR_E2E__?.fontMeasurer() === 'shaped');
  await page.evaluate(() => document.fonts.ready);
}

test('every painted rule offers the expected resize cursor in the active story', async ({
  page,
}) => {
  await openTable(page, table());
  const body = page.locator('.docx-page-content .docx-table-fragment');
  const footer = page.locator('[data-docx-hf="footer"] .docx-table-fragment');
  await expect(footer).toBeVisible();
  await checkBorders(page, body);

  // The merged heading has no divider. Immediately below it, dragging the
  // same grid line moves both rows.
  const cells = body.locator('[data-cell-id]');
  const heading = (await cells.nth(0).boundingBox())!;
  const first = (await cells.nth(1).boundingBox())!;
  const x = first.x + first.width;
  const y = first.y + first.height / 2;
  await page.mouse.move(x, heading.y + heading.height / 2);
  const divider = page.locator('.docx-table-divider-handle');
  await expect(divider).toHaveCount(0);
  // Both cells must offer the same divider. A selection that starts in the
  // text and crosses that target must leave the document unchanged.
  for (const direction of [-1, 1]) {
    await page.mouse.move(x + direction * 6, y);
    await expect(divider).toHaveCount(0);
    await page.mouse.move(x + direction * 4, y);
    expect(await cursorAt(page, x + direction * 4, y)).toBe('col-resize');
  }
  await page.mouse.move(first.x + 14, y);
  await page.mouse.down();
  await page.mouse.move(x - 1, y, { steps: 6 });
  await expect(divider).toHaveCount(0);
  await page.mouse.move(x + 12, y);
  await expect(page.locator('.docx-table-resize-preview')).toHaveCount(0);
  await page.mouse.up();
  expect(await cells.nth(1).boundingBox()).toEqual(first);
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

test('a moving pointer gets the cursor immediately and the guide after 300 ms on the same divider', async ({
  page,
}) => {
  await openTable(page, table());
  const first = page.locator('.docx-page-content [data-cell-id]').nth(1);
  const { x, y, left } = await first.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return { x: Math.round(b.right), y: Math.round(b.bottom), left: Math.round(b.left) };
  });
  // Inspect the painted line and the cursor separately, including on entry.
  const now = new Date('2026-01-01T10:00:00Z');
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 5000));
  const check = async (dx: number, dy: number, cursor: string, visible: boolean) => {
    const state = await page.evaluate(
      ({ x, y }) => {
        const el = document.elementFromPoint(x, y)!;
        const line = getComputedStyle(el, '::after');
        return {
          cursor: getComputedStyle(el).cursor,
          visible: line.content !== 'none' && Number(line.opacity) > 0,
        };
      },
      { x: x + dx, y: y + dy }
    );
    expect(state, `offset ${dx}, ${dy}`).toEqual({ cursor, visible });
  };
  const move = async (dx: number, dy: number, cursor: string) => {
    await page.mouse.move(x + dx, y + dy);
    await check(dx, dy, cursor, false);
  };
  await page.mouse.move(x - 12, y - 10);
  for (const dx of [-4, -2, 0]) await move(dx, -10, 'col-resize');
  // Crossing a row on the same divider must not restart the delay.
  await page.clock.fastForward(299);
  for (let dy = -6; dy <= 6; dy++) await move(0, dy, 'col-resize');
  await page.clock.fastForward(1);
  await check(0, 6, 'col-resize', true);
  await page.mouse.move(x - 12, y - 10);
  await expect(page.locator('.docx-table-divider-handle')).toHaveCount(0);
  for (const dy of [-4, -2, 0]) await move(-12, dy, 'row-resize');
  for (let dx = -6; dx <= 6; dx++) await move(dx, 0, 'row-resize');
  // Pressing before the delay ends shows only the drag preview.
  await page.mouse.down();
  await expect(page.locator('.docx-table-resize-preview')).toBeVisible();
  await page.clock.fastForward(300);
  await check(6, 0, 'row-resize', false);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  // The wider row target must stop short of the fixed left border.
  await page.mouse.move(left, y - 4);
  expect(await cursorAt(page, left, y - 4)).not.toBe('row-resize');
  await move(left + 8 - x, -4, 'row-resize');
});

test('a nested table beside a visible divider leaves both tables independently resizable', async ({
  page,
}) => {
  // A w:tc (CT_Tc, §17.4.65) can contain a w:tbl (CT_Tbl, §17.4.37).
  // Zero cell margins put its left edge against the outer w:insideV (CT_Border, §17.4.24).
  await openTable(
    page,
    '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/>' +
      '<w:tblBorders><w:insideV w:val="single" w:sz="4"/></w:tblBorders>' +
      '<w:tblCellMar><w:left w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="4600"/></w:tblGrid>' +
      '<w:tr><w:tc><w:p><w:r><w:t>Outer</w:t></w:r></w:p></w:tc>' +
      `<w:tc>${table()}<w:p/></w:tc></w:tr></w:tbl>`
  );
  const cells = page.locator('.docx-page-content [data-cell-id]');
  const outer = cells.filter({ hasText: /^Outer$/ });
  const inner = cells.filter({ hasText: /^First$/ });
  const drag = async (target: Locator, delta: number) => {
    const x = await target.locator('[data-edge="right"]').evaluate((el) => {
      const border = el.getBoundingClientRect();
      return border.x + border.width / 2;
    });
    const y = await inner.evaluate((el) => {
      const row = el.getBoundingClientRect();
      return row.y + row.height / 2;
    });
    await page.mouse.move(x, y);
    await expect(page.locator('.docx-table-divider-handle')).toHaveAttribute('data-active', 'true');
    await page.mouse.down();
    await page.mouse.move(x + delta, y);
    await page.mouse.up();
  };
  const width = (cell: Locator) => cell.evaluate((el) => el.getBoundingClientRect().width);
  const outerWidth = await width(outer);
  const innerWidth = await width(inner);
  await drag(outer, 6);
  await expect.poll(() => width(outer)).toBeCloseTo(outerWidth + 6, 1);
  expect(await width(inner)).toBeCloseTo(innerWidth, 1);
  await drag(inner, -4);
  await expect.poll(() => width(inner)).toBeCloseTo(innerWidth - 4, 1);
  expect(await width(outer)).toBeCloseTo(outerWidth + 6, 1);
});

test('thick borders accept drags across the painted width and leave adjacent text accessible', async ({
  page,
}) => {
  // w:sz="80" (CT_Border, §17.3.4, ST_EighthPointMeasure, §17.18.23)
  // paints a 10 pt rule. Its far side falls outside the usual 10 px handle.
  await openTable(page, table(80));
  const cells = page.locator('.docx-page-content [data-cell-id]');
  for (const [index, side] of [
    [0, 'bottom'],
    [1, 'right'],
    [2, 'right'],
  ] as const) {
    const cell = cells.nth(index);
    const vertical = side === 'right';
    const { x, y, edge } = await cell.locator(`[data-edge="${side}"]`).evaluate((el, side) => {
      const b = el.getBoundingClientRect();
      const c = el.closest('[data-cell-id]')!.getBoundingClientRect();
      return {
        // The middle of the heading sits over the next row's column divider.
        x: side === 'right' ? b.right - 1 : b.x + b.width / 4,
        y: side === 'bottom' ? b.bottom - 1 : b.y + b.height / 2,
        edge: c[side],
      };
    }, side);
    expect((vertical ? x : y) - edge).toBeGreaterThan(5);
    await page.mouse.move(x, y);
    expect(await cursorAt(page, x, y)).toBe(vertical ? 'col-resize' : 'row-resize');
    await page.mouse.down();
    await page.mouse.move(x + (vertical ? 4 : 0), y + (vertical ? 0 : 4));
    await page.mouse.up();
    await expect
      .poll(() => cell.evaluate((el, side) => el.getBoundingClientRect()[side], side))
      .toBeCloseTo(edge + 4, 1);
    await page.mouse.move(x + (vertical ? 8 : 0), y + (vertical ? 0 : 8));
    await expect(page.locator('.docx-table-furniture [style*="resize"]')).toHaveCount(0);
  }
});
