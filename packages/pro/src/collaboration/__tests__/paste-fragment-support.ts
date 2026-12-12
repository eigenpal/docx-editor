/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// HTML of pasted lines in the shapes a paste can take: paragraphs, list items, and a table at
// the end or in the middle. The fuzzers draw a shape, so the text after the caret goes into
// the last pasted paragraph or into a paragraph of its own.

export const FRAGMENT_SHAPES = [
  'paragraphs',
  'bullets',
  'numbers',
  'table at the end',
  'table in the middle',
] as const;

export type FragmentShape = (typeof FRAGMENT_SHAPES)[number];

const rows = (lines: readonly string[]) =>
  `<table>${lines.map((line) => `<tr><td>${line}</td></tr>`).join('')}</table>`;

/** The HTML that pastes `lines` as `shape`. */
export function fragmentHtml(lines: readonly string[], shape: FragmentShape): string {
  const items = (tag: string) =>
    `<${tag}>${lines.map((line) => `<li>${line}</li>`).join('')}</${tag}>`;
  switch (shape) {
    case 'paragraphs':
      return lines.map((line) => `<p>${line}</p>`).join('');
    case 'bullets':
      return items('ul');
    case 'numbers':
      return items('ol');
    case 'table at the end':
      return `<p>${lines[0]}</p>${rows(lines.slice(1))}`;
    case 'table in the middle':
      return lines.length < 3
        ? `<p>${lines[0]}</p>${rows(lines.slice(1))}`
        : `<p>${lines[0]}</p>${rows(lines.slice(1, -1))}<p>${lines[lines.length - 1]}</p>`;
  }
}
