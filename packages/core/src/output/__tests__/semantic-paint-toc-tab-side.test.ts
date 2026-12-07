// Where the label tab of a table of contents (TOC field, ECMA-376 Part 1, 17.16.5.68) goes:
// above the region, or beside the page when content or a deep header (17.10.4) is above it.

import { expect, test } from 'bun:test';
import type { PageRecord } from '@docx-editor.dev/core/layout';
import { tocTabOutside } from '../semantic-paint-toc-tab-side.ts';

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const line = (y: number) => ({ box: box(0, y, 468, 14), segments: [] });
const paragraph = (y: number) => ({
  kind: 'paragraph',
  box: box(0, y, 468, 14),
  lines: [line(y)],
  props: [],
});

/** A page at y 816 with its content box 72 points down, and a header that ends at `headerBottom`. */
function page(headerBottom: number | null, fragments = [paragraph(0)]): PageRecord {
  const header =
    headerBottom === null
      ? undefined
      : {
          kind: 'header',
          box: box(72, 852, 468, headerBottom - 852),
          fragments: [{ kind: 'paragraph', box: box(0, 0, 468, headerBottom - 852) }],
        };
  return {
    box: box(0, 816, 612, 792),
    contentBox: box(72, 888, 468, 655),
    fragments,
    header,
  } as unknown as PageRecord;
}

const REGION = { x: 0, y: 0, width: 468 };

test('at the top of the text column with a short header, the tab stays above the region', () => {
  expect(tocTabOutside(page(864), REGION, 16)).toBeNull();
  expect(tocTabOutside(page(null), REGION, 16)).toBeNull();
});

test('a header that reaches into the space above the region moves the tab beside the page', () => {
  expect(tocTabOutside(page(883), REGION, 16)).toEqual({ side: 'left', lineMiddle: 7 });
});

test('a deep header does not count when the tab height is unknown', () => {
  expect(tocTabOutside(page(883), REGION)).toBeNull();
});
