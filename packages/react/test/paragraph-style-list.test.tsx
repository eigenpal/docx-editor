// The style list leaves out hidden and semi-hidden styles that the selection does not
// use (`w:hidden`, §17.7.4.4; `w:semiHidden`, §17.7.4.16). Quick styles come first (#2638).

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, expect, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import { zipSync, strToU8 } from 'fflate';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { useParagraphStyle } from '../src/editor/toolbar/ParagraphStyle.tsx';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const STYLES_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';

const style = (id: string, name: string, extra = '', attrs = '') =>
  `<w:style w:type="paragraph"${attrs} w:styleId="${id}"><w:name w:val="${name}"/>${extra}</w:style>`;

function source(bodyStyle: string | null): Uint8Array {
  const pPr = bodyStyle ? `<w:pPr><w:pStyle w:val="${bodyStyle}"/></w:pPr>` : '';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdStyles" Type="${STYLES_REL}" Target="styles.xml"/></Relationships>`
    ),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}">` +
        style('FootnoteText', 'footnote text', '<w:semiHidden/><w:unhideWhenUsed/>') +
        style('Internal', 'Internal', '<w:hidden/>') +
        style('Plain', 'Plain') +
        style('SubHead', 'Sub Head', '<w:uiPriority w:val="2"/><w:qFormat/>') +
        style('Normal', 'Normal', '<w:qFormat/>', ' w:default="1"') +
        '</w:styles>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:p>${pPr}<w:r><w:t>hello</w:t></w:r></w:p></w:body></w:document>`
    ),
  });
}

function Probe() {
  const { options } = useParagraphStyle();
  return <output data-testid="ids">{options.map((option) => option.styleId).join(',')}</output>;
}

async function listed(bodyStyle: string | null): Promise<string> {
  const view = render(
    <DocxEditorRoot document={source(bodyStyle)}>
      <Probe />
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  return view.getByTestId('ids').textContent ?? '';
}

afterEach(cleanup);

test('quick styles come first, and hidden and unused semi-hidden styles are left out', async () => {
  expect(await listed(null)).toBe('Normal,SubHead,Plain');
});

test('a semi-hidden style is listed while the selection uses it', async () => {
  expect(await listed('FootnoteText')).toBe('Normal,SubHead,Plain,FootnoteText');
});

test('a hidden style is listed while the selection uses it', async () => {
  expect(await listed('Internal')).toBe('Normal,SubHead,Plain,Internal');
});
