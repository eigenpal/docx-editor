// N-ary limits in Markdown text. `m:subHide` (ISO/IEC 29500-1 22.1.2.113) and `m:supHide`
// (22.1.2.115) hide the place of a limit. Content in a hidden limit still draws, so the
// text keeps it; an empty hidden limit adds nothing.
import { expect, test } from 'bun:test';
import { openDocumentForExport } from '@docx-editor.dev/core/export';
import { exportMarkdownFrom } from '../src/index.ts';
import { docx } from './fixture.ts';

const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const a = '<m:r><m:t>a</m:t></m:r>';
const b = '<m:r><m:t>b</m:t></m:r>';
const nary = (properties: string, lower: string, upper: string) =>
  `<w:p><m:oMath xmlns:m="${M}"><m:nary><m:naryPr>${properties}</m:naryPr>` +
  `<m:sub>${lower}</m:sub><m:sup>${upper}</m:sup>` +
  '<m:e><m:r><m:t>y</m:t></m:r></m:e></m:nary></m:oMath></w:p>';

test('keeps the content of a hidden n-ary limit and drops an empty one', async () => {
  const opened = openDocumentForExport(
    docx(
      nary('<m:subHide/><m:supHide/>', a, b) +
        nary('<m:subHide/><m:supHide/>', '', '') +
        nary('<m:supHide m:val="1"/>', a, '')
    )
  );
  if (!opened.ok) throw new Error(opened.reason);
  try {
    const result = await exportMarkdownFrom(opened.session);
    expect(result.markdown).toBe('∫aby\n\n∫y\n\n∫ay');
  } finally {
    opened.session.dispose();
  }
});
