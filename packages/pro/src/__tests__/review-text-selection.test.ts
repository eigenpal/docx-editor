/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Review rail text is selectable and copyable. The rail guards presses so the document keeps
// its caret, but that guard once cancelled every press on card text too, so a reader could
// not select or copy a comment, a reply, an author name, or a tracked change. The adapter
// twins are in review-compact-card.test.tsx and review-compact-card-vue.test.ts.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import {
  endsTextSelection,
  keepsPressFocus,
  notePressSelection,
  pressSelectsText,
} from '../review/card-controls.ts';

function card(): HTMLElement {
  const root = document.createElement('div');
  root.className = 'docx-review';
  root.innerHTML = [
    '<div class="docx-review__card" role="button" tabindex="0">',
    '<span class="docx-review__avatar" aria-hidden="true">AR</span>',
    '<span class="docx-review__author">Alex Reviewer</span>',
    '<button type="button" class="docx-review__action"><svg></svg></button>',
    '<a href="https://example.com/">link</a>',
    '<details><summary><span class="status">Resolved</span></summary></details>',
    '<div class="docx-review__summary"><span class="docx-review__text">Copy me.</span></div>',
    '<span role="button" tabindex="0" class="host-action">Accept</span>',
    '<div class="docx-review__reply-box"><span class="reply-gap"></span>',
    '<input class="docx-review__input"><span class="docx-review__refused">Refused</span></div>',
    '</div>',
    '<div class="docx-review__balloon"><span class="docx-review__added">inserted</span></div>',
    '<div class="docx-review__empty" data-review-selectable="">Nothing pending</div>',
    '<div class="docx-review__markers"><span class="gap">x</span></div>',
    '<div class="docx-review__slot"><div class="host-card"><p>Host text</p></div></div>',
  ].join('');
  document.body.append(root);
  return root;
}

function at(root: HTMLElement, selector: string): Element {
  const found = root.querySelector(selector);
  if (!found) throw new Error(`missing ${selector}`);
  return found;
}

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

describe('review rail text selection', () => {
  test('a press on card, balloon, or empty-state text starts a text selection', () => {
    const root = card();
    for (const selector of [
      '.docx-review__text',
      '.docx-review__author',
      '.docx-review__added',
      '.docx-review__empty',
      '.host-card p',
    ]) {
      expect(pressSelectsText(at(root, selector))).toBe(true);
    }
  });

  test('a press on a control or outside the cards keeps the guard', () => {
    const root = card();
    for (const selector of [
      'button svg',
      'a[href]',
      'summary .status',
      '.host-action',
      '.reply-gap',
      '.docx-review__input',
      '.docx-review__refused',
      '.gap',
      '.docx-review__markers',
      // The bare card: a press on its padding keeps the document caret and focuses the card.
      '.docx-review__card',
      '.docx-review__slot',
    ]) {
      expect(pressSelectsText(at(root, selector))).toBe(false);
    }
    expect(pressSelectsText(root)).toBe(false);
    expect(pressSelectsText(null)).toBe(false);
  });

  test('a press on card text keeps the browser focus, so the selection survives', () => {
    const root = card();
    expect(keepsPressFocus(at(root, '.docx-review__text'))).toBe(true);
    expect(keepsPressFocus(at(root, '.docx-review__action'))).toBe(true);
  });

  test('a click that ends a selection inside the card is not an activation', () => {
    const root = card();
    const host = at(root, '.docx-review__card');
    const selection = document.getSelection()!;
    notePressSelection(host);
    expect(endsTextSelection(host)).toBe(false);

    // The press made a new selection: a drag over the text.
    notePressSelection(host);
    const text = at(root, '.docx-review__text').firstChild!;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 4);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(endsTextSelection(host)).toBe(true);

    // The record belongs to one press: a later click with no press of its own activates.
    expect(endsTextSelection(host)).toBe(false);

    // A plain click on text that the drag left selected changes nothing, so it activates.
    notePressSelection(host);
    expect(endsTextSelection(host)).toBe(false);

    // A collapsed caret in the card, or a range elsewhere, is a plain click.
    notePressSelection(host);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(endsTextSelection(host)).toBe(false);

    const outside = at(root, '.docx-review__added').firstChild!;
    const other = document.createRange();
    other.setStart(outside, 0);
    other.setEnd(outside, 3);
    selection.removeAllRanges();
    notePressSelection(host);
    selection.addRange(other);
    expect(endsTextSelection(host)).toBe(false);
  });

  test('bare text in a host card is selectable, but the card padding is not', () => {
    const root = card();
    const hostCard = document.createElement('article');
    hostCard.className = 'docx-review__card';
    hostCard.append('Bare host note');
    const empty = document.createElement('article');
    empty.className = 'docx-review__card';
    empty.append(' ', document.createElement('p'));
    root.append(hostCard, empty);
    expect(pressSelectsText(hostCard)).toBe(true);
    expect(pressSelectsText(empty)).toBe(false);
  });
});
