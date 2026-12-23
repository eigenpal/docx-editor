// The clipboard HTML encodes a picture (`a:blip`, CT_Blip, ECMA-376 Part 1 §20.1.8.13) only
// where it writes an `<img>`, and once for each picture. A copy also carries pictures that its
// HTML does not show: in tracked deletions (`w:del`, CT_RunTrackChange, §17.13.5.14), hidden
// text (`w:vanish`, CT_OnOff, §17.3.2.41), field instructions (`w:fldChar`, CT_FldChar,
// §17.16.18), and legacy VML pictures (`w:pict`). Those cost no encoding work.

import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import {
  fullBodyCoverage,
  loadPackage,
} from '../../store/__tests__/clipboard-fragment-fixtures.ts';
import { extractFragmentPackage } from '../../store/store/clipboard-fragment-extract.ts';
import { interopHtmlFromFragmentPackage, interopHtmlSteps } from '../clipboard-html-write.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const V = 'urn:schemas-microsoft-com:vml';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';

const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
const p = (inner: string) => `<w:p>${inner}</w:p>`;
const field = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const drawing = (image: number) =>
  '<w:drawing><wp:inline><wp:extent cx="952500" cy="952500"/><wp:docPr id="1" name="p"/>' +
  `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="p"/>` +
  `<pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rImage${image}"/></pic:blipFill>` +
  '<pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';
const shown = (image: number) => `<w:r>${drawing(image)}</w:r>`;
const skipped = {
  deleted: (image: number) => `<w:del w:id="1" w:author="a"><w:r>${drawing(image)}</w:r></w:del>`,
  hidden: (image: number) => `<w:r><w:rPr><w:vanish/></w:rPr>${drawing(image)}</w:r>`,
  instruction: (image: number) =>
    field('begin') + shown(image) + field('separate') + text('result') + field('end'),
  vml: (image: number) =>
    `<w:r><w:pict><v:shape><v:imagedata r:id="rImage${image}"/></v:shape></w:pict></w:r>`,
};

/** Render a copy of `body`, and count the picture bytes that each step encodes. */
function render(body: string, sizes: readonly number[]) {
  const pkg = loadPackage(
    zipSync({
      '[Content_Types].xml': strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="png" ContentType="image/png"/>' +
          `<Override PartName="/word/document.xml" ContentType="${MAIN}"/></Types>`
      ),
      '_rels/.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          `<Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          sizes
            .map(
              (_, index) =>
                `<Relationship Id="rImage${index}" Type="${R}/image" Target="media/image${index}.png"/>`
            )
            .join('') +
          '</Relationships>'
      ),
      ...Object.fromEntries(
        sizes.map((size, index) => [
          `word/media/image${index}.png`,
          new Uint8Array(size).fill(index + 1),
        ])
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:v="${V}">` +
          `<w:body>${body}${p(text('End'))}</w:body></w:document>`
      ),
    })
  );
  const fragment = extractFragmentPackage(pkg, fullBodyCoverage(pkg));
  if (!fragment.ok) throw new Error(fragment.reason);

  let encoded = 0;
  let media = 0;
  const partBytes = new Map<string, Uint8Array>();
  for (const [name, bytes] of fragment.package.partBytes) {
    if (!name.includes('media/')) {
      partBytes.set(name, bytes);
      continue;
    }
    media += 1;
    const counted = new Proxy(bytes, {
      get(target, key) {
        if (typeof key === 'string' && key >= '0' && key < ':') encoded += 1;
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    partBytes.set(name, counted);
  }
  const steps = interopHtmlSteps({ ...fragment.package, partBytes });
  let longest = 0;
  let next: IteratorResult<void, string>;
  do {
    const before = encoded;
    next = steps.next();
    longest = Math.max(longest, encoded - before);
  } while (!next.done);
  // The build in steps and the build in one call give the same HTML.
  expect(next.value === interopHtmlFromFragmentPackage(fragment.package)).toBe(true);
  return { encoded, longest, media, pictures: next.value.split('<img ').length - 1 };
}

const KIB = 1024;
/** Longer than any threshold a separate encoding pass would start at. */
const LONG = 200 * KIB;

for (const [name, wrap] of Object.entries(skipped)) {
  test(`a picture in ${name} content travels and costs no encoding`, () => {
    // The picture travels in the fragment, so its absence is not why nothing is encoded.
    expect(render(p(wrap(0) + text('kept')), [LONG])).toEqual({
      encoded: 0,
      longest: 0,
      media: 1,
      pictures: 0,
    });
  });
}

test('skipped pictures before a shown one add no work', () => {
  const before = Object.values(skipped).map((wrap, index) => p(wrap(index)));
  const only = render(p(shown(4)), [KIB, KIB, KIB, KIB, LONG]);
  const mixed = render(before.join('') + p(shown(4)), [LONG, LONG, LONG, LONG, LONG]);
  expect(only).toMatchObject({ encoded: LONG, pictures: 1 });
  expect(mixed).toEqual({ encoded: LONG, longest: LONG, media: 5, pictures: 1 });
});

test('repeated and mixed references encode each shown picture once, in its own step', () => {
  const sizes = [LONG, LONG + 1, LONG + 2];
  const round = [p(skipped.deleted(0)), p(shown(0)), p(skipped.vml(1)), p(shown(1))].join('');
  const result = render(p(skipped.hidden(2)) + round.repeat(6), sizes);
  expect(result).toEqual({
    encoded: sizes[0]! + sizes[1]!,
    // One paragraph renders in one step, so a step encodes at most the pictures it shows first.
    longest: sizes[1]!,
    media: 3,
    pictures: 12,
  });
});

test('references over the 8 MiB total stop without more encoding', () => {
  const size = 1.9 * KIB * KIB;
  const bytes = Math.floor(size);
  // Four references fit in 8 MiB, and the limit counts each one.
  expect(render(p(skipped.deleted(0)) + p(shown(0)).repeat(7), [bytes])).toEqual({
    encoded: bytes,
    longest: bytes,
    media: 1,
    pictures: 4,
  });
  // A picture over the limit for one picture encodes nothing.
  expect(render(p(shown(0)), [2 * KIB * KIB + 1])).toMatchObject({ encoded: 0, pictures: 0 });
}, 60_000);
