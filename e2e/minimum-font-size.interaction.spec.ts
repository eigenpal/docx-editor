import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import type { UnsupportedElementHost } from '@docx-editor.dev/core/output';
import { INLINE_PICTURE_RUN, inlinePictureDocument } from './empty-line-composition-fixture.ts';

// Exercise the real browser preference. Overriding font-size with a host rule
// would also replace the requested size on runs above the minimum.
test.use({
  launchOptions: async ({ browserName }, provide) => {
    await provide(
      browserName === 'firefox'
        ? { firefoxUserPrefs: { 'font.minimum-size.ja': 16 } }
        : { args: ['--blink-settings=minimumFontSize=16'] }
    );
  },
});

const root = `/@fs/${resolve(import.meta.dirname, '..')}`;
const text = 'abcd '.repeat(18) + 'STOP';
const run = (value: string, size: number) =>
  `<w:r><w:rPr><w:rFonts w:ascii="Liberation Mono" w:hAnsi="Liberation Mono"/><w:sz w:val="${size}"/><w:lang w:val="ja-JP"/></w:rPr><w:t>${value}</w:t></w:r>`;
const bytes = inlinePictureDocument(
  `<w:p>${run(text, 16)}</w:p>` +
    '<w:tbl><w:tblPr><w:tblW w:w="7200" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="7200"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="7200" w:type="dxa"/></w:tcPr>' +
    `<w:p><w:pPr><w:jc w:val="right"/></w:pPr>${run('grid '.repeat(10) + 'END', 16)}</w:p>` +
    `</w:tc></w:tr></w:tbl><w:p>${run('Large', 30)}${run('small', 14)}</w:p>`
);

async function open(page: Page, port: number, input = bytes) {
  await page.goto(`http://localhost:${port}/@vite/client`);
  const editor = await page.evaluateHandle(
    async ({ root, data }) => {
      const { createDocxEditor } = await import(`${root}/packages/core/src/editor/docx-editor.ts`);
      await import(`${root}/packages/core/src/styles/editor.css`);
      document.documentElement.lang = 'en';
      const face = new FontFace(
        'Liberation Mono',
        `url("${root}/packages/fonts/assets/LiberationMono-Regular.ttf")`
      );
      document.fonts.add(await face.load());
      const control = document.createElement('span');
      control.lang = 'ja-JP';
      control.style.cssText = 'display:block;font:8px/1 monospace';
      control.textContent = 'control';
      const container = document.createElement('div');
      document.body.replaceChildren(control, container);
      return createDocxEditor({ container, document: new Uint8Array(data), fonts: [], zoom: 1 });
    },
    { root, data: [...input] }
  );
  await expect(page.getByText('control', { exact: true })).toHaveCSS('height', '16px');
  await expect(page.locator('.docx-line').first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return editor;
}

test('small document text fits the page and cell at each zoom with a browser minimum', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'This runner has no WebKit minimum font preference.');
  const editor = await open(page, info.project.metadata.reactPort);
  await expect(page.locator('.docx-line').first()).toHaveText(text);
  const measure = async (zoom: number) =>
    editor.evaluate((instance, scale) => {
      if (!instance.setZoom(scale).ok) throw new Error('Zoom failed');
      const page = document.querySelector('.docx-page')!.getBoundingClientRect();
      return [...document.querySelectorAll('.docx-line')].map((line) => {
        const range = document.createRange();
        range.selectNodeContents(line);
        const box = range.getBoundingClientRect();
        const bounds = line.closest('.docx-table-cell,.docx-page-content')!.getBoundingClientRect();
        return {
          text: line.textContent,
          left: (box.left - page.left) / scale,
          width: box.width / scale,
          overflow: Math.max(bounds.left - box.left, box.right - bounds.right),
        };
      });
    }, zoom);
  // At 200% even the smallest run clears the browser minimum.
  const reference = await measure(2);
  expect(reference).toHaveLength(3);
  for (const zoom of [1, 0.75, 0.5, 1.25, 1.5, 1]) {
    const lines = await measure(zoom);
    expect(lines.map((line) => line.text)).toEqual(reference.map((line) => line.text));
    for (const [i, line] of lines.entries()) {
      expect(line.overflow).toBeLessThan(1);
      expect(Math.abs(line.width - reference[i]!.width)).toBeLessThan(1.5);
      expect(Math.abs(line.left - reference[i]!.left)).toBeLessThan(1);
    }
  }
  const last = page.locator('.docx-line').first().locator('[data-start]').last();
  await expect(last).toHaveAttribute('lang', 'ja-JP');
  await last.click();
  await page.keyboard.press('End');
  const end = await last.evaluate((el) => el.getBoundingClientRect().right);
  const caret = page.locator('.docx-editor-one-surface__caret');
  await expect
    .poll(async () => {
      const box = await caret.boundingBox();
      return box ? Math.abs(box.x - end) : Infinity;
    })
    .toBeLessThan(2);
  await page.keyboard.press('Shift+ArrowLeft');
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('P');
  await page.keyboard.type('X');
  await expect(page.locator('.docx-line').first()).toHaveText(text.slice(0, -1) + 'X');
  await editor.evaluate((instance) => instance.exec({ type: 'undo' }));
  await expect(page.locator('.docx-line').first()).toHaveText(text);
  await editor.evaluate((instance) => instance.destroy());
});

test('a live minimum change waits for pending composition and repaints after commit', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName !== 'chromium', 'Input.imeSetComposition requires Chromium.');
  const editor = await open(page, info.project.metadata.reactPort);
  const line = page.locator('.docx-line').first();
  const last = line.locator('[data-start]').last();
  const size = () => last.evaluate((el) => parseFloat(el.style.fontSize));
  const initialSize = await size();
  await last.click();
  await page.keyboard.press('End');
  const input = await page.context().newCDPSession(page);
  await input.send('Input.imeSetComposition', { text: 'ok', selectionStart: 2, selectionEnd: 2 });
  await expect(line).toHaveText(text + 'ok');
  // Simulate the layout change that a live preference update sends to ResizeObserver.
  const probe = page.locator('[data-docx-font-probe]');
  await probe.evaluate(async (el) => {
    el.style.minHeight = '22px';
    for (let frame = 0; frame < 3; frame++) {
      await new Promise(requestAnimationFrame);
    }
  });
  await expect(line).toHaveText(text + 'ok');
  await input.send('Input.insertText', { text: 'ok' });
  await expect.poll(size).toBeGreaterThanOrEqual(22);
  await expect(line).toHaveText(text + 'ok');
  await probe.evaluate((el) => {
    el.style.minHeight = '1lh';
  });
  await expect.poll(size).toBe(initialSize);
  await expect(line).toHaveText(text + 'ok');
  await editor.evaluate((instance) => instance.destroy());
});

test('a checkbox keeps its hit area and focus ring while its glyph follows the zoom', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'This runner has no WebKit minimum font preference.');
  const input = inlinePictureDocument(
    '<w:p><w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Option"/>' +
      '<w:checkBox><w:size w:val="16"/><w:checked w:val="0"/></w:checkBox></w:ffData></w:fldChar></w:r>' +
      '<w:r><w:instrText xml:space="preserve"> FORMCHECKBOX </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
  );
  const editor = await open(page, info.project.metadata.reactPort, input);
  const checkbox = page.getByRole('checkbox', { name: 'Option' });
  for (const zoom of [1, 0.5, 2]) {
    await editor.evaluate((instance, value) => instance.setZoom(value), zoom);
    await checkbox.focus();
    const sizes = await checkbox.evaluate((el) => {
      const target = el.querySelector('.docx-form-checkbox-hit')!.getBoundingClientRect();
      const glyph = getComputedStyle(el, '::before');
      const style = getComputedStyle(el);
      const scale = el.getBoundingClientRect().width / parseFloat(style.width);
      return {
        target: Math.min(target.width, target.height),
        glyph: parseFloat(glyph.width) * scale,
        ring: parseFloat(style.outlineWidth) * scale,
        offset: parseFloat(style.outlineOffset) * scale,
      };
    });
    expect(sizes.target).toBeGreaterThanOrEqual(23.99);
    expect(sizes.ring).toBeCloseTo(2, 1);
    expect(sizes.offset).toBeCloseTo(2, 1);
    expect(sizes.glyph).toBeCloseTo(8 * (4 / 3) * zoom, 1);
  }
  await page.keyboard.press('Space');
  await expect(checkbox).toBeChecked();
  await expect(checkbox).toBeFocused();
  await editor.evaluate((instance) => instance.destroy());
});

test('a table in an inline text box keeps its thin border and document size', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'This runner has no WebKit minimum font preference.');
  const uri = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
  const table =
    '<w:tbl><w:tblPr><w:tblW w:w="3200" w:type="dxa"/><w:tblBorders>' +
    '<w:top w:val="single" w:sz="2"/></w:tblBorders></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="3200"/></w:tblGrid><w:tr><w:tc>' +
    '<w:tcPr><w:tcW w:w="3200" w:type="dxa"/></w:tcPr>' +
    `<w:p>${run('Table', 12)}</w:p></w:tc></w:tr></w:tbl>`;
  const drawing = (id: number) =>
    '<w:r><w:drawing><wp:inline>' +
    `<wp:extent cx="2540000" cy="762000"/><wp:docPr id="${id}" name="Box"/>` +
    `<a:graphic><a:graphicData uri="${uri}"><wps:wsp xmlns:wps="${uri}"><wps:cNvSpPr txBox="1"/>` +
    '<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2540000" cy="762000"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>' +
    '<a:ln w="3175"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></wps:spPr>' +
    `<wps:txbx><w:txbxContent>${table}</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp>` +
    '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
  // Use an identical box beside a large run as the reference. Engines can
  // round a thin border to different widths on high-density displays.
  const input = inlinePictureDocument(
    `<w:p>${run('Before', 16)}${drawing(1)}</w:p><w:p>${run('Before', 60)}${drawing(2)}</w:p>`
  );
  const editor = await open(page, info.project.metadata.reactPort, input);
  const box = page.locator('.docx-drawing-textbox');
  await expect(box).toHaveCount(2);
  await expect(box.first()).toContainText('Table');
  for (const zoom of [1, 0.5, 2]) {
    await editor.evaluate((instance, value) => instance.setZoom(value), zoom);
    const sizes = await box.evaluateAll((elements) =>
      elements.map((el) => {
        const rule = el.querySelector('.docx-table-border-edge-stroke[data-edge="top"]')!;
        const frame = el.querySelector('.docx-drawing-textbox-box')!;
        const frameStyle = getComputedStyle(frame);
        const factor = frame.getBoundingClientRect().width / parseFloat(frameStyle.width);
        const text = el.querySelector('.docx-table-cell [data-start]')!;
        const spacer = el.parentElement!.querySelector<HTMLElement>(
          '.docx-inline-drawing-advance'
        )!;
        const range = document.createRange();
        range.selectNodeContents(text);
        return {
          advanceError: Math.abs((el as HTMLElement).offsetWidth - spacer.offsetWidth),
          border: rule.getBoundingClientRect().height,
          frame: parseFloat(frameStyle.borderTopWidth) * factor,
          width: range.getBoundingClientRect().width,
        };
      })
    );
    expect(sizes[0]!.width).toBeCloseTo(5 * 0.6 * 6 * (4 / 3) * zoom, 0);
    expect(sizes[0]!.advanceError).toBeLessThanOrEqual(1);
    expect(sizes[1]!.border).toBeGreaterThan(0);
    expect(sizes[1]!.frame).toBeGreaterThan(0);
    expect(sizes[0]!.border).toBeCloseTo(sizes[1]!.border, 1);
    expect(sizes[0]!.frame).toBeCloseTo(sizes[1]!.frame, 1);
  }
  await editor.evaluate((instance) => instance.destroy());
});

test('drawing labels and embedded controls keep their screen size beside small text', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'This runner has no WebKit minimum font preference.');
  const picture = INLINE_PICTURE_RUN.replace('r:embed="pic"', 'r:embed="missing"');
  const equation =
    '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">' +
    '<m:unsupported><m:r><m:t>unknown</m:t></m:r></m:unsupported></m:oMath>';
  const input = inlinePictureDocument(
    `<w:p>${run('a', 16)}${picture}</w:p><w:p>${run('b', 16)}${equation}</w:p>`
  );
  const editor = await open(page, info.project.metadata.reactPort, input);
  const card = page.locator('.docx-drawing-placeholder-card');
  await expect(card).toBeVisible();
  const metrics = await card.evaluate((el) => {
    const label = el.querySelector<HTMLElement>('.docx-drawing-placeholder-label')!;
    label.lang = 'ja-JP';
    const rect = el.getBoundingClientRect();
    const css = getComputedStyle(el);
    const range = document.createRange();
    range.selectNodeContents(label);
    return {
      width: rect.width,
      border: (parseFloat(css.borderTopWidth) * rect.width) / parseFloat(css.width),
      labelHeight: range.getClientRects()[0]!.height,
    };
  });
  expect(metrics.width).toBeCloseTo(100 * (4 / 3), 1);
  expect(metrics.border).toBeCloseTo(1);
  expect(metrics.labelHeight).toBeGreaterThanOrEqual(15);
  const stop = await page.evaluateHandle(async (root) => {
    const { observeUnsupportedElements } = await import(
      `${root}/packages/core/src/output/unsupported-elements.ts`
    );
    return observeUnsupportedElements(document.body, (hosts: readonly UnsupportedElementHost[]) => {
      for (const host of hosts) {
        if (host.slot.firstChild) continue;
        const button = document.createElement('button');
        button.lang = 'ja-JP';
        button.textContent = 'A';
        button.style.cssText = 'display:block;width:40px;padding:0;border:0;font:8px/1 monospace';
        host.slot.append(button);
        host.setCustomized(true);
      }
    });
  }, root);
  const buttons = page.locator('.docx-unsupported-slot button');
  for (const zoom of [1, 0.75, 2, 1]) {
    await editor.evaluate((instance, value) => instance.setZoom(value), zoom);
    await expect(buttons).toHaveCount(2);
    for (const button of await buttons.all()) {
      const box = await button.boundingBox();
      expect(box!.width).toBeCloseTo(40, 1);
      expect(box!.height).toBeCloseTo(16, 1);
    }
  }
  await stop.evaluate((disconnect) => disconnect());
  await editor.evaluate((instance) => instance.destroy());
});

test('standalone paint keeps a visible border and link focus ring at low zoom', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'This runner has no WebKit minimum font preference.');
  await page.goto(`http://localhost:${info.project.metadata.reactPort}/@vite/client`);
  await page.evaluate(async (root) => {
    const { readOoxmlPart } = await import(`${root}/packages/core/src/store/index.ts`);
    const { createFixedMeasurer, layoutSemanticDocument } = await import(
      `${root}/packages/core/src/layout/index.ts`
    );
    const { paintSemanticLayout } = await import(`${root}/packages/core/src/output/index.ts`);
    await import(`${root}/packages/core/src/styles/editor.css`);
    const part = readOoxmlPart(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="2"/></w:pBdr></w:pPr>' +
        '<w:hyperlink w:anchor="top"><w:r><w:rPr><w:sz w:val="20"/><w:lang w:val="ja-JP"/></w:rPr>' +
        '<w:t>Link</w:t></w:r></w:hyperlink><w:r><w:br w:type="page"/></w:r></w:p></w:body></w:document>',
      { name: '/word/document.xml', contentType: 'app/xml' }
    );
    const layout = layoutSemanticDocument(part.part, 1, {
      measurer: createFixedMeasurer(6, 14),
      projectLink: () => ({ id: 'link', kind: 'internal', href: '#top' }),
    });
    const container = document.createElement('div');
    container.className = 'docx-editor';
    document.body.replaceChildren(container);
    paintSemanticLayout(container, layout, {
      scale: 2 / 3,
      ariaHidden: false,
      showParagraphMarks: true,
    });
  }, root);
  await expect(page.locator('[data-docx-font-probe]')).toHaveCount(0);
  const link = page.locator('a.docx-hyperlink');
  await link.focus();
  const metrics = await link.evaluate((el) => {
    const fragment = el.closest<HTMLElement>('.docx-paragraph-fragment')!;
    const scale = fragment.getBoundingClientRect().width / parseFloat(fragment.style.width);
    const border = fragment.querySelector('.docx-paragraph-border-bottom')!;
    const run = el.querySelector<HTMLElement>('[data-start]')!;
    return {
      border: border.getBoundingClientRect().height,
      rule: fragment.querySelector('.docx-break-mark-rule')!.getBoundingClientRect().height,
      outline: parseFloat(getComputedStyle(el).outlineWidth) * scale,
      font: parseFloat(run.style.fontSize) * scale,
    };
  });
  expect(metrics.border).toBeCloseTo(1);
  expect(metrics.rule).toBeCloseTo(1);
  expect(metrics.outline).toBeCloseTo(2);
  expect(metrics.font).toBeCloseTo((10 * 2) / 3);
});
