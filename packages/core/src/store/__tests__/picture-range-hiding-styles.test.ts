// The scoped picture preview assumes that a replacement deletes all text
// between its ends. Text that a style hides (w:vanish, CT_OnOff, ECMA-376
// Part 1 §17.3.2.41) stays, so those ranges use the complete plan.
import { describe, expect, test } from 'bun:test';
import { hidingStylesOf, NO_HIDING_STYLES } from '../package/hiding-styles.ts';
import {
  readOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlParagraphNode,
} from '../package/ooxml-tree.ts';
import { pictureRangeRefusal } from '../store/picture-range-scope.ts';

const W = 'xmlns:w="' + WML_NAMESPACE_URI + '"';
const run = (text: string, props = '') =>
  '<w:r>' + (props ? '<w:rPr>' + props + '</w:rPr>' : '') + '<w:t>' + text + '</w:t></w:r>';
const p = (inner: string, props = '') =>
  '<w:p>' + (props ? '<w:pPr>' + props + '</w:pPr>' : '') + inner + '</w:p>';
// A caption with w:fldSimple (CT_SimpleField, §17.16.19) after its first character.
const caption = p(
  run('F') + '<w:fldSimple w:instr=" SEQ Figure ">' + run('1') + '</w:fldSimple>' + run(' end')
);

function document(middle: string) {
  const read = readOoxmlPart(
    '<w:document ' +
      W +
      '><w:body>' +
      p(run('Start')) +
      middle +
      caption +
      '<w:sectPr/></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!read.ok) throw Error(read.reason);
  const body = read.part.root.children[0]!;
  if (body.kind !== 'body') throw Error('missing body');
  const ps = body.children.filter((child) => child.kind === 'paragraph');
  return { part: read.part, ps };
}

// w:style (CT_Style, §17.7.4.17) and w:docDefaults (CT_DocDefaults, §17.7.5.1).
function styles(inner: string) {
  const read = readOoxmlPart('<w:styles ' + W + '>' + inner + '</w:styles>', {
    name: '/word/styles.xml',
    contentType: 'application/xml',
  });
  if (!read.ok) throw Error(read.reason);
  return read.part.root;
}
const style = (type: string, id: string, inner: string, attrs = '') =>
  '<w:style w:type="' + type + '" w:styleId="' + id + '"' + attrs + '>' + inner + '</w:style>';
const safe = styles(
  style('paragraph', 'Normal', '<w:name w:val="Normal"/>', ' w:default="1"') +
    style('paragraph', 'Heading1', '<w:basedOn w:val="Normal"/><w:rPr><w:b/></w:rPr>')
);
const hidden = styles(
  style('paragraph', 'Normal', '<w:name w:val="Normal"/>', ' w:default="1"') +
    style('paragraph', 'Hid', '<w:rPr><w:vanish/></w:rPr>') +
    style('character', 'HidC', '<w:rPr><w:vanish/></w:rPr>')
);

const point = (paragraph: OoxmlParagraphNode, offset: number) => ({
  paragraphId: paragraph.id,
  offset,
});
function answer(middle: string, root: ReturnType<typeof styles> | null) {
  const { part, ps } = document(middle);
  const b = ps.length - 1;
  return pictureRangeRefusal(part, point(ps[0]!, 1), point(ps[b]!, 1), 0, b, root);
}

describe('styles that hide text', () => {
  test('come from defaults, default styles, and basedOn chains', () => {
    expect(hidingStylesOf(null)).toBe(NO_HIDING_STYLES);
    expect(hidingStylesOf(safe)).toBe(NO_HIDING_STYLES);
    // w:rPrDefault (§17.7.5.5) applies to every run.
    expect(
      hidingStylesOf(
        styles(
          '<w:docDefaults><w:rPrDefault><w:rPr><w:vanish/></w:rPr></w:rPrDefault></w:docDefaults>'
        )
      ).all
    ).toBe(true);
    // A default style applies without w:pStyle (§17.3.1.27) or w:rStyle (§17.3.2.29).
    expect(
      hidingStylesOf(
        styles(style('character', 'Base', '<w:rPr><w:specVanish/></w:rPr>', ' w:default="1"'))
      ).all
    ).toBe(true);
    expect(
      hidingStylesOf(
        styles(style('paragraph', 'Body', '<w:name w:val="Normal"/><w:rPr><w:webHidden/></w:rPr>'))
      ).all
    ).toBe(true);
    // w:basedOn (§17.7.4.3), with a loop that must end.
    const chain = hidingStylesOf(
      styles(
        style('paragraph', 'A', '<w:basedOn w:val="C"/><w:rPr><w:vanish/></w:rPr>') +
          style('paragraph', 'B', '<w:basedOn w:val="A"/>') +
          style('paragraph', 'C', '<w:basedOn w:val="B"/>') +
          style('paragraph', 'D', '<w:basedOn w:val="Normal"/>')
      )
    );
    expect(chain.all).toBe(false);
    expect([...chain.ids].sort()).toEqual(['a', 'b', 'c']);
  });

  test('leave a hidden middle paragraph to the complete plan', () => {
    const lines = (middle: string) => p(run('one')) + middle + p(run('two'));
    // The join puts the picture beside the field: the scoped preview refuses.
    expect(typeof answer(lines(p(run('plain'), '<w:pStyle w:val="Heading1"/>')), safe)).toBe(
      'string'
    );
    expect(answer(lines(p(run('h'), '<w:pStyle w:val="Hid"/>')), hidden)).toBeUndefined();
    expect(answer(lines(p(run('h', '<w:rStyle w:val="HidC"/>'))), hidden)).toBeUndefined();
    expect(
      answer(lines(p(run('m'), '<w:rPr><w:rStyle w:val="hidc"/></w:rPr>')), hidden)
    ).toBeUndefined();
    // A hiding style that no selected paragraph names keeps the scoped preview.
    expect(typeof answer(lines(p(run('plain'))), hidden)).toBe('string');
  });

  test('a new styles root with the same body does not reuse the cached answer', () => {
    const { part, ps } = document(p(run('h'), '<w:pStyle w:val="Hid"/>'));
    const b = ps.length - 1;
    const ask = (root: ReturnType<typeof styles>) =>
      pictureRangeRefusal(part, point(ps[0]!, 1), point(ps[b]!, 1), 0, b, root);
    expect(typeof ask(safe)).toBe('string');
    expect(ask(hidden)).toBeUndefined();
    expect(typeof ask(safe)).toBe('string');
  });
});

test('the picture preview releases old style indexes even while undo keeps the roots', () => {
  const roots = Array.from({ length: 9 }, () =>
    styles(style('paragraph', 'Hid', '<w:rPr><w:vanish/></w:rPr>'))
  );
  const first = hidingStylesOf(roots[0]!);
  for (const root of roots.slice(1)) hidingStylesOf(root);
  expect(hidingStylesOf(roots[0]!) === first).toBe(false);
  expect(hidingStylesOf(roots[0]!).ids.has('hid')).toBe(true);
});

test('the hiding check covers styles that the cascade identifies by local name', () => {
  const root = styles(style('paragraph', 'Hid', '<w:rPr><u:vanish xmlns:u="urn:custom"/></w:rPr>'));
  expect(answer(p(run('h'), '<w:pStyle w:val="Hid"/>'), root)).toBeUndefined();
});
