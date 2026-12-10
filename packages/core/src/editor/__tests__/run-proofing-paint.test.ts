// The run's proofing settings reach the painted spans: `w:lang` (ECMA-376 Part 1, 17.3.2.20,
// `CT_Language`) as `lang`, by the script of the span's text, and `w:noProof` (17.3.2.21,
// `CT_OnOff`) as `spellcheck="false"`. Both come through the style cascade.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { resolveRunStyle } from '../../layout/run-style.ts';
import { spanLanguage } from '../../layout/script-itemization.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function docx(body: string, styles = ''): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdStyles" Type="${R}/styles" Target="styles.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
    'word/styles.xml': strToU8(`<w:styles xmlns:w="${W}">${styles}</w:styles>`),
  });
}

const run = (text: string, rPr = '') =>
  `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;

/** Each painted text span's text, `lang`, and `spellcheck` attribute. */
function paintedSpans(body: string, styles = '') {
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(container, docx(body, styles), { scale: 1 });
  if (!opened.ok) throw new Error(opened.reason);
  try {
    return [...container.querySelectorAll<HTMLElement>('.layout-run-text[data-start]')]
      .filter((span) => span.textContent!.trim().length > 0)
      .map((span) => ({
        text: span.textContent!.trim(),
        lang: span.getAttribute('lang'),
        spellcheck: span.getAttribute('spellcheck'),
      }));
  } finally {
    opened.surface.destroy();
    container.remove();
  }
}

describe('run proofing settings in paint', () => {
  test('w:lang/@w:val from the document defaults reaches every Latin span', () => {
    const styles =
      '<w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault></w:docDefaults>';
    const spans = paintedSpans(`<w:p>${run('colour')}</w:p>`, styles);
    expect(spans).toEqual([{ text: 'colour', lang: 'en-GB', spellcheck: null }]);
  });

  test('a direct w:lang overrides the default, and the script picks the attribute', () => {
    const styles =
      '<w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="en-US" w:bidi="he-IL" w:eastAsia="ja-JP"/></w:rPr></w:rPrDefault></w:docDefaults>';
    const spans = paintedSpans(
      `<w:p>${run('bonjour', '<w:lang w:val="fr-FR"/>')}${run(' שלום')}${run(' 日本語')}</w:p>`,
      styles
    );
    expect(spans.find((span) => span.text === 'bonjour')?.lang).toBe('fr-FR');
    expect(spans.find((span) => span.text === 'שלום')?.lang).toBe('he-IL');
    expect(spans.find((span) => span.text.includes('日本'))?.lang).toBe('ja-JP');
  });

  test('w:noProof marks the run, and w:val="0" at a later level turns it off', () => {
    const styles =
      '<w:style w:type="character" w:styleId="Code"><w:rPr><w:noProof/></w:rPr></w:style>';
    const spans = paintedSpans(
      `<w:p>${run('checked ')}${run('nochk', '<w:rStyle w:val="Code"/>')}${run(' again', '<w:rStyle w:val="Code"/><w:noProof w:val="0"/>')}</w:p>`,
      styles
    );
    expect(spans.find((span) => span.text === 'checked')?.spellcheck).toBeNull();
    expect(spans.find((span) => span.text === 'nochk')?.spellcheck).toBe('false');
    expect(spans.find((span) => span.text === 'again')?.spellcheck).toBeNull();
  });

  test('a value that is not a language tag is not painted', () => {
    const spans = paintedSpans(`<w:p>${run('text', '<w:lang w:val="en US&quot;x"/>')}</w:p>`);
    expect(spans[0]?.lang).toBeNull();
  });
});

describe('spanLanguage', () => {
  const style = resolveRunStyle([
    { localName: 'lang', attributes: { val: 'de-DE', eastAsia: 'zh-CN', bidi: 'ar-SA' } },
  ] as never);
  test('picks the tag by the script of the text', () => {
    expect(spanLanguage(style, undefined, 'Haus')).toBe('de-DE');
    expect(spanLanguage(style, 'eastAsia', '中文')).toBe('zh-CN');
    expect(spanLanguage(style, undefined, ' مرحبا')).toBe('ar-SA');
  });
  test('is undefined when the cascade sets no tag', () => {
    expect(spanLanguage(resolveRunStyle([]), undefined, 'Haus')).toBeUndefined();
  });
});
