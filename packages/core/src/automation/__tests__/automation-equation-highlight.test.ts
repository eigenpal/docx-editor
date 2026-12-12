// `setFont` over a paragraph with an equation (`m:oMath`, ECMA-376 Part 1, 22.1.2.77): the
// highlight (`w:highlight`, 17.3.2.15) reaches the math runs (`m:r`, 22.1.2.87), and the
// vertical alignment (`w:vertAlign`, 17.3.2.42) of a superscript or subscript does not.
import { expect, test } from 'bun:test';
import { docx, open, paragraphsOf, roots, savedMainXml } from './support/protocol.ts';

const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const BODY =
  '<w:p><w:r><w:t xml:space="preserve">Ratio </w:t></w:r>' +
  `<m:oMath xmlns:m="${M}"><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num>` +
  '<m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath></w:p>';

for (const superscript of [true, false]) {
  test(`setFont with a highlight and superscript ${superscript} keeps vertAlign out of math`, () => {
    const host = open(docx(BODY));
    const paragraph = paragraphsOf(host, roots(host).body)[0]!;
    const result = host.execute({
      operations: [
        { op: 'setFont', span: { paragraph }, font: { highlightColor: '#FFFF00', superscript } },
      ],
    });
    expect(result.ok).toBe(true);
    const equation = /<m:oMath[^>]*>.*<\/m:oMath>/.exec(savedMainXml(host))![0];
    expect(equation).toContain('<w:highlight w:val="yellow"/>');
    expect(equation).not.toContain('w:vertAlign');
  });
}
