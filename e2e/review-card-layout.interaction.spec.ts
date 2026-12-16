import { resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  lateCommentDocx,
  reviewDocument,
} from '../packages/pro/src/__tests__/review-late-card-fixture';
import { closeDemoPanel, openReviewColumn } from './demo-settings';
import { recordResizeErrors } from './review-resize-errors';

test.use({ viewport: { width: 1920, height: 1080 } });

async function open(page: Page, port: number, bytes: Uint8Array, language = 'en') {
  await page.route('**/rail-2887.docx', (route) =>
    route.fulfill({
      body: Buffer.from(bytes),
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    })
  );
  await page.addInitScript(() =>
    localStorage.setItem('docx-editor-demo.review-pane', JSON.stringify({ opening: 'auto' }))
  );
  await page.goto(`http://localhost:${port}/?fixture=rail-2887.docx&lang=${language}`);
  await expect(page.getByTestId('review-rail')).toBeAttached({ timeout: 30000 });
  await closeDemoPanel(page);
}

function line(page: Page, text: string) {
  return page.locator('.docx-paragraph-fragment .docx-line').filter({ hasText: text }).first();
}

async function aligned(card: Locator, text: Locator) {
  await expect
    .poll(async () => {
      const [slot, target] = await Promise.all([card.boundingBox(), text.boundingBox()]);
      return slot && target ? Math.abs(slot.y - target.y) : Infinity;
    })
    .toBeLessThan(1);
}

async function checkStack(page: Page) {
  // Resolve every box in one browser frame. Go to the end again if measuring
  // a newly visible card extended the scroll area during progressive opening.
  await expect
    .poll(() =>
      page.getByTestId('review-rail').evaluate((rail) => {
        const scroller = rail.offsetParent!;
        scroller.scrollTop = scroller.scrollHeight;
        const frame = scroller.getBoundingClientRect();
        const target = Array.from(scroller.querySelectorAll('.docx-paragraph-fragment .docx-line'))
          .find((el) => el.textContent?.includes('399'))
          ?.getBoundingClientRect();
        const slots = Array.from(rail.querySelectorAll('.docx-review__slot'));
        if (!target || !slots[0]?.textContent?.includes('Late note') || slots.length !== 8)
          return 'missing card';
        const cards = slots.map((el) => el.getBoundingClientRect());
        if (Math.abs(target.top - cards[0]!.top) > 1) return 'first card missed its line';
        if (cards.some((card) => card.right > frame.right + 1 || card.left < target.right))
          return 'horizontal clipping';
        if (cards.some((card, i) => i > 0 && card.top - cards[i - 1]!.bottom < 7)) return 'overlap';
        const zoom = scroller.ownerDocument.querySelector('.demo-zoombar')!.getBoundingClientRect();
        if (cards.at(-1)!.bottom > zoom.top + 1) return 'last card unreachable';
        return 'aligned';
      })
    )
    .toBe('aligned');
}

// Consecutive ranges (commentRangeStart and commentRangeEnd, CT_MarkupRange,
// ECMA-376 Part 1, 17.13.4.4 and 17.13.4.3) with a commentReference
// (CT_Markup, 17.13.4.5) for each comment (CT_Comment, 17.13.4.2).
function firstPageComments(count: number, long = false) {
  const words = Array.from({ length: count }, (_, i) => `Example ${i + 1}.`);
  const body =
    '<w:p><w:r><w:t>Start</w:t></w:r></w:p>' +
    words
      .map(
        (text, i) =>
          `<w:p><w:commentRangeStart w:id="${i + 1}"/><w:r><w:t>${text}</w:t></w:r>` +
          `<w:commentRangeEnd w:id="${i + 1}"/><w:r><w:commentReference w:id="${i + 1}"/></w:r></w:p>`
      )
      .join('') +
    '<w:p><w:r><w:t>After comments</w:t></w:r></w:p>';
  return reviewDocument(
    body,
    words.map(
      (text, i) =>
        text + ' ' + (long && i === 0 ? 'many long words '.repeat(350) : 'Content. '.repeat(4))
    )
  );
}

async function mountCustomCards(page: Page, port: number, adapter: string, document: Uint8Array) {
  await page.goto(`http://localhost:${port}/?fixture=review-clean-demo.docx`);
  await page.locator('.docx-pages[contenteditable]').first().waitFor();
  await page.evaluate(
    async ({ base, adapter, bytes }) => {
      const { mountCommentEditor } = await import(`${base}/e2e/comment-edit-${adapter}-harness.ts`);
      await mountCommentEditor(new Uint8Array(bytes), true);
    },
    {
      base: `/@fs/${resolve(import.meta.dirname, '..')}`,
      adapter,
      bytes: Array.from(document),
    }
  );
  return page.locator('.docx-review__slot:has([data-card])');
}

for (const adapter of ['react', 'vue']) {
  test(`${adapter} shows the page down to the window edge`, async ({ page }, info) => {
    await open(page, info.project.metadata[adapter + 'Port'], firstPageComments(2));
    const viewport = page.getByTestId('docx-editor-scroll');
    await openReviewColumn(page);
    for (const mode of ['open', 'closed', 'compact']) {
      if (mode !== 'open')
        await page.locator('.docx-toolbar [data-slot="review.comments"]').first().click();
      const width = mode === 'compact' ? 980 : 1720;
      await page.setViewportSize({ width, height: 768 });
      await expect(viewport).toHaveAttribute(
        'data-review-pane',
        mode === 'closed' ? 'closed' : 'open'
      );
      if (mode === 'compact')
        await expect(page.getByTestId('review-rail')).toHaveAttribute('data-compact', '');
      await expect
        .poll(() =>
          viewport.evaluate((el) => {
            const sheet = el.querySelector('.docx-page')!.getBoundingClientRect();
            const x = sheet.left + sheet.width / 2;
            return !!document.elementFromPoint(x, window.innerHeight - 1)?.closest('.docx-page');
          })
        )
        .toBe(true);
    }
  });

  test(`${adapter} positions the last custom card without a click or scroll`, async ({
    page,
  }, info) => {
    // Keep every page in view so no scroll, selection or resize can refresh a stale card.
    await page.setViewportSize({ width: 1600, height: 4800 });
    const port = info.project.metadata[adapter + 'Port'];
    const slot = await mountCustomCards(page, port, adapter, lateCommentDocx({ count: 80 }));
    await aligned(slot, line(page, 'Paragraph 79'));
    expect(
      await slot.evaluate((element) => parseFloat((element as HTMLElement).style.top))
    ).toBeGreaterThan(3000);
  });

  test(`${adapter} leaves room for custom cards after collapse and resize`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 1600, height: 2600 });
    const slots = await mountCustomCards(
      page,
      info.project.metadata[adapter + 'Port'],
      adapter,
      firstPageComments(12)
    );
    await expect(slots).toHaveCount(12);
    const checkGaps = async (height: number) => {
      await page.addStyleTag({ content: `[data-card] {height: ${height}px}` });
      await expect
        .poll(() =>
          slots.evaluateAll((elements, height) => {
            const boxes = elements.map((el) => el.getBoundingClientRect());
            return (
              boxes.length === 12 &&
              boxes.every(
                (box, i) =>
                  box.height === height && (i === 0 || box.top - boxes[i - 1]!.bottom >= 7)
              )
            );
          }, height)
        )
        .toBe(true);
    };
    await checkGaps(140);
    const last = line(page, 'Example 12.');
    await last.click({ position: { x: 12, y: 9 } });
    await aligned(slots.last(), last);
    // The pinned card can move earlier cards above the viewport. Once the
    // reader scrolls to the top, resizing must leave the first card in view.
    await page.getByTestId('review-rail').evaluate((rail) => {
      rail.offsetParent!.scrollTop = 0;
    });
    await expect(slots).toHaveCount(12);
    await expect(slots.first()).toBeInViewport({ ratio: 1 });
    await checkGaps(185);
    await expect(slots.first()).toBeInViewport({ ratio: 1 });
    await expect(slots.first()).toHaveAttribute('data-collapsed', '');
    await aligned(slots.last(), last);
  });

  for (const language of ['en', 'ar']) {
    test(`${adapter} keeps the ${language} markers clickable on a narrow screen`, async ({
      page,
    }, info) => {
      await open(page, info.project.metadata[adapter + 'Port'], firstPageComments(12), language);
      const rail = page.getByTestId('review-rail');
      await page.getByTestId('review-card').filter({ hasText: 'Example 10.' }).click();
      await page.setViewportSize({ width: 320, height: 640 });
      await expect(rail).toHaveAttribute('data-compact', '');
      // The demo's floating controls must leave the zoom buttons reachable
      // when the review markers switch sides with the interface language.
      for (const name of language === 'ar' ? ['تكبير', 'تصغير'] : ['Zoom in', 'Zoom out']) {
        await page.getByRole('button', { name, exact: true }).first().click();
      }
      const side = language === 'ar' ? 'left' : 'right';
      await expect
        .poll(() =>
          rail.evaluate((el) => el.offsetParent!.getAttribute('data-review-side') ?? 'right')
        )
        .toBe(side);
      await rail.evaluate((el, side) => {
        const scroller = el.offsetParent!;
        scroller.scrollLeft = side === 'right' ? scroller.scrollWidth : 0;
      }, side);
      const marker = page.getByTestId('review-marker').and(page.getByTitle(/Example 11\./));
      const active = page.getByTestId('review-compact-card');
      await expect(active).toContainText('Example 10.');
      await expect
        .poll(async () => {
          const [box, strip] = await Promise.all([active.boundingBox(), marker.boundingBox()]);
          if (!box || !strip || box.x < 0 || box.x + box.width > 320 || box.width < 160)
            return false;
          return side === 'left' ? strip.x + strip.width <= box.x : box.x + box.width <= strip.x;
        })
        .toBe(true);
      // The clear margin beside a floating card can cover text on a narrow page.
      // A click in that margin must reach the page in both reading directions.
      await expect
        .poll(() =>
          active.evaluate((slot, side) => {
            const frame = slot.getBoundingClientRect();
            const box = slot.querySelector('[data-testid="review-card"]')!.getBoundingClientRect();
            const x = side === 'left' ? (frame.left + box.left) / 2 : (frame.right + box.right) / 2;
            const hit = slot.ownerDocument.elementFromPoint(x, box.top + 10);
            return hit !== null && !slot.contains(hit);
          }, side)
        )
        .toBe(true);
      await marker.click();
      await expect(active).toContainText('Example 11.');
      await page.getByTestId('review-reply-input').fill('Narrow reply');
      await page.getByTestId('review-reply-submit').click();
      await expect(active).toContainText('Narrow reply');
    });
  }

  for (const split of [false, true])
    test(`${adapter} stacks late cards beside a ${split ? 'split' : 'short'} paragraph`, async ({
      page,
    }, info) => {
      await open(
        page,
        info.project.metadata[adapter + 'Port'],
        lateCommentDocx({ split, extra: 7 })
      );
      await expect(page.getByTestId('review-rail')).toHaveAttribute('data-open', '');
      await expect.poll(() => page.locator('.docx-page').count()).toBeGreaterThan(10);
      await checkStack(page);
      for (const name of ['Zoom in', 'Zoom out']) {
        await page.getByRole('button', { name, exact: true }).first().click();
        await checkStack(page);
      }
      const card = page.getByTestId('review-card').filter({ hasText: 'Note 3.' });
      await card.click();
      await expect(card).toHaveAttribute('data-active', '');
      await aligned(card, line(page, 'Target 3'));
    });

  test(`${adapter} keeps earlier cards reachable and a compact draft clear of the active card`, async ({
    page,
  }, info) => {
    await open(page, info.project.metadata[adapter + 'Port'], firstPageComments(12));
    const failures = await recordResizeErrors(page);
    const rail = page.getByTestId('review-rail');
    const card = page.getByTestId('review-card').filter({ hasText: 'Example 10.' });
    const text = line(page, 'Example 10.');
    await card.click();
    await expect(card).toHaveAttribute('data-active', '');
    await aligned(card, text);
    await rail.evaluate((el) => {
      el.offsetParent!.scrollTop = 0;
    });
    await expect(page.getByTestId('review-card').filter({ hasText: 'Example 1.' })).toBeInViewport({
      ratio: 1,
    });

    await page.setViewportSize({ width: 980, height: 850 });
    await expect(rail).toHaveAttribute('data-compact', '');
    await expect(page.getByTestId('review-marker')).toHaveCount(12);
    await aligned(card, text);
    await text.dblclick({ position: { x: 10, y: 9 } });
    await page.getByTestId('review-add-comment').click();
    const draft = page.getByTestId('review-draft');
    await page.getByTestId('review-draft-input').fill('Can you confirm?');
    await aligned(draft, text);
    await expect
      .poll(async () => {
        const [slot, box] = await Promise.all([card.boundingBox(), draft.boundingBox()]);
        return slot && box ? slot.y - box.y - box.height : -Infinity;
      })
      .toBeGreaterThanOrEqual(7);

    await page.setViewportSize({ width: 1920, height: 1080 });
    await expect(rail).toHaveAttribute('data-open', '');
    await expect(page.getByTestId('review-draft-input')).toHaveValue('Can you confirm?');
    await aligned(card, text);
    await page.getByTestId('review-draft-cancel').click();
    await line(page, 'Start').click();
    await expect
      .poll(() => rail.evaluate((el) => el.offsetParent!.hasAttribute('data-review-overflow')))
      .toBe(false);
    expect(await failures.jsonValue()).toEqual([]);
  });

  test(`${adapter} keeps English text clickable beside an Arabic floating card`, async ({
    page,
  }, info) => {
    await open(page, info.project.metadata[adapter + 'Port'], firstPageComments(12), 'ar');
    const errors = await recordResizeErrors(page);
    const text = line(page, 'Example 10.');
    const card = page.getByTestId('review-card').filter({ hasText: 'Example 10.' });
    await card.click();
    await aligned(card, text);
    await page.getByTestId('review-rail').evaluate((rail) => {
      rail.offsetParent!.scrollTop = 0;
    });
    await page.setViewportSize({ width: 980, height: 850 });
    await expect(page.getByTestId('review-compact-card')).toContainText('Example 10.');
    await aligned(card, text);
    // Click the text itself. A keyboard shortcut would miss a card covering the words.
    await text.dblclick({ position: { x: 10, y: 9 } });
    await page.getByTestId('review-add-comment').click();
    await expect(page.getByTestId('review-draft-input')).toBeFocused();
    await aligned(page.getByTestId('review-draft'), text);
    expect(await errors.jsonValue()).toEqual([]);
  });

  test(`${adapter} keeps the caret clear of a floating card within one comment`, async ({
    page,
  }, info) => {
    // Both ends of the first line belong to the same comment range.
    const bytes = reviewDocument(
      '<w:p><w:r><w:t>Start</w:t></w:r></w:p><w:p><w:commentRangeStart w:id="1"/>' +
        `<w:r><w:t>First ${'word '.repeat(24)}last.</w:t></w:r><w:commentRangeEnd w:id="1"/>` +
        '<w:r><w:commentReference w:id="1"/></w:r></w:p>',
      ['Wide comment.']
    );
    await open(page, info.project.metadata[adapter + 'Port'], bytes);
    const card = page.getByTestId('review-card');
    await card.click();
    await page.setViewportSize({ width: 980, height: 850 });
    await expect(page.getByTestId('review-compact-card')).toContainText('Wide comment.');
    await line(page, 'First').click({ position: { x: 12, y: 9 } });
    const caret = page.locator('[data-docx-caret]').first();
    for (const key of ['End', 'Home']) {
      await page.keyboard.press(key);
      await expect
        .poll(async () => {
          const [box, cursor] = await Promise.all([card.boundingBox(), caret.boundingBox()]);
          if (!box || !cursor || Math.abs(box.y - cursor.y) > 1) return false;
          return key === 'End' ? box.x + box.width < cursor.x : cursor.x + cursor.width < box.x;
        })
        .toBe(true);
    }
  });

  test(`${adapter} opens the draft beside its text after a crowded stack`, async ({
    page,
  }, info) => {
    await open(page, info.project.metadata[adapter + 'Port'], firstPageComments(22));
    const failures = await recordResizeErrors(page);
    const text = line(page, 'After comments');
    await text.dblclick({ position: { x: 12, y: 9 } });
    await page.getByTestId('review-add-comment').click();
    const draft = page.getByTestId('review-draft');
    const input = page.getByTestId('review-draft-input');
    await expect(input).toBeFocused();
    // A click or fill on the input scrolls it into view and masks a misplaced draft.
    await aligned(draft, text);
    await expect(draft).toBeInViewport({ ratio: 1 });
    await page.keyboard.type('Keep this line visible');
    await expect(text).toBeInViewport();
    for (const [width, height] of [
      [980, 850],
      [1920, 1080],
      [1440, 768],
      [1280, 768],
      [980, 850],
      [1920, 1080],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(page.getByTestId('review-rail')).toHaveAttribute(
        width === 980 ? 'data-compact' : 'data-open',
        ''
      );
      await expect(input).toBeFocused();
      await expect(draft).toBeInViewport({ ratio: 1 });
      await aligned(draft, text);
      await expect(input).toHaveValue('Keep this line visible');
      // The zoom bar can cover part of the submit button even if a click at
      // its center succeeds. Check the entire draft in both rail modes.
      await expect
        .poll(() =>
          draft.evaluate((el) => {
            const box = el.getBoundingClientRect();
            const zoom = el.ownerDocument.querySelector('.demo-zoombar')!.getBoundingClientRect();
            return box.bottom <= zoom.top || box.right <= zoom.left || box.left >= zoom.right;
          })
        )
        .toBe(true);
    }
    await page.getByTestId('review-draft-submit').click();
    const card = page.getByTestId('review-card').filter({ hasText: 'Keep this line visible' });
    await aligned(card, text);
    await expect(card).toBeInViewport();
    expect(await failures.jsonValue()).toEqual([]);
  });

  test(`${adapter} keeps the reply field and send button visible as a thread grows`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page, info.project.metadata[adapter + 'Port'], firstPageComments(12), 'ar');
    const errors = await recordResizeErrors(page);
    await page
      .getByTestId('review-marker')
      .and(page.getByTitle(/Example 10\./))
      .click();
    const card = page.getByTestId('review-compact-card');
    const input = page.getByTestId('review-reply-input');
    const button = page.getByTestId('review-reply-submit');
    await input.focus();
    // Keep typing without clicking or refocusing. Either can scroll a clipped field into view.
    for (let i = 1; i <= 6; i++) {
      const reply = `Reply number ${i}`;
      await page.keyboard.type(reply);
      await page.keyboard.press('Enter');
      await expect(card).toContainText(reply);
      await expect(input).toBeFocused();
      await expect(input).toBeInViewport({ ratio: 1 });
      await expect(button).toBeInViewport({ ratio: 1 });
    }
    expect(await errors.jsonValue()).toEqual([]);
  });

  test(`${adapter} keeps comment controls clear of the zoom bar`, async ({ page }, info) => {
    await open(page, info.project.metadata[adapter + 'Port'], firstPageComments(22));
    const rail = page.getByTestId('review-rail');
    await page.setViewportSize({ width: 980, height: 850 });
    await expect(rail).toHaveAttribute('data-compact', '');
    const text = line(page, 'After comments');
    await text.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const zoom = page.locator('.demo-zoombar');
    const corner = await zoom.boundingBox();
    await text.dblclick({ position: { x: 8, y: 7 } });
    const add = page.getByTestId('review-add-comment');
    await expect(add).toBeVisible();
    expect(await zoom.boundingBox()).toEqual(corner);
    await add.evaluate((el) => {
      const scroller = el.closest('.docx-editor__scroll-container')!;
      scroller.scrollTop +=
        el.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom + 10;
    });
    const canClick = (control: Locator) =>
      control.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return el.contains(
          el.ownerDocument.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        );
      });
    await expect.poll(() => canClick(add)).toBe(true);
    await expect
      .poll(() => canClick(zoom.getByRole('button', { name: 'Zoom in', exact: true })))
      .toBe(true);
    await add.click();
    await expect.poll(() => zoom.boundingBox()).toEqual(corner);
    const draft = page.getByTestId('review-draft');
    await expect(page.getByTestId('review-draft-input')).toBeFocused();
    await page.keyboard.type('Mobile note');
    await page.setViewportSize({ width: 320, height: 540 });
    await expect(draft).toBeInViewport({ ratio: 1 });
    const submit = page.getByTestId('review-draft-submit');
    await expect.poll(() => canClick(submit)).toBe(true);
    await submit.click();
    await expect(page.getByTestId('review-compact-card')).toContainText('Mobile note');
  });

  test(`${adapter} keeps a scrolled line still when earlier cards move above it`, async ({
    page,
  }, info) => {
    await open(page, info.project.metadata[adapter + 'Port'], firstPageComments(22));
    const failures = await recordResizeErrors(page);
    const text = line(page, 'After comments');
    const rail = page.getByTestId('review-rail');
    await rail.evaluate((el) => {
      el.offsetParent!.scrollTop = 700;
    });
    await text.dblclick({ position: { x: 8, y: 7 } });
    const top = () => text.evaluate((el) => el.getBoundingClientRect().top);
    const before = await top();
    expect(before).toBeLessThan(500);
    await page.getByTestId('review-add-comment').click();
    await aligned(page.getByTestId('review-draft'), text);
    await page.keyboard.type('Keep this line here');
    await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThan(1);
    await page.getByTestId('review-draft-cancel').click();
    await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThan(1);
    expect(await failures.jsonValue()).toEqual([]);
  });

  test(`${adapter} keeps a short page still when a crowded draft opens and closes`, async ({
    page,
  }, info) => {
    await open(page, info.project.metadata[adapter + 'Port'], firstPageComments(22));
    const zoomOut = page.getByRole('button', { name: 'Zoom out', exact: true }).first();
    await zoomOut.click();
    await zoomOut.click();
    const text = line(page, 'After comments');
    await text.dblclick({ position: { x: 6, y: 4 } });
    const add = page.getByTestId('review-add-comment');
    await expect(add).toBeInViewport();
    const top = () => text.evaluate((el) => el.getBoundingClientRect().top);
    const before = await top();
    await add.click();
    await aligned(page.getByTestId('review-draft'), text);
    await expect(page.getByTestId('review-draft-input')).toBeFocused();
    await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThan(1);
    await page.keyboard.type('Test this selection');
    await page.getByTestId('review-draft-cancel').click();
    await expect(page.getByTestId('review-draft')).toHaveCount(0);
    await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThan(1);
  });

  test(`${adapter} edits the clicked line after crowded cards move the page`, async ({
    page,
  }, info) => {
    await open(page, info.project.metadata[adapter + 'Port'], firstPageComments(16));
    await page.getByRole('button', { name: 'Zoom in', exact: true }).first().click();
    const cards = page.getByTestId('review-card');
    const active = cards.filter({ hasText: 'Example 10.' });
    await active.click();
    await expect(active).toHaveAttribute('data-active', '');
    await aligned(active, line(page, 'Example 10.'));
    const overflow = page.locator('.docx-editor__scroll-container[data-review-overflow]');
    await expect(overflow).toBeVisible();
    const other = line(page, 'Example 12.');
    await other.click({ position: { x: 12, y: 9 } });
    await page.keyboard.press('End');
    await page.keyboard.type(' Zed');
    await expect(other).toContainText('Example 12. Zed');
    await aligned(cards.filter({ hasText: 'Example 12.' }), other);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(other).not.toContainText('Zed');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(other).toContainText('Example 12. Zed');
    await overflow.evaluate((el) => {
      el.scrollTop = 0;
    });
    const first = cards.filter({ hasText: 'Example 1.' });
    await expect(first).toBeInViewport({ ratio: 1 });
    await first.click();
    await expect(first).toHaveAttribute('data-active', '');
    await aligned(first, line(page, 'Example 1.'));
    await expect(overflow).toHaveCount(0);
    await expect(first).toBeInViewport();
  });

  test(`${adapter} keeps the middle of a tall comment visible when its top scrolls away`, async ({
    page,
  }, info) => {
    await open(page, info.project.metadata[adapter + 'Port'], firstPageComments(2, true));
    const first = page.getByTestId('review-card').filter({ hasText: 'Example 1.' });
    await first.click();
    await expect.poll(async () => (await first.boundingBox())?.height ?? 0).toBeGreaterThan(2300);
    // Wait for the scroll listener's animation frame and the next paint.
    await page.getByTestId('review-rail').evaluate(async (el) => {
      const scroller = el.offsetParent!;
      scroller.scrollTop = 1320;
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );
    });
    await expect(first).toBeInViewport();
    await expect.poll(async () => (await first.boundingBox())?.y ?? Infinity).toBeLessThan(-800);
    await page.getByTestId('review-rail').evaluate((el) => {
      el.offsetParent!.scrollTop = el.offsetParent!.scrollHeight;
    });
    await expect(
      page.getByTestId('review-card').filter({ hasText: 'Example 2.' })
    ).toBeInViewport();
  });

  test(`${adapter} moves a draft after a margin change and refuses another range`, async ({
    page,
  }, info) => {
    // A section margin change (pgMar, CT_PageMar, ECMA-376 Part 1, 17.6.11)
    // moves the selected line, with no change to the text of the range.
    const body = ['Start', 'Original target', 'Another target']
      .map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`)
      .join('');
    await open(page, info.project.metadata[adapter + 'Port'], reviewDocument(body));
    const text = line(page, 'Original target');
    await text.dblclick({ position: { x: 12, y: 9 } });
    await page.getByTestId('review-add-comment').click();
    const draft = page.getByTestId('review-draft');
    await page.getByTestId('review-draft-input').fill('Keep this draft');
    const before = await draft.evaluate((el) => el.getBoundingClientRect().top);
    await page.getByRole('menuitem', { name: 'File', exact: true }).click();
    await page.getByRole('menuitem', { name: /Page setup/i }).click();
    const dialog = page.getByRole('dialog', { name: 'Page Setup' });
    const top = dialog.locator('[data-docx-field="marginTop"] input');
    await top.fill('2');
    await top.press('Tab');
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect
      .poll(async () => ((await text.boundingBox())?.y ?? 0) - before)
      .toBeGreaterThan(40);
    await aligned(draft, text);
    await line(page, 'Another target').dblclick({ position: { x: 12, y: 9 } });
    await page.getByTestId('review-draft-submit').click();
    await expect(draft).toContainText('The original selection changed');
    await aligned(draft, text);
    await expect(page.getByTestId('review-draft-input')).toHaveValue('Keep this draft');
    await expect(page.getByTestId('review-card')).toHaveCount(0);
    await page.getByTestId('review-draft-cancel').click();
    await text.dblclick({ position: { x: 12, y: 9 } });
    await page.getByTestId('review-add-comment').click();
    await page.getByTestId('review-draft-input').fill('Post this comment');
    await page.getByTestId('review-draft-submit').click();
    await expect(page.getByTestId('review-card')).toContainText('Post this comment');
    await aligned(page.getByTestId('review-card'), text);
  });

  test(`${adapter} keeps a reply with its own card across layout changes`, async ({
    page,
  }, info) => {
    await open(page, info.project.metadata[adapter + 'Port'], lateCommentDocx({ extra: 7 }));
    const failures = await recordResizeErrors(page);
    await checkStack(page);
    const rail = page.getByTestId('review-rail');
    const card = page.getByTestId('review-card').filter({ hasText: 'Note 3.' });
    await card.click();
    const input = page.getByTestId('review-reply-input');
    await input.fill('Reply to note three');
    // Firefox can finish scrolling the newly focused input on the next frame.
    // Start the reader's scroll only after the field has come into view.
    await expect(input).toBeFocused();
    await expect(input).toBeInViewport({ ratio: 1 });
    await rail.evaluate((el) => {
      el.offsetParent!.scrollTop = 0;
    });
    await expect(card).not.toBeInViewport();
    await expect(page.getByTestId('review-card').filter({ hasText: 'Note 4.' })).toHaveCount(0);
    await rail.evaluate((el) => {
      el.offsetParent!.scrollTop = el.offsetParent!.scrollHeight;
    });
    await expect(input).toHaveValue('Reply to note three');
    await expect(input).toBeFocused();
    await input.evaluate((field: HTMLInputElement) => field.setSelectionRange(2, 7, 'backward'));
    const selection = () =>
      input.evaluate((field: HTMLInputElement) => [
        field.selectionStart,
        field.selectionEnd,
        field.selectionDirection,
      ]);
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const name of ['Zoom in', 'Zoom in', 'Zoom out', 'Zoom out']) {
      await page.getByRole('button', { name, exact: true }).first().click();
      await input.scrollIntoViewIfNeeded();
      await expect(input).toBeFocused();
      expect(await selection()).toEqual([2, 7, 'backward']);
    }
    await page.setViewportSize({ width: 980, height: 850 });
    await expect(rail).toHaveAttribute('data-compact', '');
    await expect(input).toHaveValue('Reply to note three');
    await expect(input).toBeFocused();
    expect(await selection()).toEqual([2, 7, 'backward']);
    await page
      .getByTestId('review-marker')
      .and(page.getByTitle(/Note 4\./))
      .click();
    await expect(page.getByTestId('review-compact-card')).toContainText('Note 4.');
    await expect(input).toHaveValue('');
    await input.fill('For the fourth note only');
    await page
      .getByTestId('review-marker')
      .and(page.getByTitle(/Note 3\./))
      .click();
    await expect(input).toHaveValue('Reply to note three');
    await page.setViewportSize({ width: 1920, height: 1080 });
    await expect(rail).toHaveAttribute('data-open', '');
    await expect(input).toHaveValue('Reply to note three');
    await input.press('Enter');
    await expect(card).toContainText('Reply to note three');
    await expect(input).toHaveValue('');
    await page.getByTestId('review-card').filter({ hasText: 'Note 4.' }).click();
    await expect(input).toHaveValue('For the fourth note only');
    await input.press('Escape');
    await expect(input).toHaveValue('');
    await card.click();
    await expect(input).toHaveValue('');
    expect(await failures.jsonValue()).toEqual([]);
  });
}
