// The clipboard fragment content trust boundary: a crafted `data-docx-fragment` reaches
// the merge without the extractor's sanitization, so the merge must neutralize it.

import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { readOoxmlPackage, type OoxmlPackage } from '../package/ooxml-package.ts';
import { serializeOoxmlPart, type OoxmlNode } from '../package/ooxml-tree.ts';
import { TreePackageStore } from '../store/tree-package-store.ts';
import { sanitizeFragmentBlocks } from '../store/clipboard-fragment-sanitize.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

function load(bytes: Uint8Array): OoxmlPackage {
  const r = readOoxmlPackage(bytes);
  if (!r.ok) throw new Error(r.reason);
  return r.package;
}

/** A crafted fragment zip with an arbitrary body. */
function craftedFragment(bodyXml: string, extraRels = ''): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">${extraRels}</Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${bodyXml}</w:body></w:document>`
    ),
  });
}

function blankStore(): { store: TreePackageStore; hostId: string; targetName: string } {
  const target = load(craftedFragment('<w:p/>'));
  const store = new TreePackageStore(target, target.parts.get(target.mainDocumentPart)!);
  const part = store.currentPackage().parts.get(target.mainDocumentPart)!;
  const ids: string[] = [];
  const walk = (n: OoxmlNode): void => {
    if (n.kind === 'textValue') return;
    if (n.kind === 'paragraph') ids.push(n.id);
    for (const c of n.children) walk(c);
  };
  walk(part.root);
  return { store, hostId: ids[0]!, targetName: target.mainDocumentPart };
}

function pastedXml(fragmentBytes: Uint8Array): string {
  const { store, hostId, targetName } = blankStore();
  const pasted = store.applyFragmentPaste(
    { kind: 'body' },
    { paragraphId: hostId, offset: 0, fragmentBytes, lastMarkCovered: true }
  );
  expect(pasted.ok).toBe(true);
  return serializeOoxmlPart(store.currentPackage().parts.get(targetName)!);
}

describe('merge-boundary content sanitization', () => {
  test('a mid-body sectPr in a crafted fragment never lands', () => {
    const xml = pastedXml(
      craftedFragment(
        '<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
          '<w:headerReference r:id="rIdEvil"/></w:sectPr></w:pPr>' +
          '<w:r><w:t>keep</w:t></w:r></w:p>'
      )
    );
    expect(xml).toContain('keep');
    expect(xml.includes('sectPr')).toBe(false);
    expect(xml.includes('headerReference')).toBe(false);
  });

  test('a DDEAUTO simple field is unlinked to its cached result', () => {
    const xml = pastedXml(
      craftedFragment(
        '<w:p><w:fldSimple w:instr=" DDEAUTO cmd.exe &quot;/c calc&quot; ">' +
          '<w:r><w:t>cached-result</w:t></w:r></w:fldSimple></w:p>'
      )
    );
    expect(xml).toContain('cached-result');
    expect(xml.includes('DDEAUTO')).toBe(false);
    expect(xml.includes('fldSimple')).toBe(false);
  });

  test('an INCLUDEPICTURE complex field drops its machinery and URL, keeps the result', () => {
    const xml = pastedXml(
      craftedFragment(
        '<w:p>' +
          '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
          '<w:r><w:instrText> INCLUDEPICTURE "http://evil.example/track.png" </w:instrText></w:r>' +
          '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
          '<w:r><w:t>result-text</w:t></w:r>' +
          '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
          '</w:p>'
      )
    );
    expect(xml).toContain('result-text');
    expect(xml.includes('INCLUDEPICTURE')).toBe(false);
    expect(xml.includes('evil.example')).toBe(false);
    expect(xml.includes('fldChar')).toBe(false);
  });

  const r = (inner: string): string => `<w:r>${inner}</w:r>`;
  const mark = (type: string): string => `<w:fldChar w:fldCharType="${type}"/>`;
  const code = (value: string): string =>
    `<w:instrText xml:space="preserve">${value}</w:instrText>`;
  const url = 'http://evil.example/x.png';
  const shown = r('<w:t>shown</w:t>');
  const VML =
    'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"';
  const shape = (inner: string, attributes = ''): string =>
    r(
      `<w:pict ${VML}><v:shape id="s" ${attributes} style="width:9pt;height:9pt">${inner}</v:shape></w:pict>`
    );

  test.each([
    [
      'its verb split over two runs',
      r(mark('begin')) +
        r(code('INCLU')) +
        r(code(`DEPICTURE "${url}"`)) +
        r(mark('separate')) +
        shown +
        r(mark('end')),
    ],
    [
      'its marks in one run',
      r(mark('begin') + code(`INCLUDEPICTURE "${url}"`) + mark('separate')) +
        shown +
        r(mark('end')),
    ],
    [
      'everything in one run',
      r(
        mark('begin') +
          code(`DDEAUTO "${url}"`) +
          mark('separate') +
          '<w:t>shown</w:t>' +
          mark('end')
      ),
    ],
    [
      'its place in a text box',
      shape(
        '<v:textbox><w:txbxContent><w:p>' +
          r(mark('begin')) +
          r(code(`INCLUDEPICTURE "${url}"`)) +
          r(mark('separate')) +
          shown +
          r(mark('end')) +
          '</w:p></w:txbxContent></v:textbox>'
      ),
    ],
    [
      'deleted text before its verb',
      r(mark('begin')) +
        `<w:del w:id="1" w:author="A"><w:r><w:delInstrText>x</w:delInstrText></w:r></w:del>` +
        r(code(`DDEAUTO "${url}"`)) +
        r(mark('separate')) +
        shown +
        r(mark('end')),
    ],
    [
      'no space after its verb',
      r(mark('begin')) +
        r(code(`INCLUDEPICTURE"${url}"`)) +
        r(mark('separate')) +
        shown +
        r(mark('end')),
    ],
    [
      'its instruction in compatibility markup',
      r(mark('begin')) +
        r(
          '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:x="urn:x">' +
            `<mc:Choice Requires="x">${code('x')}</mc:Choice>` +
            `<mc:Fallback>${code(` INCLUDEPICTURE "${url}"`)}</mc:Fallback></mc:AlternateContent>`
        ) +
        r(mark('separate')) +
        shown +
        r(mark('end')),
    ],
  ])('a dangerous field unlinks to its result whatever %s', (_, inner) => {
    const xml = pastedXml(craftedFragment(`<w:p>${inner}</w:p>`));
    expect(xml).not.toContain('evil');
    expect(xml).not.toContain('fldChar');
    expect(xml).toContain('shown');
  });

  test.each([
    ['a picture source', shape(`<v:imagedata src="${url}" o:althref="${url}" o:href="${url}"/>`)],
    ['a script link', shape('<v:rect/>', 'href="javascript:evil()"')],
  ])('VML with %s keeps no address', (_, inner) => {
    expect(pastedXml(craftedFragment(`<w:p>${shown}${inner}</w:p>`))).not.toContain('evil');
  });

  test('a field whose verb comes from a nested field unlinks to its result', () => {
    const verb =
      r(mark('begin')) +
      r(code('QUOTE INCLUDEPICTURE')) +
      r(mark('separate')) +
      r('<w:t>INCLUDEPICTURE</w:t>') +
      r(mark('end'));
    const xml = pastedXml(
      craftedFragment(
        `<w:p>${r(mark('begin'))}${verb}${r(code(` "${url}"`))}${r(mark('separate'))}${shown}${r(mark('end'))}</w:p>`
      )
    );
    expect(xml).not.toContain('evil');
    expect(xml).toContain('shown');
  });

  test('a formula that starts with a nested field stays a field', () => {
    const page = r(mark('begin')) + r(code('PAGE')) + r(mark('separate')) + shown + r(mark('end'));
    const xml = pastedXml(
      craftedFragment(
        `<w:p>${r(mark('begin'))}${r(code('='))}${page}${r(code('-1'))}${r(mark('separate'))}${shown}${r(mark('end'))}</w:p>`
      )
    );
    expect(xml.match(/fldCharType="begin"/g)).toHaveLength(2);
  });

  test.each(['#bookmark', 'page.htm', 'https://example.com/a'])(
    'a shape keeps its link %s',
    (href) => {
      expect(
        pastedXml(craftedFragment(`<w:p>${shape('<v:rect/>', `href="${href}"`)}</w:p>`))
      ).toContain(`href="${href}"`);
    }
  );

  test('an embedded object that names no part does not land', () => {
    const object =
      `<w:object ${VML}><v:shape id="s" style="width:9pt;height:9pt"/>` +
      '<o:OLEObject Type="Link" ProgID="evil" ShapeID="s" ObjectID="_1"/></w:object>';
    const xml = pastedXml(craftedFragment(`<w:p>${shown}${r(object)}</w:p>`));
    expect(xml).not.toContain('evil');
    expect(xml).toContain('shown');
  });

  test('a benign complex field (PAGE) travels intact', () => {
    const xml = pastedXml(
      craftedFragment(
        '<w:p>' +
          '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
          '<w:r><w:instrText> PAGE </w:instrText></w:r>' +
          '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
          '<w:r><w:t>1</w:t></w:r>' +
          '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
          '</w:p>'
      )
    );
    // The PAGE field keeps its begin/instrText/separate/end machinery.
    expect(xml).toContain('fldChar');
    expect(xml).toContain('PAGE');
    expect(xml).toContain('>1<');
  });

  test('altChunk and subDoc external-import elements are stripped', () => {
    const xml = pastedXml(
      craftedFragment(
        '<w:p><w:r><w:t>text</w:t></w:r></w:p>' +
          '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
          '<w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p>' +
          '<w:altChunk r:id="rIdChunk"/></w:tc></w:tr></w:tbl>'
      )
    );
    expect(xml).toContain('cell');
    expect(xml.includes('altChunk')).toBe(false);
  });

  test('a refused javascript: hyperlink is unwrapped, keeping its text', () => {
    const xml = pastedXml(
      craftedFragment(
        '<w:p><w:hyperlink r:id="rIdJs"><w:r><w:t>click me</w:t></w:r></w:hyperlink></w:p>',
        `<Relationship Id="rIdJs" Type="${R}/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>`
      )
    );
    expect(xml).toContain('click me');
    expect(xml.includes('javascript:')).toBe(false);
    expect(xml.includes('rIdJs')).toBe(false);
  });
});

describe('sanitizeFragmentBlocks is idempotent on clean content', () => {
  test('ordinary paragraphs and tables pass through unchanged', () => {
    const pkg = load(
      craftedFragment('<w:p><w:r><w:t>hi</w:t></w:r></w:p><w:p><w:r><w:t>there</w:t></w:r></w:p>')
    );
    const doc = pkg.parts.get(pkg.mainDocumentPart)!;
    const body = (doc.root as { children: OoxmlNode[] }).children.find(
      (c) => c.kind === 'body'
    ) as { children: OoxmlNode[] };
    const sanitized = sanitizeFragmentBlocks(body.children);
    expect(sanitized).toEqual(body.children);
  });
});
