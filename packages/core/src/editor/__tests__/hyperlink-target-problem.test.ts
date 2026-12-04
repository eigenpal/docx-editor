// Why a link target cannot be written (`hyperlink`, ECMA-376 Part 1 §17.16.22, `CT_Hyperlink`).
// Link chrome shows the reason; `can` and `exec` refuse the same targets.

import { describe, expect, test } from 'bun:test';
import { hyperlinkTargetProblem } from '../hyperlink-target-problem.ts';
import { classifyCommand } from '../docx-editor-support.ts';

describe('hyperlinkTargetProblem', () => {
  test.each([
    ['', 'missing'],
    ['#', 'bookmarkName'],
    [`#${'a'.repeat(5000)}`, 'bookmarkName'],
    ['#bad\u0001name', 'bookmarkName'],
    ['javascript:alert(1)', 'address'],
    ['/relative/page', 'address'],
    ['example.com', 'address'],
    ['https://example.com/\u0001', 'address'],
  ] as const)('%j is refused as %s', (target, problem) => {
    expect(hyperlinkTargetProblem(target)).toBe(problem);
  });

  test.each(['#Bookmark1', 'https://example.com/a', 'mailto:a@example.com', 'tel:+15550100'])(
    '%j can be written',
    (target) => {
      expect(hyperlinkTargetProblem(target)).toBeNull();
    }
  );

  test('agrees with the insertHyperlink command check', () => {
    for (const href of [
      '#',
      'javascript:alert(1)',
      '/relative',
      '#Bookmark1',
      'https://a.example',
    ]) {
      const support = classifyCommand({ type: 'insertHyperlink', href });
      expect(support.supported).toBe(hyperlinkTargetProblem(href) === null);
    }
  });
});
