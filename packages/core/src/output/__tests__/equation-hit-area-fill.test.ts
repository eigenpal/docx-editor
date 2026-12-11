// An equation host spans its painted box, which can be taller than the line. Every background
// of the equation run fills its hit area instead, which spans the line extent.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { paintAutomaticGapFill } from '../semantic-paint-automatic-gap.ts';

function equationHost(fill: string): HTMLElement {
  const host = document.createElement('span');
  host.className = 'layout-run docx-equation';
  const hit = document.createElement('span');
  hit.className = 'docx-equation-hit';
  hit.style.backgroundColor = fill;
  host.append(hit);
  return host;
}

function shadowOffsets(element: HTMLElement): number[] {
  return [...element.style.boxShadow.matchAll(/(-?[\d.]+)px 0(?:px)? 0(?:px)? 0(?:px)?/g)].map(
    (match) => Number(match[1])
  );
}

test('an automatic gap fill runs on under an equation whose hit area is opaque', () => {
  const run = document.createElement('span');
  run.style.backgroundColor = '#ffff00';
  const finish = paintAutomaticGapFill(run, 4, 10, 1)!;
  finish(equationHost('#ffff00'));
  // The copy shifted by the gap overlaps the opaque equation by the seam overlap.
  expect(Math.max(...shadowOffsets(run))).toBeCloseTo(4.5, 5);

  const plain = document.createElement('span');
  plain.style.backgroundColor = '#ffff00';
  paintAutomaticGapFill(plain, 4, 10, 1)!(equationHost(''));
  expect(Math.max(...shadowOffsets(plain))).toBeCloseTo(4, 5);
});

test('a tracked format wash fills the hit area of an equation, not its host', () => {
  const css = readFileSync(resolve(import.meta.dir, '../../styles/editor.css'), 'utf8');
  expect(css).toMatch(
    /\.docx-equation\.docx-revision-format\s*\{\s*background-color:\s*transparent;/
  );
  expect(css).toMatch(
    /\.docx-equation\.docx-revision-format > \.docx-equation-hit\s*\{\s*background-color:\s*var\(--doc-revision-format-wash\);/
  );
});
