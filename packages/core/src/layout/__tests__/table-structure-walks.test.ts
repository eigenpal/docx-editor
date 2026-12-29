import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
} from '@docx-editor.dev/core/store';
import { mergedPropertyContainers } from '../../store/package/ooxml-property-order.ts';
import { sameOoxmlProperty } from '../../store/package/ooxml-property-content.ts';
import { hasUnsupportedRowGeometry } from '../legacy-fixed-table-content.ts';
import { hasSupportedLegacyTableMargins } from '../legacy-table-margins.ts';
import { readTableStructureFresh } from '../semantic-table.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { readBorderSide } from '../table-borders.ts';
import { outerBandPt } from '../table-spacing-band.ts';
import {
  noteTableStructureWalk,
  tableStructureWalkTestRecorder,
} from '../table-structure-walks.ts';
import { resolveVMergeSpans, type VMergeResolveRow } from '../table-vmerge.ts';

// A long w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37) shows its first page only after one
// structure read of every w:tr (CT_Row, §17.4.78). Each read walks the rows once for each
// question, and never for a question that no row asks.

const W = WML_NAMESPACE_URI;
function part(xml: string, name = '/word/document.xml') {
  const result = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}
const styles = buildStyleCascadeTable(
  part(
    `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault><w:pPrDefault/></w:docDefaults>` +
      '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/>' +
      '<w:tblPr><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/>' +
      '<w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
      '</w:style></w:styles>',
    '/word/styles.xml'
  ).root
);

function tableOf(xml: string): OoxmlElement {
  const root = part(`<w:document xmlns:w="${W}"><w:body>${xml}<w:p/></w:body></w:document>`).root;
  const body = root.children.find((node) => node.kind !== 'textValue' && node.localName === 'body');
  const table = (body as OoxmlElement).children.find((node) => node.kind === 'table');
  return table as OoxmlElement;
}

/**
 * `count` rows of two cells. `w:tblLayout` (CT_TblLayoutType, §17.4.52) is fixed. `merged`
 * joins each pair of rows by w:vMerge (CT_VMerge, §17.4.84).
 */
function longTable(count: number, merged = false, width = '<w:tblW w:w="6000" w:type="dxa"/>') {
  const rows: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const merge = merged
      ? `<w:vMerge${index % 2 === 0 ? ' w:val="restart"' : ''}/>`
      : '<w:tcW w:w="3000" w:type="dxa"/>';
    rows.push(
      `<w:tr><w:tc><w:tcPr>${merge}</w:tcPr><w:p><w:r><w:t>Item ${index}</w:t></w:r></w:p></w:tc>` +
        `<w:tc><w:p><w:r><w:t>Value ${index}</w:t></w:r></w:p></w:tc></w:tr>`
    );
  }
  return tableOf(
    `<w:tbl><w:tblPr>${width}<w:tblLayout w:type="fixed"/></w:tblPr>` +
      '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
      `${rows.join('')}</w:tbl>`
  );
}

function walks(read: () => void) {
  const recorder = tableStructureWalkTestRecorder();
  try {
    read();
    return {
      rowGeometry: recorder['row-geometry'],
      marginBoxes: recorder['margin-boxes'],
      plainMerges: recorder['plain-merges'],
    };
  } finally {
    recorder.dispose();
  }
}

describe('a long table structure read', () => {
  test('a nested measurement restores the outer recorder', () => {
    const outer = walks(() => {
      noteTableStructureWalk('row-geometry');
      const inner = walks(() => noteTableStructureWalk('margin-boxes'));
      expect(inner).toEqual({ rowGeometry: 0, marginBoxes: 1, plainMerges: 0 });
      noteTableStructureWalk('row-geometry');
    });
    expect(outer).toEqual({ rowGeometry: 2, marginBoxes: 0, plainMerges: 0 });
  });

  // Compatibility mode 11 (w:compatSetting, CT_CompatSetting, §17.15.3.4) places a fixed table by its content
  // edge, which asks for the row exceptions (w:tblPrEx, CT_TblPrEx, §17.4.60) and the cell
  // margins (w:tcMar, CT_TcMar, §17.4.68) of every row.
  for (const width of ['<w:tblW w:w="6000" w:type="dxa"/>', '<w:tblW w:w="0" w:type="auto"/>']) {
    test(`walks the rows once for each legacy question (${width.includes('auto') ? 'automatic' : 'absolute'} width)`, () => {
      const table = longTable(512, false, width);
      const counts = walks(() => readTableStructureFresh(table, 451, styles, 11));
      expect(counts.rowGeometry).toBe(1);
      expect(counts.marginBoxes).toBe(1);
      // No row has a w:vMerge, so no merge needs a revision check.
      expect(counts.plainMerges).toBe(0);
      // A second read of the same immutable table walks nothing again.
      expect(walks(() => readTableStructureFresh(table, 451, styles, 11))).toEqual({
        rowGeometry: 0,
        marginBoxes: 0,
        plainMerges: 0,
      });
    });
  }

  test('checks vertical merges for revisions once', () => {
    const table = longTable(512, true);
    const counts = walks(() => readTableStructureFresh(table, 451, styles, 15));
    expect(counts.plainMerges).toBe(1);
    const structure = readTableStructureFresh(table, 451, styles, 15)!;
    // Each restart heads the merge with the row below it.
    expect(structure.rows[1]!.cells[0]!.vMergeContinue).toBe(true);
    expect(structure.rows[0]!.cells[0]!.headsVerticalMerge).toBe(true);
  });
});

// The walk before the row geometry check was cached, kept as the reference for its answers.
const VERTICAL_SIDES: ReadonlySet<string> = new Set(['top', 'bottom']);
const PLACED_EXCEPTIONS: ReadonlySet<string> = new Set([
  'tblW',
  'jc',
  'tblInd',
  'tblBorders',
  'tblLayout',
  'tblCellMar',
]);
const REVISION_RECORDS: ReadonlySet<string> = new Set([
  'tblPrChange',
  'tblPrExChange',
  'trPrChange',
  'tcPrChange',
]);
function repeatsTableProperty(property: OoxmlElement, tableProperties?: OoxmlNode): boolean {
  if (property.namespaceUri !== W || !tableProperties || tableProperties.kind === 'textValue')
    return false;
  const own = tableProperties.children.filter(
    (child) =>
      child.kind !== 'textValue' &&
      child.namespaceUri === W &&
      child.localName === property.localName
  );
  return own.length === 1 && sameOoxmlProperty(own[0]!, property);
}
type GeometryOptions = Parameters<typeof hasUnsupportedRowGeometry>[1];
function fitsSharedMargins(
  property: OoxmlElement,
  marginPt = 0,
  edges?: { readonly left: number; readonly right: number }
): boolean {
  if (property.localName !== 'tblBorders' || property.namespaceUri !== W) return false;
  return property.children.every((side) => {
    if (side.kind === 'textValue') return true;
    if (side.namespaceUri !== W) return false;
    if (['top', 'bottom', 'insideH'].includes(side.localName)) return true;
    if (!['start', 'end', 'left', 'right', 'insideV'].includes(side.localName)) return false;
    const value = side.attributes.find(
      (attr) => attr.namespaceUri === W && attr.localName === 'val'
    )?.value;
    if (value === 'none' || value === 'nil') return true;
    let limit = marginPt;
    if (edges && ['start', 'left'].includes(side.localName)) limit = edges.left;
    if (edges && ['end', 'right'].includes(side.localName)) limit = edges.right;
    if (limit <= 0 || (value !== 'single' && value !== 'thick')) return false;
    const edge = readBorderSide(side);
    return edge.state === 'edge' && outerBandPt(edge) / 2 <= limit;
  });
}
function referenceRowGeometry(
  table: OoxmlElement,
  {
    allowGridSkips = false,
    placedRows = false,
    sharedGrid = false,
    sharedMarginPt,
    edgeMarginsPt,
  }: GeometryOptions = {}
): boolean {
  const tableProperties = table.children.find(
    (child) => child.kind !== 'textValue' && child.namespaceUri === W && child.localName === 'tblPr'
  );
  const pending = [...table.children];
  let visited = 0;
  while (pending.length > 0) {
    if (++visited > 100_000) return true;
    const node = pending.pop()!;
    if (node.kind === 'textValue' || node.kind === 'paragraph' || node.kind === 'table') continue;
    if (
      node.namespaceUri === W &&
      (node.localName === 'tcPr' || REVISION_RECORDS.has(node.localName))
    )
      continue;
    if (
      node.localName === 'tblPrEx' &&
      node.children.some(
        (child) =>
          child.kind !== 'textValue' &&
          !(placedRows && PLACED_EXCEPTIONS.has(child.localName)) &&
          !(
            sharedGrid &&
            node.namespaceUri === W &&
            fitsSharedMargins(child, sharedMarginPt, edgeMarginsPt)
          ) &&
          !repeatsTableProperty(child, tableProperties) &&
          (['tblW', 'jc', 'tblCellSpacing', 'tblInd', 'tblBorders', 'tblLayout'].includes(
            child.localName
          ) ||
            (child.localName === 'tblCellMar' &&
              !(
                sharedMarginPt !== undefined &&
                node.namespaceUri === W &&
                child.namespaceUri === W
              ) &&
              child.children.some(
                (side) => side.kind !== 'textValue' && !VERTICAL_SIDES.has(side.localName)
              )))
      )
    )
      return true;
    if (node.localName === 'gridBefore' || node.localName === 'gridAfter') {
      const value = node.attributes.find((attr) => attr.localName === 'val');
      if (
        node.namespaceUri !== W ||
        value?.namespaceUri !== W ||
        (value.value !== '0' && !(allowGridSkips && /^\d{1,4}$/.test(value.value)))
      )
        return true;
    }
    for (const child of node.children) pending.push(child);
  }
  return false;
}

const OPTION_SETS: GeometryOptions[] = [
  {},
  { allowGridSkips: true },
  { allowGridSkips: true, placedRows: true },
  { allowGridSkips: true, sharedGrid: true },
  { allowGridSkips: true, sharedGrid: true, sharedMarginPt: 5.4 },
  { sharedGrid: true, sharedMarginPt: 0 },
  { allowGridSkips: true, sharedGrid: true, edgeMarginsPt: { left: 5.4, right: 0 } },
];
const plainRow = '<w:tr><w:tc><w:p/></w:tc></w:tr>';
const rowWith = (trPr: string, exception = '') =>
  `<w:tr>${exception}<w:trPr>${trPr}</w:trPr><w:tc><w:tcPr><w:tcMar><w:left w:w="0" w:type="dxa"/></w:tcMar></w:tcPr><w:p/></w:tc></w:tr>`;
const tableWith = (rows: string, tblPr = '<w:tblW w:w="0" w:type="auto"/>') =>
  tableOf(
    `<w:tbl><w:tblPr>${tblPr}</w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>${plainRow}${rows}</w:tbl>`
  );
const GEOMETRY_TABLES: Record<string, OoxmlElement> = {
  plain: tableWith(plainRow),
  'no grid skip': tableWith(rowWith('<w:gridBefore w:val="0"/>')),
  'a grid skip': tableWith(rowWith('<w:gridBefore w:val="2"/><w:gridAfter w:val="1"/>')),
  'a skip out of range': tableWith(rowWith('<w:gridAfter w:val="12345"/>')),
  'a width exception': tableWith(
    rowWith('', '<w:tblPrEx><w:tblW w:w="2000" w:type="dxa"/></w:tblPrEx>')
  ),
  'a repeated property': tableWith(
    rowWith('', '<w:tblPrEx><w:tblW w:w="0" w:type="auto"/></w:tblPrEx>')
  ),
  'a vertical margin exception': tableWith(
    rowWith(
      '',
      '<w:tblPrEx><w:tblCellMar><w:top w:w="40" w:type="dxa"/></w:tblCellMar></w:tblPrEx>'
    )
  ),
  'a side margin exception': tableWith(
    rowWith(
      '',
      '<w:tblPrEx><w:tblCellMar><w:left w:w="40" w:type="dxa"/></w:tblCellMar></w:tblPrEx>'
    )
  ),
  'a cleared side rule': tableWith(
    rowWith(
      '',
      '<w:tblPrEx><w:tblBorders><w:left w:val="nil"/><w:top w:val="single" w:sz="4"/></w:tblBorders></w:tblPrEx>'
    )
  ),
  'a visible side rule': tableWith(
    rowWith(
      '',
      '<w:tblPrEx><w:tblBorders><w:insideV w:val="single" w:sz="4"/></w:tblBorders></w:tblPrEx>'
    )
  ),
  'a visible left rule': tableWith(
    rowWith(
      '',
      '<w:tblPrEx><w:tblBorders><w:left w:val="single" w:sz="4"/></w:tblBorders></w:tblPrEx>'
    )
  ),
  'a visible right rule': tableWith(
    rowWith(
      '',
      '<w:tblPrEx><w:tblBorders><w:right w:val="single" w:sz="4"/></w:tblBorders></w:tblPrEx>'
    )
  ),
  'a revision record': tableWith(
    rowWith(
      '<w:trPrChange w:id="1" w:author="A"><w:trPr><w:gridBefore w:val="x"/></w:trPr></w:trPrChange>'
    )
  ),
};

describe('the row geometry of a legacy table', () => {
  for (const [label, table] of Object.entries(GEOMETRY_TABLES)) {
    test(`answers as one walk for each option set (${label})`, () => {
      // Each option set twice: the second answer comes from the stored walk.
      for (const options of [...OPTION_SETS, ...OPTION_SETS])
        expect(hasUnsupportedRowGeometry(table, options)).toBe(
          referenceRowGeometry(table, options)
        );
    });
  }

  test('a table past the walk budget stays unsupported', () => {
    const rows = Array.from(
      { length: 100_001 },
      (_, index): OoxmlNode =>
        ({
          kind: 'generic',
          id: `r${index}`,
          namespaceUri: W,
          localName: 'customXml',
          prefix: 'w',
          attributes: [],
          namespaceBindings: [],
          children: [],
        }) as unknown as OoxmlNode
    );
    const table = { ...GEOMETRY_TABLES.plain!, children: rows } as OoxmlElement;
    for (const options of OPTION_SETS) {
      expect(referenceRowGeometry(table, options)).toBe(true);
      expect(hasUnsupportedRowGeometry(table, options)).toBe(true);
    }
  });

  test('cell margins of the table and of its styles both count', () => {
    const invalid = tableOf(
      '<w:tbl><w:tblPr><w:tblCellMar><w:left w:w="40" w:type="pct"/></w:tblCellMar></w:tblPr></w:tbl>'
    ).children[0] as OoxmlElement;
    const valid = GEOMETRY_TABLES['no grid skip']!;
    const broken = tableWith(
      '<w:tr><w:tc><w:tcPr><w:tcMar><w:left w:w="1" w:type="nil"/></w:tcMar></w:tcPr><w:p/></w:tc></w:tr>'
    );
    expect(hasSupportedLegacyTableMargins(valid, [])).toBe(true);
    // The stored answer for the table does not hide a style's invalid margins.
    expect(hasSupportedLegacyTableMargins(valid, [invalid])).toBe(false);
    expect(hasSupportedLegacyTableMargins(valid, [])).toBe(true);
    expect(hasSupportedLegacyTableMargins(broken, [])).toBe(false);
    expect(hasSupportedLegacyTableMargins(broken, [])).toBe(false);
  });
});

describe('the vertical merges of a long table', () => {
  // The previous resolver, kept as the reference for its answers and their order.
  function referenceSpans(rows: readonly VMergeResolveRow[]): [string, number][] {
    const spans = new Map<string, number>();
    const active = new Map<number, { id: string; span: number }>();
    const close = (column: number) => {
      const open = active.get(column);
      if (!open) return;
      spans.set(open.id, open.span);
      active.delete(column);
    };
    for (const row of rows) {
      const touched = new Set<number>();
      for (const cell of row.cells) {
        const column = Math.max(0, Math.min(cell.gridColumn | 0, 63));
        touched.add(column);
        if (cell.vMergeContinue) {
          const open = active.get(column);
          if (open) open.span += 1;
        } else {
          close(column);
          active.set(column, { id: cell.id, span: 1 });
        }
      }
      for (const column of [...active.keys()]) if (!touched.has(column)) close(column);
    }
    for (const column of [...active.keys()]) close(column);
    return [...spans];
  }

  test('resolves the same spans in the same order', () => {
    // A deterministic mix of restarts, continuations, orphans and omitted columns.
    let seed = 7;
    const next = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
    const rows: VMergeResolveRow[] = Array.from({ length: 600 }, (_, rowIndex) => ({
      cells: [0, 1, 2, 3]
        .filter(() => next() > 0.15)
        .map((gridColumn) => ({
          id: `c${rowIndex}-${gridColumn}`,
          gridColumn,
          vMergeContinue: next() > 0.4,
        })),
    }));
    expect([...resolveVMergeSpans(rows)]).toEqual(referenceSpans(rows));
  });
});

describe('the property containers of a row', () => {
  test('keep one container as it is and merge a repeated one', () => {
    const row = tableWith(rowWith('<w:cantSplit/>')).children.at(-1) as OoxmlElement;
    expect(mergedPropertyContainers('tr', row.children)).toBe(row.children);
    const repeated = tableWith(
      '<w:tr><w:trPr><w:cantSplit/></w:trPr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:p/></w:tc></w:tr>'
    ).children.at(-1) as OoxmlElement;
    const merged = mergedPropertyContainers('tr', repeated.children);
    const containers = merged.filter(
      (node) => node.kind !== 'textValue' && node.localName === 'trPr'
    ) as OoxmlElement[];
    expect(containers).toHaveLength(1);
    expect(
      containers[0]!.children.map((node) => (node.kind === 'textValue' ? '' : node.localName))
    ).toEqual(['cantSplit', 'tblHeader']);
  });
});
