// The page colour of the document: `w:background` (CT_Background, ECMA-376 Part 1 §17.2.1),
// shown when `w:displayBackgroundShape` (CT_OnOff, §17.15.1.26) is on.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer } from '../../layout/index.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { documentPageColor } from '../surface-page-background.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const SHOW = '<w:displayBackgroundShape/>';

function root(xml: string, name: string) {
  const parsed = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

const THEME: ReadonlyMap<string, string> = new Map([['accent1', '4472C4']]);

function colorOf(background: string, settings = SHOW): string | null {
  const part = root(
    `<w:document xmlns:w="${W}" xmlns:x="urn:other">${background}<w:body><w:p/></w:body></w:document>`,
    '/word/document.xml'
  );
  const settingsPart = root(
    `<w:settings xmlns:w="${W}">${settings}</w:settings>`,
    '/word/settings.xml'
  );
  return documentPageColor(part, settingsPart.root, (token) => THEME.get(token) ?? null);
}

describe('the page colour of a document', () => {
  test('is the hex colour when the document asks to show it', () => {
    expect(colorOf('<w:background w:color="1F3864"/>')).toBe('1F3864');
    expect(
      colorOf('<w:background w:color="1F3864"/>', '<w:displayBackgroundShape w:val="1"/>')
    ).toBe('1F3864');
  });

  test('is none when the setting is absent or off', () => {
    expect(colorOf('<w:background w:color="1F3864"/>', '')).toBeNull();
    for (const value of ['0', 'false', 'off']) {
      expect(
        colorOf('<w:background w:color="1F3864"/>', `<w:displayBackgroundShape w:val="${value}"/>`)
      ).toBeNull();
    }
  });

  test('is none without a background, with an automatic colour, or with no colour', () => {
    expect(colorOf('')).toBeNull();
    expect(colorOf('<w:background w:color="auto"/>')).toBeNull();
    expect(colorOf('<w:background/>')).toBeNull();
    expect(colorOf('<x:background w:color="1F3864"/>')).toBeNull();
  });

  test('is the theme colour, before a hex colour beside it', () => {
    expect(colorOf('<w:background w:themeColor="accent1"/>')).toBe('4472C4');
    expect(colorOf('<w:background w:color="ABCDEF" w:themeColor="accent1"/>')).toBe('4472C4');
    expect(colorOf('<w:background w:color="ABCDEF" w:themeColor="accent2"/>')).toBe('ABCDEF');
    expect(colorOf('<w:background w:themeColor="accent2"/>')).toBeNull();
    // A tint or shade is the share of the theme colour that stays.
    expect(colorOf('<w:background w:themeColor="accent1" w:themeTint="33"/>')).toBe('DAE3F3');
    expect(colorOf('<w:background w:themeColor="accent1" w:themeShade="80"/>')).toBe('223962');
  });

  test('refuses a value that is not a colour', () => {
    for (const value of ['red', '#1F3864', '1F3864;x:url(//e)', '1F386', '__proto__']) {
      expect(colorOf(`<w:background w:color="${value}"/>`)).toBeNull();
    }
    for (const slot of ['__proto__', 'constructor', 'nope']) {
      expect(colorOf(`<w:background w:themeColor="${slot}"/>`)).toBeNull();
    }
  });
});

function docx(background: string, settings: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${MAIN}.document.main+xml"/>` +
        `<Override PartName="/word/settings.xml" ContentType="${MAIN}.settings+xml"/>` +
        '<Override PartName="/word/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId2" Type="${R}/settings" Target="settings.xml"/>` +
        `<Relationship Id="rId3" Type="${R}/theme" Target="theme/theme1.xml"/></Relationships>`
    ),
    'word/theme/theme1.xml': strToU8(
      `<a:theme xmlns:a="${A}" name="T"><a:themeElements><a:clrScheme name="T">` +
        '<a:dk1><a:srgbClr val="101820"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>' +
        '</a:clrScheme></a:themeElements></a:theme>'
    ),
    'word/settings.xml': strToU8(`<w:settings xmlns:w="${W}">${settings}</w:settings>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}">${background}<w:body><w:p><w:r><w:t>One</w:t></w:r></w:p>` +
        '<w:p><w:r><w:br w:type="page"/><w:t>Two</w:t></w:r></w:p><w:sectPr/></w:body></w:document>'
    ),
  });
}

const mounted: PaginatedSurface[] = [];
afterEach(() => {
  for (const surface of mounted.splice(0)) surface.destroy();
  document.body.replaceChildren();
});

function mount(bytes: Uint8Array) {
  const container = document.createElement('div');
  document.body.append(container);
  const result = mountPaginatedSurface(container, bytes, {
    scale: 1,
    measurer: createFixedMeasurer(6, 14),
  });
  if (!result.ok) throw new Error(result.reason);
  mounted.push(result.surface);
  const filled = container.matches('[data-docx-page-fill]')
    ? container
    : container.querySelector<HTMLElement>('[data-docx-page-fill]');
  return { container, filled, surface: result.surface };
}

describe('the editor', () => {
  test('puts the colour above every page', () => {
    const { container, filled, surface } = mount(docx('<w:background w:color="1f3864"/>', SHOW));
    expect(surface.layout().pages).toHaveLength(2);
    expect(filled?.dataset.docxPageFill).toBe('dark');
    expect(filled?.style.getPropertyValue('--docx-page-fill')).toBe('#1F3864');
    const pages = [...container.querySelectorAll('.docx-page')];
    expect(pages.length).toBeGreaterThan(0);
    for (const page of pages) expect(filled!.contains(page)).toBe(true);
  });

  test('reads the theme of the file through its colour mapping', () => {
    const fill = (settings: string) =>
      mount(
        docx('<w:background w:color="ABCDEF" w:themeColor="background1"/>', settings)
      ).filled?.style.getPropertyValue('--docx-page-fill');
    // White is the paper, so it draws no fill of its own.
    expect(fill(SHOW)).toBeUndefined();
    expect(fill(`${SHOW}<w:clrSchemeMapping w:bg1="dark1" w:t1="light1"/>`)).toBe('#101820');
  });

  test('leaves the pages plain when the document does not ask to show it', () => {
    expect(mount(docx('<w:background w:color="1F3864"/>', '')).filled).toBeNull();
    expect(mount(docx('', SHOW)).filled).toBeNull();
  });

  test('keeps the markup when an edited document is saved', () => {
    const { surface } = mount(docx('<w:background w:color="1F3864"/>', SHOW));
    surface.type('X');
    const saved = unzipSync(surface.session.save());
    expect(strFromU8(saved['word/document.xml']!)).toMatch(/<w:background w:color="1F3864"/);
    expect(strFromU8(saved['word/document.xml']!)).toContain('X');
    expect(strFromU8(saved['word/settings.xml']!)).toContain('displayBackgroundShape');
  });
});

describe('the stylesheet', () => {
  const css = readFileSync(new URL('../../styles/editor.css', import.meta.url), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    ''
  );
  const body = (selector: string) => {
    const at = css.indexOf(`\n${selector} {`);
    expect(at).toBeGreaterThan(-1);
    return css.slice(at, css.indexOf('}', at));
  };

  test('draws the sheet in the colour, with a separate one for the dark theme', () => {
    expect(body('.docx-pages[data-docx-page-fill]')).toContain(
      '--doc-page-bg-rendered: var(--docx-page-fill);'
    );
    expect(body('.docx-editor.dark .docx-pages[data-docx-page-fill]')).toContain(
      '--doc-page-bg-rendered: var(--docx-page-fill-dark);'
    );
    expect(body(".docx-pages[data-docx-page-fill='dark']")).toContain('--doc-page-text: #ffffff;');
  });

  test('prints black automatic text on white paper', () => {
    expect(css).toMatch(
      /@media print \{[^@]*\.docx-pages\[data-docx-page-fill\] \{\s*--doc-page-text: #000000 !important;/
    );
  });
});
