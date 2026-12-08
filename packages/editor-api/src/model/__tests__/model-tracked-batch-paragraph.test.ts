/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The paragraph rule for text edits that share one sync, as the guides state it.
// Untracked: disjoint edits in one paragraph batch. Tracked: each text edit claims its paragraph,
// because a tracked deletion (w:del, CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.14) keeps the
// struck text beside the inserted text (w:ins, §17.13.5.18). So a second edit in that paragraph
// refuses with ConflictingChanges and nothing commits.
import { expect, test } from 'bun:test';
import { createServer } from '../../runtime/server.ts';
import { messageFor } from '../../runtime/errors.ts';
import { docx, mainXmlOf, p } from './support/documents.ts';

const bytes = docx(p('Pay $50k by Friday and $50k by Monday.') + p('Fee: $50k.'));

test('two tracked edits in one paragraph refuse atomically', async () => {
  const runtime = await createServer(bytes, { author: 'Agent' });
  try {
    const before = await mainXmlOf(runtime);
    await expect(
      runtime.run(async (context) => {
        context.document.changeTrackingMode = 'TrackMineOnly';
        const matches = context.document.body.paragraphs.getFirst().search('$50k');
        matches.load('items');
        await context.sync();
        for (const match of matches.items) match.insertText('$500k', 'Replace');
        await context.sync();
      })
    ).rejects.toMatchObject({
      code: 'ConflictingChanges',
      message: `${messageFor('ConflictingChanges', 'edit.tracked-paragraph-conflict')} (document.body.paragraphs.getFirst().search.items[1].insertText)`,
      debugInfo: { innerError: { code: 'edit.tracked-paragraph-conflict' } },
    });
    expect(await mainXmlOf(runtime)).toBe(before);
  } finally {
    runtime.dispose();
  }
});

test('a tracked replacement and a tracked deletion in one paragraph refuse atomically', async () => {
  const runtime = await createServer(bytes, { author: 'Agent' });
  try {
    const before = await mainXmlOf(runtime);
    await expect(
      runtime.run(async (context) => {
        context.document.changeTrackingMode = 'TrackMineOnly';
        const body = context.document.body;
        body.search('Friday').getFirst().insertText('Tuesday', 'Replace');
        body.search(' and $50k by Monday').getFirst().delete();
        await context.sync();
      })
    ).rejects.toMatchObject({
      code: 'ConflictingChanges',
      debugInfo: { innerError: { code: 'edit.tracked-paragraph-conflict' } },
    });
    expect(await mainXmlOf(runtime)).toBe(before);
  } finally {
    runtime.dispose();
  }
});

test('a tracked edit after a formatting edit in one paragraph names the tracked rule', async () => {
  const runtime = await createServer(bytes, { author: 'Agent' });
  try {
    await expect(
      runtime.run(async (context) => {
        context.document.changeTrackingMode = 'TrackMineOnly';
        const first = context.document.body.paragraphs.getFirst();
        first.search('Friday').getFirst().insertText('Tuesday', 'Replace');
        first.search('Monday').getFirst().font.bold = true;
        await context.sync();
      })
    ).rejects.toMatchObject({
      code: 'ConflictingChanges',
      debugInfo: { innerError: { code: 'edit.tracked-paragraph-conflict' } },
    });
  } finally {
    runtime.dispose();
  }
});

test('an untracked paragraph conflict names the paragraph rule', async () => {
  const runtime = await createServer(bytes, { author: 'Agent' });
  try {
    await expect(
      runtime.run(async (context) => {
        const first = context.document.body.paragraphs.getFirst();
        first.search('Friday').getFirst().insertText('Tuesday', 'Replace');
        first.search('by Friday').getFirst().insertText('soon', 'Replace');
        await context.sync();
      })
    ).rejects.toMatchObject({
      code: 'ConflictingChanges',
      debugInfo: { innerError: { code: 'edit.paragraph-conflict' } },
    });
  } finally {
    runtime.dispose();
  }
});

test('a refusal sets no empty optional fields on the error', async () => {
  const runtime = await createServer(bytes, { author: 'Agent' });
  try {
    const failure = await runtime
      .run(async (context) => {
        context.document.changeTrackingMode = 'TrackMineOnly';
        const body = context.document.body;
        body.search('Friday').getFirst().insertText('Tuesday', 'Replace');
        body.search('Monday').getFirst().insertText('Wednesday', 'Replace');
        await context.sync();
      })
      .then(
        () => null,
        (error: unknown) => error as Record<string, unknown>
      );
    expect(failure).not.toBeNull();
    expect(Object.keys(failure!).sort()).toEqual(['code', 'debugInfo', 'name', 'target']);
  } finally {
    runtime.dispose();
  }
});

test('untracked disjoint edits in one paragraph share a sync', async () => {
  const runtime = await createServer(bytes, { author: 'Agent' });
  try {
    await runtime.run(async (context) => {
      const first = context.document.body.paragraphs.getFirst();
      const matches = first.search('$50k');
      matches.load('items');
      await context.sync();
      for (const match of matches.items) match.insertText('$500k', 'Replace');
      await context.sync();
      first.load('text');
      await context.sync();
      expect(first.text).toBe('Pay $500k by Friday and $500k by Monday.');
    });
  } finally {
    runtime.dispose();
  }
});

test('tracked edits in different paragraphs share a sync and read back in both views', async () => {
  const runtime = await createServer(bytes, { author: 'Agent' });
  try {
    await runtime.run(async (context) => {
      context.document.changeTrackingMode = 'TrackMineOnly';
      const paragraphs = context.document.body.paragraphs;
      paragraphs.load('items');
      await context.sync();
      const [first, second] = paragraphs.items;
      first!.search('Friday').getFirst().insertText('Tuesday', 'Replace');
      second!.search('$50k').getFirst().insertText('$75k', 'Replace');
      await context.sync();

      first!.load('text');
      second!.load('text');
      const current = [first!.getReviewedText('Current'), second!.getReviewedText('Current')];
      const original = second!.getReviewedText('Original');
      await context.sync();
      // The default `allMarkup` view shows deleted and inserted text together.
      expect(first!.text).toBe('Pay $50k by FridayTuesday and $50k by Monday.');
      expect(second!.text).toBe('Fee: $50k$75k.');
      expect(current.map((result) => result.value)).toEqual([
        'Pay $50k by Tuesday and $50k by Monday.',
        'Fee: $75k.',
      ]);
      expect(original.value).toBe('Fee: $50k.');

      context.document.revisions.load('items');
      await context.sync();
      expect(context.document.revisions.items.length).toBe(4);
    });
  } finally {
    runtime.dispose();
  }
});

test('one sync per tracked edit in one paragraph, with a fresh search after each sync', async () => {
  const runtime = await createServer(bytes, { author: 'Agent' });
  try {
    await runtime.run(async (context) => {
      context.document.changeTrackingMode = 'TrackMineOnly';
      const body = context.document.body;
      const stale = body.search('Monday').getFirst();
      stale.load('text');
      await context.sync();

      body.search('Friday').getFirst().insertText('Tuesday', 'Replace');
      await context.sync();
      // A range read before an earlier sync committed an edit is stale.
      stale.insertText('Wednesday', 'Replace');
      await expect(context.sync()).rejects.toMatchObject({ code: 'StaleDocument' });

      body.search('Monday').getFirst().insertText('Wednesday', 'Replace');
      await context.sync();
      const first = body.paragraphs.getFirst();
      const current = first.getReviewedText('Current');
      await context.sync();
      expect(current.value).toBe('Pay $50k by Tuesday and $50k by Wednesday.');
    });
  } finally {
    runtime.dispose();
  }
});

test('the documented loop: one search and one sync for each tracked edit', async () => {
  const runtime = await createServer(bytes, { author: 'Agent' });
  const edits = [
    ['Friday', 'Tuesday'],
    ['Monday', 'Wednesday'],
    ['Fee', 'Charge'],
  ] as const;
  try {
    await runtime.run(async (context) => {
      context.document.changeTrackingMode = 'TrackMineOnly';
      const body = context.document.body;
      for (const [find, replacement] of edits) {
        const matches = body.search(find, { matchCase: true });
        matches.load('items');
        await context.sync();
        expect(matches.items).toHaveLength(1);
        matches.items[0]!.insertText(replacement, 'Replace');
        await context.sync();
      }
      const paragraphs = body.paragraphs;
      paragraphs.load('items');
      await context.sync();
      const current = paragraphs.items.map((paragraph) => paragraph.getReviewedText('Current'));
      await context.sync();
      expect(current.map((result) => result.value)).toEqual([
        'Pay $50k by Tuesday and $50k by Wednesday.',
        'Charge: $50k.',
      ]);
    });
  } finally {
    runtime.dispose();
  }
});

test('the documented loop: every match from the last to the first, one sync each', async () => {
  const runtime = await createServer(bytes, { author: 'Agent' });
  try {
    await runtime.run(async (context) => {
      context.document.changeTrackingMode = 'TrackMineOnly';
      const body = context.document.body;
      const matches = body.search('$50k', { matchCase: true });
      matches.load('items');
      await context.sync();
      // An edit after a range keeps that range valid, so the earlier matches stay usable.
      for (const match of [...matches.items].reverse()) {
        match.insertText('$500k', 'Replace');
        await context.sync();
      }
      const paragraphs = body.paragraphs;
      paragraphs.load('items');
      await context.sync();
      const current = paragraphs.items.map((paragraph) => paragraph.getReviewedText('Current'));
      await context.sync();
      expect(current.map((result) => result.value)).toEqual([
        'Pay $500k by Friday and $500k by Monday.',
        'Fee: $500k.',
      ]);
    });
  } finally {
    runtime.dispose();
  }
});
