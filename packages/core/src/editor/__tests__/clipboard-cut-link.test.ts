// The cut id on a copy's HTML flavor (`clipboard-cut-link.ts`): a cut stamps it beside the
// fragment, and a paste reads it back only from a well-formed wrapper.

import { describe, expect, test } from 'bun:test';
import { cutIdFromHtml, withCutId, wrapInteropHtml } from '../clipboard-fragment-codec.ts';
import { linkCut } from '../clipboard-cut-link.ts';

const ID = '0123456789abcdef0123456789abcdef';
const fragmentHtml = wrapInteropHtml('<p>Schedule B</p>', {
  bytes: new Uint8Array([1, 2, 3]),
  lastMarkCovered: false,
});

describe('the cut id on clipboard HTML', () => {
  test('a stamped fragment wrapper carries the id back', () => {
    const stamped = withCutId(fragmentHtml, ID);
    expect(stamped).toContain(`<div data-docx-cut="${ID}" data-docx-fragment="`);
    expect(cutIdFromHtml(stamped)).toBe(ID);
    expect(cutIdFromHtml(fragmentHtml)).toBeNull();
  });

  test('HTML without a fragment carries no id, stamped or not', () => {
    const plain = '<div>Schedule B</div>';
    expect(withCutId(plain, ID)).toBe(plain);
    expect(cutIdFromHtml(`<div data-docx-cut="${ID}">Schedule B</div>`)).toBeNull();
  });

  test('a malformed id is neither written nor read', () => {
    expect(withCutId(fragmentHtml, 'not-an-id')).toBe(fragmentHtml);
    const forged = fragmentHtml.replace('<div ', '<div data-docx-cut="x&quot;y" ');
    expect(cutIdFromHtml(forged)).toBeNull();
  });

  test('a copy without its paragraphs makes a cut with no id', () => {
    const flavours = { text: 'Schedule B', html: fragmentHtml };
    const cut = linkCut(flavours);
    expect(cut.flavours).toBe(flavours);
    expect(cut.run(() => 7)).toBe(7);
  });

  test('a copy with its paragraphs gets a new id each cut', () => {
    const flavours = { text: 'Schedule B', html: fragmentHtml, sourceParagraphIds: ['p1'] };
    const first = cutIdFromHtml(linkCut(flavours).flavours.html!);
    const second = cutIdFromHtml(linkCut(flavours).flavours.html!);
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(second).toMatch(/^[0-9a-f]{32}$/);
    expect(first).not.toBe(second);
  });
});
