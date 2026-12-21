import { chromium, expect, test, type Page } from '@playwright/test';
import { documentXml, savePackageBytes } from './collaboration-review-helpers.ts';
import { inlinePictureDocument, listCompositionFixture } from './empty-line-composition-fixture.ts';

// See the note in collaboration.fulldocument.spec.ts: the config honours this, so the
// specs it drives have to as well.
const PORT = process.env.COLLAB_E2E_PORT ?? '5276';
const ORIGIN = `http://localhost:${PORT}`;
const CONNECT = /^Connect$/;
const INVITE_PATTERN = new RegExp(
  `^http://localhost:${PORT}/\\?room=[a-f0-9]{48}#collab=[A-Za-z0-9_-]{32}$`
);

async function waitForEditor(page: Page, url = ORIGIN): Promise<void> {
  await page.goto(url, { waitUntil: 'commit' });
  await expect(page.getByRole('button', { name: CONNECT })).toBeEnabled({ timeout: 180_000 });
  await expect(page.locator('[data-paragraph-id]:visible').first()).toBeVisible({
    timeout: 180_000,
  });
}

async function createRoom(page: Page, name: string): Promise<string> {
  await page.getByRole('button', { name: CONNECT }).click();
  const dialog = page.getByRole('dialog', { name: /Collaborate on this document/i });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Display name').fill(name);
  await dialog.getByRole('button', { name: /Share this document/i }).click();
  const connectedDialog = page.getByRole('dialog', { name: 'Collaboration room' });
  await expect(connectedDialog.getByText('Connected', { exact: true })).toBeVisible();
  const invite = await connectedDialog.getByLabel('Invite link').inputValue();
  expect(invite).toMatch(INVITE_PATTERN);
  expect(new URL(invite).searchParams.get('room')).toBe(
    new URL(page.url()).searchParams.get('room')
  );
  expect(new URL(invite).hash).toBe(new URL(page.url()).hash);
  await connectedDialog.getByRole('button', { name: 'Done' }).click();
  await expect(connectedDialog).toHaveCount(0);
  return invite;
}

async function joinRoom(page: Page, invite: string, name: string): Promise<void> {
  await waitForEditor(page, invite);
  const dialog = page.getByRole('dialog', { name: /Collaborate on this document/i });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Display name').fill(name);
  await expect(dialog.getByLabel(/^Full room link/)).toHaveValue(
    new URL(invite).searchParams.get('room')!
  );
  await dialog.getByRole('button', { name: 'Join room' }).click();
  await expect(dialog).toHaveCount(0);
  const connected = page.getByRole('dialog', { name: 'Collaboration room' });
  await expect(connected).toBeVisible({ timeout: 45_000 });
  await connected.getByRole('button', { name: 'Done' }).click();
  await expect(connected).toHaveCount(0);
}

async function firstEditableParagraph(page: Page) {
  const paragraph = page.locator('[data-paragraph-id]:visible').filter({ hasText: /\S/ }).first();
  await expect(paragraph).toBeVisible();
  return {
    paragraph,
    id: (await paragraph.getAttribute('data-paragraph-id'))!,
    text: (await paragraph.textContent())!,
  };
}

async function expectParticipantCount(page: Page, count: number, timeout = 15_000): Promise<void> {
  await expect(page.getByRole('button', { name: `${count} online` })).toBeVisible({ timeout });
}

test('share-link peers edit, paint presence, disconnect, and rejoin', async ({
  context,
  page: creator,
}) => {
  await waitForEditor(creator);
  const invite = await createRoom(creator, 'Alice');
  await expectParticipantCount(creator, 1);

  const joiner = await context.newPage();
  await joinRoom(joiner, invite, 'Bob');
  await expectParticipantCount(creator, 2);
  await expectParticipantCount(joiner, 2);

  await expect(creator.getByRole('button', { name: 'New' })).toBeDisabled();
  await expect(joiner.getByRole('button', { name: 'New' })).toBeDisabled();

  const source = await firstEditableParagraph(creator);
  const remote = joiner.locator(`[data-paragraph-id="${source.id}"]:visible`).first();
  const marker = ' [A]';
  await source.paragraph.click();
  await creator.keyboard.press('End');

  const startedAt = performance.now();
  await creator.keyboard.type(marker);
  await expect(source.paragraph).toContainText(`${source.text}${marker}`);
  expect(performance.now() - startedAt).toBeLessThan(2_000);

  await expect(remote).toContainText(`${source.text}${marker}`);
  await expect(
    joiner.locator('.docx-remote-caret-label').filter({ hasText: 'Alice' })
  ).toBeVisible();

  for (let index = 0; index < marker.length; index += 1) {
    await creator.keyboard.press('Backspace');
  }
  await expect(source.paragraph).toHaveText(source.text);
  await expect(remote).toHaveText(source.text);

  await joiner.close();
  await expectParticipantCount(creator, 1, 45_000);

  const rejoined = await context.newPage();
  await joinRoom(rejoined, invite, 'Bob');
  await expectParticipantCount(creator, 2);
  await expectParticipantCount(rejoined, 2);
  await expect(rejoined.locator(`[data-paragraph-id="${source.id}"]:visible`).first()).toHaveText(
    source.text
  );
});

test('invalid and missing rooms fail without changing the document', async ({ context, page }) => {
  await waitForEditor(page);
  const before = (await firstEditableParagraph(page)).text;
  await page.getByRole('button', { name: CONNECT }).click();
  const dialog = page.getByRole('dialog', { name: /Collaborate on this document/i });
  await dialog.getByLabel('Display name').fill('Alice');
  await dialog.getByRole('button', { name: /Join an existing room/i }).click();
  await dialog.getByLabel(/^Full room link/).fill('too-short');
  await dialog.getByRole('button', { name: 'Join room' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  expect((await firstEditableParagraph(page)).text).toBe(before);

  const isolated = await context.newPage();
  const missingRoom = 'a'.repeat(48);
  await waitForEditor(isolated, `${ORIGIN}/?room=${missingRoom}`);
  // A hidden page has its timers throttled, and this refusal IS a 30-second timer.
  await isolated.bringToFront();
  const joinDialog = isolated.getByRole('dialog', { name: /Collaborate on this document/i });
  await joinDialog.getByLabel('Display name').fill('No host');
  await joinDialog.getByRole('button', { name: 'Join room' }).click();
  // The room has no host, so joining refuses only when the initialization timeout expires.
  await expect(joinDialog.getByRole('alert')).toBeVisible({ timeout: 90_000 });
});

test('composition in an empty list item reaches the other participant (#2227)', async ({
  context,
  page: creator,
}) => {
  await waitForEditor(creator);
  const chooser = creator.waitForEvent('filechooser');
  await creator.getByRole('button', { name: 'Open DOCX' }).click();
  await (
    await chooser
  ).setFiles({
    name: 'list-composition.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: listCompositionFixture(['가나', '']),
  });
  const items = creator.locator('.docx-paragraph-fragment[data-paragraph-id]:visible');
  // Line text only: the list marker is painted beside the lines.
  const lineText = (page: Page, id: string) =>
    page
      .locator(`.docx-paragraph-fragment[data-paragraph-id="${id}"]:visible .layout-line`)
      .first();
  await expect(items.first().locator('.layout-line')).toHaveText('가나');
  await expect(creator.locator('.docx-list-marker:visible')).toHaveCount(2);
  const invite = await createRoom(creator, 'Alice');
  const joiner = await context.newPage();
  await joinRoom(joiner, invite, 'Bob');
  await expectParticipantCount(creator, 2);

  const firstId = (await items.nth(0).getAttribute('data-paragraph-id'))!;
  const emptyId = (await items.nth(1).getAttribute('data-paragraph-id'))!;
  const box = (await items.nth(1).boundingBox())!;
  await creator.mouse.click(box.x + box.width - 5, box.y + box.height / 2);
  // CDP drives Chromium composition: each syllable is composed from its letters.
  const client = await creator.context().newCDPSession(creator);
  for (const [letters, syllable] of [
    [['ㅇ', '아', '안'], '안'],
    [['ㄴ', '녀', '녕'], '녕'],
  ] as const) {
    for (const text of letters) {
      await client.send('Input.imeSetComposition', { text, selectionStart: 1, selectionEnd: 1 });
    }
    await client.send('Input.insertText', { text: syllable });
  }

  for (const page of [creator, joiner]) {
    await expect(lineText(page, emptyId)).toHaveText('안녕');
    await expect(lineText(page, firstId)).toHaveText('가나');
  }
});

test('peers with different browser font minimums keep the same text and selection', async ({
  page: creator,
}) => {
  const text = 'line '.repeat(12) + 'END';
  const file = inlinePictureDocument(
    `<w:p><w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="16"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`
  );
  const line = (page: Page) => page.locator('.docx-page-content .docx-line').first();
  const open = async (page: Page, buffer: Buffer) => {
    await waitForEditor(page);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Open DOCX' }).click();
    await (
      await chooser
    ).setFiles({
      name: 'small.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer,
    });
  };
  await open(creator, file);
  await expect(line(creator)).toHaveText(text);
  const invite = await createRoom(creator, 'Alice');
  const browser = await chromium.launch({ args: ['--blink-settings=minimumFontSize=20'] });
  try {
    const peer = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await joinRoom(peer, invite, 'Bob');
    await expectParticipantCount(creator, 2);
    await expect(line(peer)).toHaveText(text);
    const width = async (page: Page) =>
      line(page).evaluate(
        (el) =>
          el.getBoundingClientRect().width / el.closest('.docx-page')!.getBoundingClientRect().width
      );
    await expect
      .poll(async () => Math.abs((await width(peer)) - (await width(creator))))
      .toBeLessThan(0.003);
    await line(creator).click();
    await creator.keyboard.press('End');
    await creator.keyboard.press('Shift+ArrowLeft');
    const remote = peer.locator('.docx-remote-selection-rect').first();
    await expect(remote).toBeVisible();
    const last = await line(peer).locator('[data-start]').last().boundingBox();
    const rect = await remote.boundingBox();
    expect(Math.abs(last!.x + last!.width - rect!.x - rect!.width)).toBeLessThan(2);
    await line(peer).click();
    await peer.keyboard.press('Home');
    await Promise.all([peer.keyboard.type('X'), creator.keyboard.press('Backspace')]);
    const changed = 'X' + text.slice(0, -1);
    for (const page of [creator, peer]) await expect(line(page)).toHaveText(changed);
    await peer.keyboard.press('ControlOrMeta+z');
    await expect(line(creator)).toHaveText(text.slice(0, -1));
    await peer.keyboard.press('ControlOrMeta+Shift+z');
    await expect(line(creator)).toHaveText(changed);
    const saved = await savePackageBytes(peer);
    expect(documentXml(saved)).toEqual(documentXml(await savePackageBytes(creator)));
    await peer.close();
    await expectParticipantCount(creator, 1, 45000);
    const rejoined = await browser.newPage();
    await joinRoom(rejoined, invite, 'Bob');
    await expect(line(rejoined)).toHaveText(changed);
    const reopened = await browser.newPage();
    await open(reopened, Buffer.from(saved));
    await expect(line(reopened)).toHaveText(changed);
  } finally {
    await browser.close();
  }
});
