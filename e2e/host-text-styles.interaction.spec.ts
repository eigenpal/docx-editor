import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';

// Host rules that select painted elements directly must not move document text (#2224).
// Layout measured every run already, so painted text must keep its place under any host CSS.

const ROOT = `/@fs/${resolve(import.meta.dirname, '..')}`;

async function open(page: Page, fixture: string) {
  // A cold dev server can reload the page once while it optimizes dependencies.
  for (let attempt = 0; ; attempt++) {
    try {
      await mount(page, fixture);
      return;
    } catch (error) {
      if (attempt >= 2) throw error;
    }
  }
}

async function mount(page: Page, fixture: string) {
  await page.goto('http://localhost:5273/@vite/client');
  await page.evaluate(
    async ([root, name]) => {
      const { createDocxEditor } = await import(`${root}/packages/core/src/editor/docx-editor.ts`);
      await import(`${root}/packages/core/src/styles/editor.css`);
      const bytes = new Uint8Array(
        await (await fetch(`${root}/e2e/fixtures/${name}.docx`)).arrayBuffer()
      );
      const scroll = document.createElement('div');
      scroll.style.cssText = 'height:900px;width:1000px;overflow:auto;position:relative;';
      const container = document.createElement('div');
      scroll.append(container);
      document.body.replaceChildren(scroll);
      createDocxEditor({ container, document: bytes, zoom: 1 });
      for (let i = 0; i < 200 && !document.querySelector('.docx-line [data-start]'); i++)
        await new Promise((done) => setTimeout(done, 25));
      await document.fonts.ready;
    },
    [ROOT, fixture] as const
  );
}

/** The box of every painted element on the first page that holds text. */
function textBoxes(page: Page) {
  return page.evaluate(() => {
    const first = document.querySelector('.docx-page')!;
    // The editing surface draws furniture text from `data-docx-marker-text`, not a text node.
    const holders = [
      ...first.querySelectorAll<HTMLElement>('.docx-line *, .docx-list-marker *'),
    ].filter(
      (element) =>
        element.hasAttribute('data-docx-marker-text') ||
        [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent !== '')
    );
    // Relative to the page: a host rule may move the whole page, and the caret moves with it.
    const page = first.getBoundingClientRect();
    return holders.map((element) => {
      const box = element.getBoundingClientRect();
      const text = element.getAttribute('data-docx-marker-text') ?? element.textContent;
      const name = `${element.tagName.toLowerCase()}.${element.className} "${text}"`;
      return [name, box.left - page.left, box.top - page.top, box.width, box.height] as const;
    });
  });
}

const FIXTURES = [
  'comprehensive-word-element-test',
  'list-pagination-break',
  'example-with-image',
  'hyperlink-demo',
  'float-wrap-comprehensive-test',
];

for (const fixture of FIXTURES) {
  test(`host rules that select painted text do not move it: ${fixture}`, async ({ page }) => {
    await open(page, fixture);
    // Web fonts and late page builds can still move text on a cold load; start from a rest.
    let before = await textBoxes(page);
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(150);
      const again = await textBoxes(page);
      if (JSON.stringify(again) === JSON.stringify(before)) break;
      before = again;
    }
    expect(before.length).toBeGreaterThan(2);
    // Text properties on every element, and box properties on the inline elements inside lines.
    await page.addStyleTag({
      content:
        'span, div, a { letter-spacing: 3px; word-spacing: 9px; text-indent: 40px;' +
        ' text-align: right; text-transform: uppercase; font-stretch: condensed;' +
        ' font-family: "Courier New", monospace; font-size: 23px; white-space: normal;' +
        ' text-rendering: optimizeLegibility; font-feature-settings: "liga" 0; }' +
        ' span, a { margin: 0 3px; padding: 2px 5px; border: 2px solid red;' +
        ' vertical-align: middle; min-width: 40px; max-width: 30px; }',
    });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
    const after = await textBoxes(page);
    expect(after.length).toBe(before.length);
    const moved = after.flatMap(([name, left, top, width, height], index) => {
      const [, left0, top0, width0, height0] = before[index]!;
      const distance = Math.max(
        Math.abs(left - left0),
        Math.abs(top - top0),
        Math.abs(width - width0),
        Math.abs(height - height0)
      );
      return distance < 0.5 ? [] : [`${name}: ${distance.toFixed(1)}px`];
    });
    expect(moved).toEqual([]);
  });
}
