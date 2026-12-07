// A face declares a script when its GSUB script list names it. A math face maps the basic
// Arabic letters but declares no Arabic lookups, so it cannot join them (#2635).
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { faceBytesDeclareScript } from '../font-script-support.ts';

const asset = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../../fonts/assets/${name}`, import.meta.url)));

test('an Arabic face declares Arabic, and a math face does not', () => {
  const arabic = faceBytesDeclareScript(asset('NotoSansArabic-Regular.ttf'), 0);
  const math = faceBytesDeclareScript(asset('NotoSansMath-Regular.ttf'), 0);
  expect(arabic('Arab')).toBe(true);
  expect(math('Arab')).toBe(false);
});

test('malformed bytes declare nothing', () => {
  expect(faceBytesDeclareScript(new Uint8Array([0, 1, 2, 3]), 0)('Arab')).toBe(false);
});
