// Proofing extension fixes in a collaboration session.
//
// A proofing extension applies a fix with `document.execCommand('insertText')`, which fires no
// `beforeinput`. The engine reads the fix back and applies it as typing (see
// `packages/core/src/editor/surface-unannounced-input.ts`). These tests check that such a fix
// reaches the other participant, converges under concurrent edits, undoes, and saves.

import { expect, test, type Page } from '@playwright/test';
import {
  connectedPeers,
  documentXml,
  paragraphById,
  savePackageBytes,
} from './collaboration-review-helpers';

const FIXTURE = 'editable-sample.docx';

/** All painted fragments of one paragraph, joined, outside headers and footers. */
async function joinedText(page: Page, id: string): Promise<string> {
  return page.evaluate((paragraphId) => {
    return [
      ...document.querySelectorAll(
        '.docx-page-content .docx-paragraph-fragment[data-paragraph-id]'
      ),
    ]
      .filter(
        (node) =>
          node.getAttribute('data-paragraph-id') === paragraphId && !node.closest('[data-docx-hf]')
      )
      .map((node) => node.textContent ?? '')
      .join('');
  }, id);
}

async function expectText(page: Page, id: string, expected: string): Promise<void> {
  await expect(async () => expect(await joinedText(page, id)).toBe(expected)).toPass({
    timeout: 20_000,
  });
}

/** Two body paragraphs with plain text, so typing targets are not headings or fields. */
async function twoBodyParagraphs(page: Page): Promise<[string, string]> {
  const ids = await page.evaluate(() => {
    const seen: string[] = [];
    for (const node of document.querySelectorAll(
      '.docx-page-content .docx-paragraph-fragment[data-paragraph-id]'
    )) {
      if (node.closest('[data-docx-hf]')) continue;
      const id = node.getAttribute('data-paragraph-id')!;
      if (seen.includes(id) || (node.textContent ?? '').trim().length < 8) continue;
      const weight = Number.parseInt(
        getComputedStyle(node.querySelector('span') ?? node).fontWeight
      );
      if (weight >= 600) continue;
      seen.push(id);
      if (seen.length === 2) break;
    }
    return seen;
  });
  expect(ids).toHaveLength(2);
  return [ids[0]!, ids[1]!];
}

async function typeAtEnd(page: Page, id: string, text: string): Promise<void> {
  const before = await joinedText(page, id);
  await paragraphById(page, id).click();
  await page.keyboard.press('End');
  await page.keyboard.type(text, { delay: 20 });
  await expectText(page, id, `${before}${text}`);
}

/**
 * Apply a fix the way a proofing extension does: select the last `wrong` in the paragraph's
 * painted text, let the selection settle, then `execCommand('insertText')`.
 */
async function extensionFix(page: Page, id: string, wrong: string, fix: string): Promise<void> {
  await page.evaluate(
    async ({ paragraphId, wrong, fix }) => {
      const fragments = [
        ...document.querySelectorAll(
          `.docx-page-content .docx-paragraph-fragment[data-paragraph-id="${paragraphId}"]`
        ),
      ];
      let hit: { node: Text; at: number } | null = null;
      for (const fragment of fragments) {
        const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = (node.nodeValue ?? '').lastIndexOf(wrong);
          if (at >= 0) hit = { node: node as Text, at };
        }
      }
      if (!hit) throw new Error(`no painted "${wrong}"`);
      const range = document.createRange();
      range.setStart(hit.node, hit.at);
      range.setEnd(hit.node, hit.at + wrong.length);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 50)));
      document.execCommand('insertText', false, fix);
    },
    { paragraphId: id, wrong, fix }
  );
}

test('an extension fix reaches the other participant, undoes, and saves', async ({
  browser,
  page: alice,
}) => {
  const bob = await connectedPeers(browser, alice, FIXTURE);
  await expect(alice.locator('.docx-pages')).toHaveAttribute('spellcheck', 'true');
  const [first] = await twoBodyParagraphs(alice);
  const base = await joinedText(alice, first);

  await typeAtEnd(alice, first, ' teh');
  await expectText(bob, first, `${base} teh`);

  await extensionFix(alice, first, 'teh', 'the');
  for (const peer of [alice, bob]) await expectText(peer, first, `${base} the`);

  // The fix is one undo step on the participant that applied it.
  await alice.keyboard.press('ControlOrMeta+z');
  for (const peer of [alice, bob]) await expectText(peer, first, `${base} teh`);
  await alice.keyboard.press('ControlOrMeta+Shift+z');
  for (const peer of [alice, bob]) await expectText(peer, first, `${base} the`);

  const aliceXml = documentXml(await savePackageBytes(alice));
  const bobXml = documentXml(await savePackageBytes(bob));
  expect(aliceXml).toContain(' the');
  expect(aliceXml).not.toMatch(/\bteh\b/);
  expect(bobXml).toBe(aliceXml);
  await bob.context().close();
});

test('an extension fix converges with concurrent typing and deletion', async ({
  browser,
  page: alice,
}) => {
  const bob = await connectedPeers(browser, alice, FIXTURE);
  const [first, second] = await twoBodyParagraphs(alice);
  const firstBase = await joinedText(alice, first);
  const secondBase = await joinedText(alice, second);

  await typeAtEnd(alice, first, ' recieve and seperate');
  await expectText(bob, first, `${firstBase} recieve and seperate`);

  // Bob types in another paragraph while Alice's extension applies a fix.
  await Promise.all([
    typeAtEnd(bob, second, ' [B]'),
    extensionFix(alice, first, 'recieve', 'receive'),
  ]);
  for (const peer of [alice, bob]) {
    await expectText(peer, first, `${firstBase} receive and seperate`);
    await expectText(peer, second, `${secondBase} [B]`);
  }

  // Bob deletes the misspelled word while Alice's extension fixes it. The result may keep or
  // lose the fix, but both participants must agree and the session must stay healthy.
  await paragraphById(bob, first).click();
  await bob.keyboard.press('End');
  await Promise.all([
    (async () => {
      for (let index = 0; index < 'seperate'.length; index += 1) {
        await bob.keyboard.press('Backspace');
      }
    })(),
    extensionFix(alice, first, 'seperate', 'separate'),
  ]);
  await expect(async () => {
    const [left, right] = [await joinedText(alice, first), await joinedText(bob, first)];
    expect(left).toBe(right);
    expect(left.startsWith(`${firstBase} receive and `)).toBe(true);
  }).toPass({ timeout: 20_000 });
  await expect(alice.getByText('Out of sync. Reload to rejoin.')).toHaveCount(0);
  await expect(bob.getByText('Out of sync. Reload to rejoin.')).toHaveCount(0);
  await bob.context().close();
});
