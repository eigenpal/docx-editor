import { expect, test, type Page } from '@playwright/test';
import { bodyCompositionFixture } from './empty-line-composition-fixture';

async function holdFonts(page: Page) {
  let releaseFonts!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseFonts = resolve;
  });
  await page.route('https://**', (route) => route.abort());
  await page.route('**/*.ttf*', async (route) => {
    await gate;
    await route.continue();
  });
  const request = page.waitForRequest('**/*.ttf*');
  return { request, releaseFonts };
}

async function waitForFont(page: Page) {
  await page.waitForFunction(() =>
    Array.from(document.fonts).some((font) => font.family.startsWith('docx-embedded-'))
  );
}

for (const [adapter, defaultPort] of [
  ['React', 5273],
  ['Vue', 5274],
] as const) {
  function url() {
    const port = test.info().config.metadata[adapter === 'React' ? 'reactPort' : 'vuePort'];
    return `http://localhost:${port ?? defaultPort}/`;
  }

  test(`${adapter} replaces the spinner when the editor module fails to load`, async ({ page }) => {
    await page.route('**/src/ComposedEditorDemo.*', (route) => route.abort());
    await page.goto(url(), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.loading[role="alert"]')).toContainText('Reload the page');
    await expect(page.locator('.loading[role="status"]')).toHaveCount(0);
  });

  test(`${adapter} starts the document request while the editor module loads`, async ({ page }) => {
    let releaseEditor!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseEditor = resolve;
    });
    await page.route('**/src/ComposedEditorDemo.*', async (route) => {
      await gate;
      await route.continue();
    });
    await page.route('**/sample.docx', (route) => route.fulfill({ status: 404 }));
    const request = page.waitForRequest('**/sample.docx');
    try {
      await page.goto(url(), { waitUntil: 'domcontentloaded' });
      await request;
      await expect(page.locator('.loading[role="status"]')).toBeVisible();
    } finally {
      releaseEditor();
    }
    await expect(page.locator('.demo-loading[role="alert"]')).toContainText('404');
    await expect(page.locator('.loading[role="status"]')).toHaveCount(0);
  });

  test(`${adapter} keeps the page in place when a late font warning appears and closes`, async ({
    page,
  }) => {
    // w:rFonts (CT_Fonts, ECMA-376 Part 1 §17.3.2.26): the first family loads
    // locally. The second stays missing regardless of the machine's fonts.
    const body = bodyCompositionFixture(
      '<w:p><w:r><w:rPr><w:rFonts w:ascii="Calibri"/></w:rPr><w:t>Opening</w:t></w:r></w:p>' +
        '<w:p><w:r><w:rPr><w:rFonts w:ascii="Missing Demo Typeface"/></w:rPr><w:t>Missing</w:t></w:r></w:p>'
    );
    await page.route('**/sample.docx', (route) => route.fulfill({ body }));
    const { request, releaseFonts } = await holdFonts(page);
    const sheet = page.locator('.docx-page').first();
    const top = () => sheet.evaluate((element) => element.getBoundingClientRect().top);
    const notice = page.locator('.docx-font-notice');
    let initial: number;
    try {
      await page.goto(url(), { waitUntil: 'domcontentloaded' });
      await request;
      await expect(sheet).toContainText('Opening');
      await expect(notice).toBeHidden();
      initial = await top();
    } finally {
      releaseFonts();
    }
    await expect(notice).toContainText('Missing Demo Typeface');
    expect(await top()).toBe(initial);
    await notice.locator('.docx-font-notice__dismiss').click();
    await expect(notice).toBeHidden();
    expect(await top()).toBe(initial);
  });

  test(`${adapter} keeps the caret and font choices while fonts load`, async ({ page }) => {
    const { request, releaseFonts } = await holdFonts(page);
    const text = page.locator('.docx-page [data-paragraph-id][data-start]').first();
    const pages = page.locator('.docx-pages');
    try {
      await page.goto(url(), { waitUntil: 'domcontentloaded' });
      await request;
      await expect(text).toBeVisible();
      await page.locator('.docx-toolbar__font-family-trigger').first().click();
      const options = page.locator('.docx-toolbar__font-options [role="option"]');
      await expect(options.filter({ hasText: 'Century Gothic' })).toHaveCount(1);
      await page.keyboard.press('Escape');
      await text.click();
      await page.keyboard.type('zxw');
      await expect(pages).toContainText('zxw');
    } finally {
      releaseFonts();
    }
    await waitForFont(page);
    await expect(pages).toBeFocused();
    await page.keyboard.type('vu');
    await expect(pages).toContainText('zxwvu');
  });

  test(`${adapter} keeps table controls in More during the first selection and font load`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 900 });
    const { request, releaseFonts } = await holdFonts(page);
    const target = page.locator('[data-slot="table.borderTarget"]');
    const trigger = target.locator('.docx-table-chrome__trigger');
    const choice = target.getByRole('menuitemradio').first();
    try {
      await page.goto(`${url()}?fixture=hyperlink-demo.docx`, { waitUntil: 'domcontentloaded' });
      await request;
      const cell = page.locator('.docx-table-cell').first();
      // A one-frame button used to disappear under the pointer as the toolbar
      // measured it. Check the first frames, before opening the overflow panel.
      const frames = await cell.evaluateHandle((element) => {
        const visible: boolean[] = [];
        function check() {
          const button = document.querySelector(
            '.docx-toolbar__contextual [data-slot="table.borderTarget"]'
          );
          visible.push(Boolean(button?.getClientRects().length));
          if (visible.length < 3) requestAnimationFrame(check);
        }
        element.addEventListener('pointerdown', () => requestAnimationFrame(check), {
          capture: true,
          once: true,
        });
        return visible;
      });
      await cell.click();
      await expect.poll(() => frames.jsonValue()).toEqual([false, false, false]);
      await page.locator('[data-slot="toolbar.more"]').click();
      await trigger.click();
      await expect(choice).toBeFocused();
    } finally {
      releaseFonts();
    }
    await waitForFont(page);
    await expect(choice).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
  });

  test(`${adapter} keeps its canvas color while a document loads over Slow 3G`, async ({
    page,
  }) => {
    let releaseDocument!: () => void;
    const documentGate = new Promise<void>((resolve) => {
      releaseDocument = resolve;
    });
    let documents = 0;
    await page.route('**/*.docx*', async (route) => {
      documents++;
      await documentGate;
      await route.continue();
    });
    await page.goto(url(), { waitUntil: 'domcontentloaded' });
    const viewport = page.locator('.demo-viewport');
    const loading = page.locator('.docx-editor__loading--overlay');
    await expect(viewport).toBeVisible();
    await expect(loading).toBeVisible();
    await expect(loading).toHaveCSS('opacity', '1');
    const color = await viewport.evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(color).not.toBe('rgba(0, 0, 0, 0)');
    await expect(page.locator('body')).toHaveCSS('background-color', color);
    await expect(loading).toHaveCSS('background-color', color);
    await expect(page.locator('.demo-dock [data-slot="insert.chart"]')).toHaveCount(0);

    // Delay document delivery after the application shell loads, then throttle its transfer.
    const network = await page.context().newCDPSession(page);
    await network.send('Network.enable');
    await network.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 2000,
      downloadThroughput: (500 * 1024) / 8,
      uploadThroughput: (500 * 1024) / 8,
      connectionType: 'cellular3g',
    });
    releaseDocument();
    await expect(viewport.locator('.docx-page').first()).toBeVisible({ timeout: 45000 });
    await expect(loading).not.toBeVisible({ timeout: 45000 });
    expect(documents).toBe(1);
    await expect(viewport).toHaveCSS('background-color', color);
    await expect(page.locator('.demo-dock [data-slot="insert.chart"]')).toHaveCount(0);
  });
}
