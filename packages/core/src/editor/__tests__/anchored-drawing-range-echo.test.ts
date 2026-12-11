// A range that starts on an anchored drawing (`wp:anchor`, ECMA-376 Part 1, 20.4.2.3) paints
// its highlight from the first painted text, because the drawing paints outside the line. The
// browser reports that narrower range back on a later task; the model keeps the drawing.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { PICTURE, editors, open } from './drawing-paste-fixture.ts';

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

test('the late echo of a highlight narrower than the range keeps the model range', async () => {
  const { surface } = await open(
    `<w:p>${PICTURE}<w:r><w:t>Sample</w:t></w:r></w:p><w:p><w:r><w:t>License</w:t></w:r></w:p>`
  );
  const [first, second] = surface.session.paragraphIds();
  const range = {
    anchor: { paragraphId: first!, offset: 0 },
    head: { paragraphId: second!, offset: 7 },
  };
  surface.setSelection(range);
  expect(getSelection()!.toString()).toContain('Sample');
  // `selectionchange` is a queued task in a browser, so it arrives after the write's guard.
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  document.dispatchEvent(new Event('selectionchange'));
  expect(surface.state().selection).toEqual(range);
});
