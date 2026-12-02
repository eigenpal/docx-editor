// The cost of one equation at the node limit of `DEFAULT_OMML_LIMITS`. A file chooses what the
// equation holds, so the limit must stay cheap for the largest matrix it admits and for the
// structure that costs the most per node. The budgets are wide for slow machines; local runs
// take tens of milliseconds.

import { expect, test } from 'bun:test';
import {
  DEFAULT_OMML_LIMITS,
  OFFICE_MATH_NAMESPACE_URI,
  WML_NAMESPACE_URI,
  readOoxmlPart,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';

const PROPERTIES = '<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/><w:i/></w:rPr>';

function load(math: string): OoxmlPart {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:m="${OFFICE_MATH_NAMESPACE_URI}">` +
      `<w:body><w:p><m:oMath>${math}</m:oMath></w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

/** Lay the equation out twice, and return its geometry kind and the slower time. */
function measure(math: string): { kind: string | undefined; elapsedMs: number } {
  let elapsedMs = 0;
  let kind: string | undefined;
  for (let pass = 0; pass < 2; pass += 1) {
    const part = load(math);
    const start = performance.now();
    const layout = layoutSemanticDocument(part, 1, { measurer: createFixedMeasurer(6, 14) });
    const span = linesOf(layout)
      .flatMap((line) => line.spans)
      .find((candidate) => candidate.equation);
    elapsedMs = Math.max(elapsedMs, performance.now() - start);
    kind = span?.equation?.geometry.kind;
  }
  return { kind, elapsedMs };
}

test('the node limit admits a 16 by 16 matrix of styled runs and keeps its layout cheap', () => {
  expect(DEFAULT_OMML_LIMITS.maxNodes).toBe(2048);
  const control = `<m:ctrlPr>${PROPERTIES}</m:ctrlPr>`;
  const rows = Array.from(
    { length: 16 },
    () => '<m:mr>' + `<m:e><m:r>${PROPERTIES}<m:t>a</m:t></m:r></m:e>`.repeat(16) + '</m:mr>'
  ).join('');
  const math = `<m:d><m:dPr>${control}</m:dPr><m:e><m:m><m:mPr>${control}</m:mPr>${rows}</m:m></m:e></m:d>`;
  const { kind, elapsedMs } = measure(math);
  expect(kind).toBe('delimiter');
  expect(elapsedMs).toBeLessThan(1_000);
});

test('the most structures that fit the node limit keep their layout cheap', () => {
  // Three nodes each: about 680 fractions, the most structures that one equation admits.
  const count = Math.floor((DEFAULT_OMML_LIMITS.maxNodes - 1) / 3);
  const { kind, elapsedMs } = measure('<m:f><m:num/><m:den/></m:f>'.repeat(count));
  expect(kind).not.toBe('fallback');
  expect(elapsedMs).toBeLessThan(1_000);
});
