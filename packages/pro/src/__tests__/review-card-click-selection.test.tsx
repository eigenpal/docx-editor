/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A real press and click on a rail card: a drag that selects card text is a copy gesture and
// does not activate the card; a plain click does (#2293). The Vue twin is
// review-card-click-selection-vue.test.ts; the rules are unit-tested in
// review-text-selection.test.ts.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { strToU8, zipSync } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorContent, DocxEditorRoot, DocxEditorViewport } from '@docx-editor.dev/react';
import { DocxEditorReview } from '../react/index.ts';
import { reviewModule } from '../index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const COMMENTS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';

/** One paragraph with one open comment over its text. */
const COMMENTED_SOURCE = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' +
      '</Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body><w:p><w:commentRangeStart w:id="7"/>` +
      '<w:r><w:t>hello</w:t></w:r><w:commentRangeEnd w:id="7"/>' +
      '<w:r><w:commentReference w:id="7"/></w:r></w:p></w:body></w:document>'
  ),
  'word/comments.xml': strToU8(
    `<w:comments xmlns:w="${W}"><w:comment w:id="7" w:author="Ada">` +
      '<w:p><w:r><w:t>Check this.</w:t></w:r></w:p></w:comment></w:comments>'
  ),
  'word/_rels/document.xml.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rIdC" Type="${COMMENTS_REL}" Target="comments.xml"/></Relationships>`
  ),
});

afterEach(cleanup);

describe('a rail card press', () => {
  test('a drag over card text selects it without activating; a plain click activates', async () => {
    // #2293: card text is selectable and copyable. A press that makes a new selection is a
    // copy gesture; a click that leaves the selection as it was is an activation.
    let instance: DocxEditorInstance | null = null;
    const view = render(
      <DocxEditorRoot
        document={COMMENTED_SOURCE}
        modules={[reviewModule()]}
        onReady={(editor) => {
          instance = editor as DocxEditorInstance;
        }}
      >
        <DocxEditorViewport>
          <DocxEditorContent />
          <DocxEditorReview />
        </DocxEditorViewport>
      </DocxEditorRoot>
    );
    const editor = instance!;
    await act(async () => {
      editor.setActiveReviewItem(null);
    });
    const card = view.getAllByTestId('review-card')[0]!;
    const text = card.querySelector('.docx-review__text')!;
    expect(card.hasAttribute('data-active')).toBe(false);

    const selection = document.getSelection()!;
    selection.removeAllRanges();
    const press = (): boolean => !fireEvent.mouseDown(text);
    expect(press()).toBe(false);
    const range = document.createRange();
    range.setStart(text.firstChild!, 0);
    range.setEnd(text.firstChild!, 5);
    selection.addRange(range);
    await act(async () => {
      fireEvent.click(text);
    });
    expect(String(selection)).toBe('Check');
    expect(view.getAllByTestId('review-card')[0]!.hasAttribute('data-active')).toBe(false);

    expect(press()).toBe(false);
    await act(async () => {
      fireEvent.click(text);
    });
    expect(view.getAllByTestId('review-card')[0]!.hasAttribute('data-active')).toBe(true);
    selection.removeAllRanges();
  });
});
