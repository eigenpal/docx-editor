// ECMA-376 Part 1 §17.16.3.5. Addresses refer to the current tbl (CT_Tbl
// §17.4.37), tr (CT_Row §17.4.78) and tc (CT_Tc §17.4.65). Include tables
// with empty fldSimple (CT_SimpleField §17.16.19) and no separator in a
// complex field (fldChar, CT_FldChar §17.16.18, instrText, CT_Text §17.16.23).
// The value column uses shd (CT_Shd §17.4.32), tcW (CT_TblWidth §17.4.71),
// gridCol (CT_TblGridCol §17.4.16) and sz (CT_HpsMeasure §17.3.2.38).
export function tableDocument({ run, p, field, band, bookmark }) {
  const cases = [];
  let body = '';
  function page(title, hint, rows, resultIndex = 3) {
    const current = cases.length / 12 + 1;
    body += p(
      run('Field QA  /  ' + title, '<w:b/><w:sz w:val="32"/>'),
      current > 1 ? '<w:pageBreakBefore/>' : ''
    );
    body += band(hint, 'D6F1DF');
    if (current === 5) body += p(run('Bookmark   /   ') + bookmark(6, 'Dock', 'pier'));
    const widths =
      resultIndex === 3
        ? [4860, 1200, 1200, 2120]
        : current === 5
          ? [6800, 2500]
          : [4860, 2120, 1200, 1200];
    body +=
      '<w:tbl><w:tblPr/><w:tblGrid>' +
      widths.map((w) => '<w:gridCol w:w="' + w + '"/>').join('') +
      '</w:tblGrid>';
    for (const [order, [code, answer, a, b, mode]] of rows.entries()) {
      const id = 'T' + String(cases.length + 1).padStart(3, '0');
      const variant = mode ?? ['complex', 'split', 'simple'][order % 3];
      const saved = current === 5 ? '' : 'OLD ' + id;
      const expected = answer ?? saved;
      cases.push({ id, page: current, title, code, saved, expected, variant, resultIndex });
      const v = variant === 'locked' ? 5 : variant === 'simple' ? 2 : variant === 'split' ? 1 : 0;
      let content = field(code, saved ? run(saved, '<w:b/><w:color w:val="9A4017"/>') : '', v);
      if (variant === 'no separator')
        content = content.replace(
          '<w:r><w:fldChar w:fldCharType="separate"></w:fldChar></w:r>',
          ''
        );
      const cells = [
        run(id + '   ' + code + '   →   ', '<w:color w:val="345672"/><w:sz w:val="19"/>'),
      ];
      if (current !== 5) cells.push(run(String(a)), run(String(b)));
      cells.splice(resultIndex, 0, content);
      body +=
        '<w:tr>' +
        cells
          .map(
            (cell, i) =>
              '<w:tc><w:tcPr><w:tcW w:w="' +
              widths[i] +
              '" w:type="dxa"/><w:shd w:val="clear" w:fill="' +
              (i === resultIndex ? 'FFF1DE' : order % 2 ? 'F1F5F9' : 'FFFFFF') +
              '"/></w:tcPr>' +
              p(cell) +
              '</w:tc>'
          )
          .join('') +
        '</w:tr>';
    }
    body += '</w:tbl>';
    body += p(
      run('Select a result and press F9. Undo. Update all fields. Save and reopen the document.')
    );
  }

  page(
    'Invoice totals',
    'Update T012 first. The total should be 221.00. Change the quantity in B1 and update it again.',
    [
      ['= B1 * C1', '24', 2, 12],
      ['= PRODUCT(B2,C2)', '22.5', 3, '7.50'],
      ['= B3 * C3', '36', 4, 9],
      ['= PRODUCT(LEFT)', '10', '2.50', 4],
      ['= B5*C5', '37.5', 30, '1.25'],
      ['= PRODUCT(B6:C6)', '30', 5, 6],
      ['= B7*C7', '10', 5, 2],
      ['= B8*C8', '18', 6, 3],
      ['= B9*C9', '18', 9, 2],
      ['= B10*C10', '7', 7, 1],
      ['= B11*C11', '8', 2, 4],
      ['= SUM(ABOVE) \\# "0.00"', '221.00', '', 'Total'],
    ]
  );

  page(
    'Cell ranges',
    'Read the numbers in B and C. Check that the ranges stop at the edge of this table.',
    [
      ['= SUM(B1:C3)', '39'],
      ['= COUNT(B1:B12)', '12'],
      ['= PRODUCT(C10:C12)', '6'],
      ['= AVERAGE(B1:C12)', '6.5'],
      ['= MIN(B1:C9)', '1'],
      ['= MAX(C6:C12)', '7'],
      ['= SUM(B:B)', '78'],
      ['= SUM(B:C)', '156'],
      ['= SUM(B1:B3,C10:C12)', '12'],
      ['= SUM(B3:B3)', '3'],
      ['= B1 + C12', '2'],
      ['= ROUND(AVERAGE(B1:C12),0)', '7'],
    ].map(([code, value], i) => [code, value, i + 1, 12 - i])
  );

  page(
    'Dependent values',
    'The first two results should be 42 and 21. Keep the saved results for missing cells and cycles.',
    [
      ['= D2 * 2', '42', 1, 2],
      ['= B2 * C2', '21', 3, 7],
      ['= D1 - D2', '21', 3, 2],
      ['= SUM(D1:D3)', '84', 4, 2],
      ['= SUM(LEFT)', '7', 5, 2],
      ['= MAX(LEFT)', '6', 6, 2],
      ['= D7', null, 7, 2],
      ['= D9', null, 8, 2],
      ['= D8', null, 9, 2],
      ['= SUM(B1:Z99)', null, 10, 2],
      ['= SUM(B1:B3)', null, 11, 2, 'locked'],
      ['= B12/C12', null, 12, 0],
    ]
  );

  page(
    'Direction and gaps',
    'Read cells to the right of each result. A blank or a label can end the range.',
    [
      ['= SUM(BELOW)', '50', 0, 0],
      ['= SUM(RIGHT)', '11', 5, 6],
      ['= MAX(RIGHT)', '9', 9, 1],
      ['= MIN(RIGHT)', '3', 3, 7],
      ['= PRODUCT(RIGHT)', '12', 4, 3],
      ['= AVERAGE(RIGHT)', '3', 2, 4],
      ['= COUNT(RIGHT)', '2', 5, 9],
      ['= SUM(RIGHT)', '3', 3, ''],
      ['= SUM(RIGHT)', '2', 2, 'stop'],
      ['= SUM(RIGHT)', '3', '', 3],
      ['= COUNT(RIGHT)', '2', '', 1],
      ['= SUM(RIGHT)', '0', 0, 0],
    ],
    1
  );

  page(
    'Empty results',
    'F9 can fill an empty result. Locked, missing, and invalid inputs must remain empty.',
    [
      ['= 2+3', '5', 'simple'],
      ['= 7*8', '56', 'no separator'],
      ['= 9/3', '3', 'split'],
      ['IF 5 > 3 "yes" "no"', 'yes', 'complex'],
      ['COMPARE 5 = 6', '0', 'no separator'],
      ['SEQ Entry', '1', 'simple'],
      ['SEQ Entry', '2', 'no separator'],
      ['REF Dock', 'pier', 'simple'],
      ['PAGEREF Dock', '5', 'complex'],
      ['= 9*9', null, 'locked'],
      ['REF Missing', null, 'simple'],
      ['= 1/0', null, 'no separator'],
    ].map(([code, answer, mode]) => [code, answer, undefined, undefined, mode]),
    1
  );
  return { body, cases };
}
