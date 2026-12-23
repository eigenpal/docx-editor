/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Shared by review-comment-focus.test.tsx and its Vue twin. A closed comment edit gives the
// keyboard back to the actions button of its comment, and nothing else moves the focus. A thread
// can hold thousands of these buttons, so the tests also count how often the rail lists them.

import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import type { DocxEditorInstance, EditorModule } from '@docx-editor.dev/core/editor';
import { AUTHOR } from './review-rail-render-work-harness.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** `direct`: each reply answers the root comment. `nested`: each reply answers the one before. */
export type ReplyShape = 'direct' | 'nested';

/** A document with one comment thread of `replies` replies (comment, CT_Comment, 17.13.4.2). */
export function threadDocument(replies: number, shape: ReplyShape = 'direct'): Uint8Array {
  const paraId = (index: number) => (0x10000000 + index).toString(16).toUpperCase();
  const ids = Array.from({ length: replies + 1 }, (_, index) => index);
  const text = (index: number) => (index === 0 ? 'Root comment.' : `Reply ${index}.`);
  const parent = (index: number) => (shape === 'direct' ? 0 : index - 1);
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/>` +
        `<Override PartName="/word/comments.xml" ContentType="${WML}.comments+xml"/>` +
        `<Override PartName="/word/commentsExtended.xml" ContentType="${WML}.commentsExtended+xml"/>` +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}/comments" Target="comments.xml"/>` +
        '<Relationship Id="rId2" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/></Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:p><w:commentRangeStart w:id="0"/>` +
        '<w:r><w:t>commented text</w:t></w:r><w:commentRangeEnd w:id="0"/>' +
        '<w:r><w:commentReference w:id="0"/></w:r></w:p></w:body></w:document>'
    ),
    'word/comments.xml': strToU8(
      `<w:comments xmlns:w="${W}" xmlns:w14="${W14}">` +
        ids
          .map(
            (index) =>
              `<w:comment w:id="${index}" w:author="${AUTHOR}" w:date="2026-01-01T00:00:00Z">` +
              `<w:p w14:paraId="${paraId(index)}"><w:r><w:t>${text(index)}</w:t></w:r></w:p></w:comment>`
          )
          .join('') +
        '</w:comments>'
    ),
    'word/commentsExtended.xml': strToU8(
      `<w15:commentsEx xmlns:w15="${W15}">` +
        ids
          .map(
            (index) =>
              `<w15:commentEx w15:paraId="${paraId(index)}" w15:done="0"` +
              `${index === 0 ? '' : ` w15:paraIdParent="${paraId(parent(index))}"`}/>`
          )
          .join('') +
        '</w15:commentsEx>'
    ),
  });
}

// Each test mounts a whole editor, and some mount two.
setDefaultTimeout(60_000);

const ACTIONS = 'review-comment-actions';

/** Count each search for the actions buttons, what it returned, and each key that was read. */
export function recordButtonSearches() {
  const work = { searches: 0, entries: 0, keyReads: 0 };
  const proto = Element.prototype;
  const { querySelector, querySelectorAll } = proto;
  let owner: object = HTMLElement.prototype;
  while (!Object.hasOwn(owner, 'dataset')) owner = Object.getPrototypeOf(owner) as object;
  const dataset = Object.getOwnPropertyDescriptor(owner, 'dataset')!;
  const record = (selector: string, entries: number) => {
    if (!selector.includes(ACTIONS)) return;
    work.searches += 1;
    work.entries += entries;
  };
  proto.querySelectorAll = function (this: Element, selector: string) {
    const found = querySelectorAll.call(this, selector);
    record(selector, found.length);
    return found;
  } as typeof proto.querySelectorAll;
  proto.querySelector = function (this: Element, selector: string) {
    const found = querySelector.call(this, selector);
    record(selector, found ? 1 : 0);
    return found;
  } as typeof proto.querySelector;
  Object.defineProperty(owner, 'dataset', {
    ...dataset,
    get(this: HTMLElement) {
      if (this.getAttribute('data-testid') === ACTIONS) work.keyReads += 1;
      return dataset.get!.call(this) as DOMStringMap;
    },
  });
  return {
    work,
    restore() {
      Object.assign(proto, { querySelector, querySelectorAll });
      Object.defineProperty(owner, 'dataset', dataset);
    },
  };
}

export interface MountedThread {
  readonly container: HTMLElement;
  readonly editor: DocxEditorInstance;
}

/** What each adapter supplies. */
export interface FocusAdapter {
  mount(source: Uint8Array, modules?: readonly EditorModule[]): Promise<MountedThread>;
  /** Run one or more actions, then let the adapter render. No animation frame has to pass. */
  step(run: () => unknown): Promise<void>;
  cleanup(): void;
}

const by = (root: ParentNode, id: string) =>
  root.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** The actions button of the comment with this text. */
export function actionsOf(container: ParentNode, text: string): HTMLButtonElement {
  const item = [
    ...container.querySelectorAll<HTMLElement>('[data-testid="review-reply"]'),
    ...container.querySelectorAll<HTMLElement>('[data-testid="review-card"]'),
  ].find((candidate) => candidate.textContent!.includes(text));
  return by(item!, ACTIONS) as HTMLButtonElement;
}

export const press = (target: Element, key: string) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

/** Whether an actions button of any comment holds the focus. */
export const onActions = () => document.activeElement?.getAttribute('data-testid') === ACTIONS;

/** What a reader does to the comments of a thread, in the terms of one adapter. */
export function commentSteps({ step }: Pick<FocusAdapter, 'step'>) {
  const frames = async (count = 4) => {
    for (let index = 0; index < count; index += 1) {
      await step(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    }
    // Vue ignores an event from the same millisecond that attached its listener. A frame of the
    // test DOM can be shorter than that.
    await step(() => new Promise((resolve) => setTimeout(resolve, 3)));
  };
  const choose = async (button: HTMLButtonElement, item: 'review-edit' | 'review-delete') => {
    await step(() => button.click());
    await step(() => by(button.parentElement!, item)!.click());
  };
  const field = (container: ParentNode) =>
    by(container, 'review-edit-input') as HTMLTextAreaElement | null;
  const openEdit = async (container: ParentNode, text: string) => {
    await choose(actionsOf(container, text), 'review-edit');
    await frames();
    expect(field(container)).not.toBeNull();
    expect(document.activeElement).toBe(field(container));
  };
  // The card can render its field again, so each action reads the field that shows now.
  const cancel = (container: ParentNode) =>
    [...field(container)!.closest('form')!.querySelectorAll('button')]
      .find((button) => button.type === 'button')!
      .click();
  const save = async (container: ParentNode, text: string) => {
    await step(() => {
      const input = field(container)!;
      // React reads the value through its own setter on the element.
      const { set } = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!;
      set!.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await step(() =>
      field(container)!
        .closest('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    );
  };
  return { frames, choose, field, openEdit, cancel, save };
}

/** The tests both adapters run. */
export function describeCommentFocus(name: string, adapter: FocusAdapter): void {
  const { step } = adapter;
  const { frames, choose, field, openEdit, cancel, save } = commentSteps(adapter);
  const togglePane = (editor: DocxEditorInstance) => editor.exec({ type: 'toggleReviewPane' });

  let recorder: ReturnType<typeof recordButtonSearches> | undefined;
  const record = () => (recorder = recordButtonSearches()).work;
  const stopRecording = () => {
    recorder?.restore();
    recorder = undefined;
  };
  afterEach(() => {
    stopRecording();
    adapter.cleanup();
  });

  describe(`comment focus (${name})`, () => {
    test.each([
      [0, 'direct', 1],
      [8, 'direct', 9],
      [64, 'direct', 65],
      [64, 'nested', 2],
    ] as const)(
      'opening a thread with %i %s replies searches for no button',
      async (replies, shape, buttons) => {
        const work = record();
        const { container, editor } = await adapter.mount(threadDocument(replies, shape));
        await frames();
        expect(work).toEqual({ searches: 0, entries: 0, keyReads: 0 });
        stopRecording();
        expect(container.querySelectorAll(`[data-testid="${ACTIONS}"]`)).toHaveLength(buttons);
        expect(editor.getReviewItems().filter((x) => x.kind === 'comment')).toHaveLength(
          replies + 1
        );
        expect(onActions()).toBe(false);
      }
    );

    test('closing an edit searches once, however many replies the thread has', async () => {
      for (const replies of [4, 48]) {
        const { container } = await adapter.mount(threadDocument(replies));
        await openEdit(container, 'Reply 3.');
        const work = record();
        await step(() => press(field(container)!, 'Escape'));
        await frames();
        expect(work.searches).toBe(1);
        expect(work.entries).toBe(replies + 1);
        stopRecording();
        expect(document.activeElement).toBe(actionsOf(container, 'Reply 3.'));
        adapter.cleanup();
      }
    });

    test('Escape, Cancel, and Save each return to the button of that comment', async () => {
      const { container, editor } = await adapter.mount(threadDocument(5));
      await openEdit(container, 'Reply 2.');
      await step(() => press(field(container)!, 'Escape'));
      await frames();
      expect(document.activeElement).toBe(actionsOf(container, 'Reply 2.'));

      await openEdit(container, 'Reply 4.');
      await step(() => cancel(container));
      await frames();
      expect(document.activeElement).toBe(actionsOf(container, 'Reply 4.'));

      await openEdit(container, 'Root comment.');
      await save(container, 'Changed root.');
      await frames();
      expect(field(container)).toBeNull();
      expect(editor.getReviewItems().some((item) => item.text === 'Changed root.')).toBe(true);
      expect(document.activeElement).toBe(actionsOf(container, 'Changed root.'));
    });

    test('a request waits for a card that mounts later, and is used once', async () => {
      const { container, editor } = await adapter.mount(threadDocument(5));
      const old = actionsOf(container, 'Reply 3.');
      await openEdit(container, 'Reply 3.');
      await step(() => {
        cancel(container);
        togglePane(editor);
      });
      await frames();
      expect(by(container, ACTIONS)).toBeNull();
      expect(onActions()).toBe(false);

      await step(() => togglePane(editor));
      await frames();
      const fresh = actionsOf(container, 'Reply 3.');
      expect(fresh).not.toBe(old);
      expect(document.activeElement).toBe(fresh);

      await step(() => togglePane(editor));
      await step(() => togglePane(editor));
      await frames();
      expect(by(container, ACTIONS)).not.toBeNull();
      expect(onActions()).toBe(false);
    });

    test('a request that waits does not take focus from the document', async () => {
      const { container, editor } = await adapter.mount(threadDocument(5));
      const pages = container.querySelector('.docx-pages')!;
      await openEdit(container, 'Reply 3.');
      await step(() => {
        cancel(container);
        togglePane(editor);
      });
      await frames();
      await step(() => editor.focus());
      expect(pages.contains(document.activeElement)).toBe(true);
      await step(() => togglePane(editor));
      await frames();
      expect(by(container, ACTIONS)).not.toBeNull();
      expect(pages.contains(document.activeElement)).toBe(true);
      // The request ended, so a later card does not find it when nothing holds the focus.
      await step(() => (document.activeElement as HTMLElement).blur());
      await step(() => togglePane(editor));
      await step(() => togglePane(editor));
      await frames();
      expect(onActions()).toBe(false);
    });

    test('undo of a deleted comment does not take focus from the document', async () => {
      const { container, editor } = await adapter.mount(threadDocument(5));
      const pages = container.querySelector('.docx-pages')!;
      await openEdit(container, 'Reply 3.');
      const { key } = editor.getReviewItems().find((item) => item.text === 'Reply 3.')!;
      await step(() => {
        cancel(container);
        editor.deleteReviewItem(key);
      });
      await frames();
      await step(() => editor.focus());
      await step(() => editor.exec({ type: 'undo' }));
      await frames();
      expect(actionsOf(container, 'Reply 3.')).not.toBeNull();
      expect(pages.contains(document.activeElement)).toBe(true);
    });

    test('focus that moves to the document right after Escape stays there', async () => {
      const { container, editor } = await adapter.mount(threadDocument(5));
      await openEdit(container, 'Reply 3.');
      await step(() => {
        press(field(container)!, 'Escape');
        editor.focus();
      });
      await frames();
      const pages = container.querySelector('.docx-pages')!;
      expect(pages.contains(document.activeElement)).toBe(true);
    });

    test('a new comment with a reused id does not take the request of the old one', async () => {
      const { container, editor } = await adapter.mount(threadDocument(3));
      const item = (text: string) =>
        editor.getReviewItems().find((candidate) => candidate.text === text)!;
      await openEdit(container, 'Reply 3.');
      const { key } = item('Reply 3.');
      await step(() => {
        cancel(container);
        editor.deleteReviewItem(key);
      });
      await frames();
      await step(() => editor.replyToReviewItem(item('Root comment.').key, 'A later reply.'));
      await frames();
      expect(item('A later reply.').key).toBe(key);
      expect(actionsOf(container, 'A later reply.')).not.toBeNull();
      expect(onActions()).toBe(false);
    });

    test.each([
      ['Reply 4.', 'Reply 2.'],
      ['Reply 2.', 'Reply 4.'],
    ])('of two edits that close together, %s then %s, the last gets focus', async (first, last) => {
      const { container } = await adapter.mount(threadDocument(5));
      await openEdit(container, first);
      await choose(actionsOf(container, last), 'review-edit');
      await frames();
      const fieldOf = (text: string) =>
        [
          ...container.querySelectorAll<HTMLTextAreaElement>('[data-testid="review-edit-input"]'),
        ].find((input) => input.value === text)!;
      const work = record();
      // Hold the frames, so both edits close before the first one runs.
      const queue: FrameRequestCallback[] = [];
      const native = window.requestAnimationFrame;
      window.requestAnimationFrame = (callback) => queue.push(callback);
      try {
        await step(() => press(fieldOf(first), 'Escape'));
        await step(() => press(fieldOf(last), 'Escape'));
        expect(queue.length).toBeGreaterThan(0);
        for (let frame = 0; frame < 4; frame += 1) {
          await step(() => queue.splice(0).forEach((callback) => callback(0)));
        }
      } finally {
        window.requestAnimationFrame = native;
      }
      stopRecording();
      expect(field(container)).toBeNull();
      expect(document.activeElement).toBe(actionsOf(container, last));
      expect(work.searches).toBe(1);
    });

    test('an edit that opens again at once keeps the focus', async () => {
      const { container } = await adapter.mount(threadDocument(5));
      await openEdit(container, 'Reply 3.');
      await step(() => press(field(container)!, 'Escape'));
      await choose(actionsOf(container, 'Reply 3.'), 'review-edit');
      await frames();
      expect(field(container)).not.toBeNull();
      expect(document.activeElement).toBe(field(container));
    });

    test('a comment deleted as its edit closes gives focus to no other comment', async () => {
      const { container, editor } = await adapter.mount(threadDocument(5));
      await openEdit(container, 'Reply 3.');
      const { key } = editor.getReviewItems().find((item) => item.text === 'Reply 3.')!;
      await step(() => {
        cancel(container);
        editor.deleteReviewItem(key);
      });
      await frames();
      expect(container.querySelectorAll('[data-testid="review-reply"]')).toHaveLength(4);
      expect(onActions()).toBe(false);
    });

    test('deleting a reply moves to its neighbor and reads each button key once', async () => {
      const { container } = await adapter.mount(threadDocument(40));
      const work = record();
      await choose(actionsOf(container, 'Reply 20.'), 'review-delete');
      const before = work.keyReads;
      await frames();
      // The keys of the 40 buttons that remain, and not one pass over them for each key.
      expect(work.keyReads - before).toBeLessThanOrEqual(40);
      stopRecording();
      expect(document.activeElement).toBe(actionsOf(container, 'Reply 21.'));
      await choose(actionsOf(container, 'Reply 40.'), 'review-delete');
      await frames();
      expect(document.activeElement).toBe(actionsOf(container, 'Reply 39.'));
      await choose(actionsOf(container, 'Root comment.'), 'review-delete');
      await frames();
      expect(by(container, 'review-card')).toBeNull();
      expect(container.querySelector('.docx-pages')!.contains(document.activeElement)).toBe(true);
    });

    test('a request belongs to one editor, although both hold the same comment', async () => {
      const first = await adapter.mount(threadDocument(3));
      const second = await adapter.mount(threadDocument(3));
      await openEdit(first.container, 'Reply 2.');
      await step(() => {
        cancel(first.container);
        togglePane(first.editor);
        togglePane(second.editor);
      });
      await step(() => togglePane(second.editor));
      await frames();
      expect(by(second.container, ACTIONS)).not.toBeNull();
      expect(onActions()).toBe(false);
      await step(() => togglePane(first.editor));
      await frames();
      expect(document.activeElement).toBe(actionsOf(first.container, 'Reply 2.'));
    });

    test('a disabled button ends the request without taking focus later', async () => {
      const { container, editor } = await adapter.mount(threadDocument(3));
      await openEdit(container, 'Reply 2.');
      await step(() => editor.exec({ type: 'setEditingMode', mode: 'viewing' }));
      await step(() => cancel(container));
      await frames();
      expect(actionsOf(container, 'Reply 2.').disabled).toBe(true);
      expect(onActions()).toBe(false);
      await step(() => editor.exec({ type: 'setEditingMode', mode: 'editing' }));
      await step(() => togglePane(editor));
      await step(() => togglePane(editor));
      await frames();
      expect(actionsOf(container, 'Reply 2.').disabled).toBe(false);
      expect(onActions()).toBe(false);
    });

    test('loading a document ends a request from the document before it', async () => {
      const { container, editor } = await adapter.mount(threadDocument(3));
      await openEdit(container, 'Reply 2.');
      await step(() => {
        cancel(container);
        togglePane(editor);
      });
      await step(() => editor.load(threadDocument(3)));
      if (!by(container, ACTIONS)) await step(() => togglePane(editor));
      await frames();
      expect(actionsOf(container, 'Reply 2.')).not.toBeNull();
      expect(onActions()).toBe(false);
    });

    test('a new reply does not move focus from the field in use', async () => {
      const { container, editor } = await adapter.mount(threadDocument(6));
      await openEdit(container, 'Reply 2.');
      const { key } = editor.getReviewItems().find((item) => item.text === 'Root comment.')!;
      const work = record();
      await step(() => editor.replyToReviewItem(key, 'Another reply.'));
      await frames();
      expect(work.searches).toBe(0);
      stopRecording();
      expect(actionsOf(container, 'Another reply.')).not.toBeNull();
      expect(document.activeElement).toBe(field(container));
    });
  });
}
