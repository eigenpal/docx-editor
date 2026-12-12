import { expect, test } from 'bun:test';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  WML_NAMESPACE_URI as W,
} from '../../store/package/ooxml-tree.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';

function part(name: string, content: string) {
  const xml = `<w:${name} xmlns:w="${W}">${content}</w:${name}>`;
  const read = readOoxmlPart(xml, {
    name: '/word/' + name + '.xml',
    contentType: 'application/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

const normal =
  '<w:style w:default="1" w:type="paragraph" w:styleId="Standard"><w:name w:val="Normal"/>' +
  '<w:pPr><w:spacing w:after="0" w:line="240"/></w:pPr>' +
  '<w:rPr><w:sz w:val="20"/></w:rPr></w:style>';
const derived =
  '<w:style w:type="paragraph" w:styleId="Derived"><w:name w:val="Derived"/>' +
  '<w:basedOn w:val="Standard"/><w:rPr><w:sz w:val="18"/></w:rPr></w:style>';

function settingsCascade(settings: string, style = normal) {
  const s = part('settings', settings);
  const styles = part(
    'styles',
    '<w:docDefaults><w:rPrDefault/><w:pPrDefault/></w:docDefaults>' + style + derived
  );
  const before = [serializeOoxmlPart(s), serializeOoxmlPart(styles)];
  const result = buildStyleCascadeTable(styles.root, undefined, s.root);
  expect([serializeOoxmlPart(s), serializeOoxmlPart(styles)]).toEqual(before);
  return result;
}

test('a linked default template supplies Normal by name and respects derived and direct properties', () => {
  const linked = settingsCascade('<w:linkStyles/>');
  const original = settingsCascade('');
  expect(linked.defaultParagraphStyleId).toBe('Standard');
  expect(linked.cacheToken).not.toBe(original.cacheToken);
  const document = part(
    'document',
    '<w:body>' +
      '<w:p><w:r><w:t>Default</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:pStyle w:val="Derived"/></w:pPr><w:r><w:t>Derived</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:spacing w:after="40"/></w:pPr><w:r><w:rPr><w:sz w:val="30"/></w:rPr><w:t>Direct</w:t></w:r></w:p>' +
      '</w:body>'
  );
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  const measurer = createFixedMeasurer(6, 12);
  for (const styleCascade of [original, linked, original]) {
    const options = { styleCascade, measurer };
    const layout = layoutSemanticDocument(document, 0, { ...options, cache, session });
    expect(layout.pages).toEqual(layoutSemanticDocument(document, 0, options).pages);
    const values = layout.pages[0]!.fragments.map((p) => {
      if (p.kind !== 'paragraph') throw new Error('Expected a paragraph');
      return [p.lines[0]!.spans[0]!.style.fontSizePt, p.spacing.after];
    });
    expect(values).toEqual(
      styleCascade === linked
        ? [
            [12, 8],
            [9, 8],
            [15, 2],
          ]
        : [
            [10, 0],
            [9, 0],
            [15, 2],
          ]
    );
  }
});

test('disabled links and unavailable attached templates preserve the stored style', () => {
  const original = settingsCascade('');
  for (const settings of [
    '<w:linkStyles w:val="off"/>',
    '<w:linkStyles w:val="false"/>',
    '<w:linkStyles w:val="0"/>',
    '<other:linkStyles xmlns:other="urn:unrelated"/>',
    '<w:linkStyles/><w:attachedTemplate xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="local"/>',
  ])
    expect(settingsCascade(settings).cacheToken).toBe(original.cacheToken);
});

test('matching the style id or a custom style name does not link a style', () => {
  for (const style of [
    normal.replace('Standard', 'Normal').replace('w:val="Normal"', 'w:val="Plain"'),
    normal.replace('w:default="1"', 'w:default="1" w:customStyle="1"'),
    normal.replace('w:type="paragraph"', 'w:type="character"'),
  ])
    expect(settingsCascade('<w:linkStyles w:val="1"/>', style).cacheToken).toBe(
      settingsCascade('', style).cacheToken
    );
});
