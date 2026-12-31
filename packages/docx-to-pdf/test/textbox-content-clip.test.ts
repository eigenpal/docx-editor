/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The clip of a text box's content. The anchor of the text (`wps:bodyPr/@anchor`,
// CT_TextBodyProperties, ECMA-376 Part 1, 21.1.2.1.1) can leave room above the lines, which an
// inline picture that rises over its line shows in.
import { expect, test } from 'bun:test';
import type { TextboxStoryLayout } from '@docx-editor.dev/core/layout';
import { textContentClip } from '../src/group-text.ts';

const story = (contentRise?: number) =>
  ({
    contentOffset: { x: 7, y: 40 },
    contentWidth: 100,
    contentHeight: 60,
    ...(contentRise === undefined ? {} : { contentRise }),
  }) as unknown as TextboxStoryLayout;

test('the clip is the content box', () => {
  expect(textContentClip(story(), 10, 20)).toEqual({ x: 17, y: 60, width: 100, height: 60 });
});

test('the clip opens above the box by the rise of its pictures', () => {
  expect(textContentClip(story(20), 10, 20)).toEqual({ x: 17, y: 40, width: 100, height: 80 });
});
