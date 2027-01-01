import { expect, test } from 'bun:test';
import { createFixedMeasurer } from '@docx-editor.dev/core/layout';
import {
  directions,
  marker,
  chunk,
  importPackage,
  start,
} from '../../core/src/layout/__tests__/document-import-fixtures.ts';
import { exportMarkdown } from '../src/index.ts';
import { imageDocx, picture, R } from './media-fixture.ts';

const options = { measurer: createFixedMeasurer() };

test('include preview text once and retain an escaped inline XML omission notice', async () => {
  const { markdown } = await exportMarkdown(directions(), options);
  expect(markdown.replaceAll('\\', '')).toBe('Begin\n\nCross the bridge.\n\nUp[XML]hill');
  expect(markdown).not.toContain('Map');
});

test('identify an unresolved import without allowing its target to become a link', async () => {
  const bytes = importPackage(start + chunk() + start, {
    data: directions(),
    target: 'https://example.org/steps',
    external: true,
  });
  const { markdown } = await exportMarkdown(bytes, options);
  expect(markdown.replaceAll('\\', '')).toBe('Begin\n\n[altChunk]\n\nBegin');
  expect(markdown).not.toContain('https://');
});

test('retain imported paragraph boundaries without adding breaks at wrapped lines', async () => {
  const text = 'Return to the bridge. '.repeat(7).trim();
  const data = importPackage(start.replace('Begin', text) + start);
  const result = await exportMarkdown(importPackage(start + chunk() + start, { data }), options);
  expect(result.markdown.replaceAll('\\', '')).toBe('Begin\n\n' + text + '\n\nBegin\n\nBegin');
});

test('retain the position of a zero-width XML notice immediately beside a picture', async () => {
  for (const anchored of [false, true]) {
    const bytes = imageDocx(
      '<w:p xmlns:r="' +
        R +
        '"><w:r>' +
        marker +
        picture(1, anchored) +
        marker +
        '<w:t>End</w:t></w:r></w:p>'
    );
    const result = await exportMarkdown(bytes, { ...options, images: true });
    const pictureText = '![Picture](' + result.media[0]!.path + ')';
    for (const text of [result.markdown, result.pages[0]!.markdown])
      expect(text.replaceAll('\\', '')).toBe('[XML]' + pictureText + '[XML]End');
  }
});

test('retain reading order for positional tabs, XML notices and a picture at one offset', async () => {
  const tab = '<w:ptab w:alignment="center" w:relativeTo="margin" w:leader="none"/>';
  for (const anchored of [false, true]) {
    const body =
      '<w:p xmlns:r="' +
      R +
      '"><w:r><w:t>Up</w:t>' +
      tab +
      marker +
      picture(1, anchored) +
      '<w:t>hill</w:t></w:r></w:p>';
    const result = await exportMarkdown(imageDocx(body), { ...options, images: true });
    const pictureText = '![Picture](' + result.media[0]!.path + ')';
    expect(result.markdown.replaceAll('\\', '')).toBe('Up [XML]' + pictureText + 'hill');
  }
});
