// The clip of a text box's content container. The anchor of the text (`wps:bodyPr/@anchor`,
// CT_TextBodyProperties, ECMA-376 Part 1, 21.1.2.1.1) can leave room above the lines, which an
// inline picture that rises over its line shows in.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { clipTextboxContent } from '../semantic-paint-textbox-clip.ts';

test('a box whose pictures stay inside it hides what goes past it', () => {
  const content = document.createElement('div');
  clipTextboxContent(content, {}, 2);
  expect(content.style.overflow).toBe('hidden');
  expect(content.style.clipPath).toBe('');
});

test('a box with a picture above its lines opens its clip by that rise, in pixels', () => {
  const content = document.createElement('div');
  clipTextboxContent(content, { contentRise: 20 }, 1.5);
  expect(content.style.overflow).toBe('');
  expect(content.style.clipPath).toBe('inset(-30px 0px 0px 0px)');
});
