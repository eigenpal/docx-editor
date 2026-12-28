import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import {
  OFFICE_MATH_NAMESPACE_URI,
  WML_NAMESPACE_URI,
  readOoxmlPart,
} from '@docx-editor.dev/core/store';
import {
  createFixedMeasurer,
  layoutSemanticDocument,
  linesOf,
  type EquationGeometry,
  type EquationStretch,
  type TextMeasurer,
} from '@docx-editor.dev/core/layout';
import {
  observeUnsupportedElements,
  type UnsupportedElementHost,
} from '../unsupported-elements.ts';
import { paintSemanticLayout } from '../semantic-paint.ts';

function layoutAndPaint(body: string, measurer: TextMeasurer = createFixedMeasurer(6, 14)) {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:m="${OFFICE_MATH_NAMESPACE_URI}">` +
      `<w:body>${body}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const layout = layoutSemanticDocument(read.part, 3, { measurer });
  const container = document.createElement('div');
  paintSemanticLayout(container, layout, { scale: 1 });
  return { container, layout };
}

const supported =
  '<m:oMath>' +
  '<m:f><m:num><m:r><m:t>a</m:t></m:r></m:num>' +
  '<m:den><m:r><m:t>b</m:t></m:r></m:den></m:f>' +
  '<m:rad><m:deg/><m:e><m:r><m:t>x</m:t></m:r></m:e></m:rad>' +
  '<m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e>' +
  '<m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup>' +
  '<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr>' +
  '<m:sub><m:r><m:t>n</m:t></m:r></m:sub><m:sup/>' +
  '<m:e><m:r><m:t>x</m:t></m:r></m:e></m:nary>' +
  '</m:oMath>';

describe('semantic equation paint', () => {
  test('paints nested layout records with activation metadata and pointer events', () => {
    const { container, layout } = layoutAndPaint(
      `<w:p><w:r><w:t>A</w:t></w:r>${supported}<w:r><w:t>Z</w:t></w:r></w:p>`
    );
    const record = linesOf(layout)[0]!.spans.find((span) => span.equation)!;
    const equation = container.querySelector<HTMLElement>('[data-docx-equation]');

    expect(equation).not.toBeNull();
    expect(equation!.dataset.docxEquation).toBe(record.equation!.sourceNodeId);
    expect(equation!.dataset.paragraphId).toBe(record.range.paragraphId);
    expect(equation!.dataset.start).toBe(String(record.range.start));
    expect(equation!.dataset.end).toBe(String(record.range.end));
    expect(equation!.getAttribute('contenteditable')).toBe('false');
    // Presses land on the hit area, the line extent inside the painted host.
    expect(equation!.style.pointerEvents).toBe('none');
    expect(
      equation!.querySelector<HTMLElement>(':scope > .docx-equation-hit')!.style.pointerEvents
    ).toBe('auto');
    expect(Number.parseFloat(equation!.style.width)).toBeCloseTo(
      record.equation!.geometry.box.width,
      5
    );
    expect(Number.parseFloat(equation!.style.height)).toBeCloseTo(
      record.equation!.geometry.box.height,
      5
    );
    expect(Number.parseFloat(equation!.style.verticalAlign)).toBeCloseTo(
      -(record.equation!.geometry.box.height - record.equation!.geometry.baseline),
      5
    );
    expect(equation!.querySelector('.docx-equation-fraction')).not.toBeNull();
    expect(equation!.querySelector('.docx-equation-radical')).not.toBeNull();
    expect(equation!.querySelector('.docx-equation-script')).not.toBeNull();
    expect(equation!.querySelector('.docx-equation-nary')).not.toBeNull();
    expect(equation!.querySelector('.docx-equation-fraction-bar')).not.toBeNull();
    expect(equation!.querySelector('.docx-equation-radical-bar')).not.toBeNull();
  });

  test('writes unsupported markup-like fallback through textContent', () => {
    const payload = '&lt;img src=x onerror=alert(1)&gt;';
    const { container } = layoutAndPaint(
      `<w:p><m:oMath><m:unsupported><m:r><m:t>${payload}</m:t></m:r>` +
        '</m:unsupported></m:oMath></w:p>'
    );
    const equation = container.querySelector<HTMLElement>('[data-docx-equation]')!;
    expect(equation.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(equation.querySelector('img')).toBeNull();
    expect(equation.querySelector('script')).toBeNull();
    let hosts: readonly UnsupportedElementHost[] = [];
    const stop = observeUnsupportedElements(container, (next) => {
      hosts = next;
    });
    expect(hosts).toHaveLength(1);
    expect(hosts[0]!.unsupported.localName).toBe('oMath');
    expect(hosts[0]!.unsupported.nodeId).toBe(equation.dataset.docxEquation);
    expect(hosts[0]!.unsupported.label).toBe('<img src=x onerror=alert(1)>');
    stop();
  });
});

test('draws the spaced atoms of one run as one span at the laid-out positions', () => {
  const { container, layout } = layoutAndPaint(
    '<w:p><m:oMath><m:r><m:t>a+b=c</m:t></m:r></m:oMath></w:p>'
  );
  const geometry = linesOf(layout)[0]!.spans.find((span) => span.equation)!.equation!.geometry;
  // Layout keeps one node per atom, each at its spaced position.
  if (geometry.kind !== 'row') throw new Error('expected a row');
  const atoms = geometry.items;
  expect(atoms.map((atom) => (atom.kind === 'text' ? atom.text : atom.kind))).toEqual([
    '𝑎',
    '+',
    '𝑏',
    '=',
    '𝑐',
  ]);
  const spans = Array.from(container.querySelectorAll<HTMLElement>('.docx-equation-text'));
  expect(spans).toHaveLength(1);
  const span = spans[0]!;
  expect(span.textContent).toBe('𝑎+𝑏=𝑐');
  const first = atoms[0]!;
  const last = atoms[atoms.length - 1]!;
  expect(Number.parseFloat(span.style.left)).toBeCloseTo(geometry.box.x + first.box.x, 6);
  expect(Number.parseFloat(span.style.width)).toBeCloseTo(
    last.box.x + last.box.width - first.box.x,
    6
  );
  // Each spaced atom carries its gap as a start margin; the widths of the atoms come from the text.
  const margins = Array.from(span.children).map((child) =>
    Number.parseFloat((child as HTMLElement).style.marginLeft)
  );
  const gaps = atoms
    .slice(1)
    .map((atom, index) => atom.box.x - (atoms[index]!.box.x + atoms[index]!.box.width));
  expect(margins).toHaveLength(gaps.filter((gap) => gap > 0).length);
  margins.forEach((margin, index) =>
    expect(margin).toBeCloseTo(gaps.filter((gap) => gap > 0)[index]!, 6)
  );
});

test('draws each atom after the first as an inline-block so no shaping crosses an atom join', () => {
  const { container, layout } = layoutAndPaint(
    '<w:p><m:oMath><m:r><m:t>f(x),y</m:t></m:r></m:oMath></w:p>'
  );
  const geometry = linesOf(layout)[0]!.spans.find((span) => span.equation)!.equation!.geometry;
  if (geometry.kind !== 'row') throw new Error('expected a row');
  const atoms = geometry.items;
  expect(atoms.map((atom) => (atom.kind === 'text' ? atom.text : atom.kind))).toEqual([
    '𝑓',
    '(',
    '𝑥',
    ')',
    ',',
    '𝑦',
  ]);
  const spans = Array.from(container.querySelectorAll<HTMLElement>('.docx-equation-text'));
  expect(spans).toHaveLength(1);
  const span = spans[0]!;
  // The first atom is the run's own text; every later atom is an atomic inline of its own.
  expect(span.firstChild?.nodeType).toBe(3);
  expect(span.firstChild?.textContent).toBe('𝑓');
  const children = Array.from(span.children) as HTMLElement[];
  expect(span.childNodes).toHaveLength(atoms.length);
  expect(children).toHaveLength(atoms.length - 1);
  expect(children.map((child) => child.textContent)).toEqual(['(', '𝑥', ')', ',', '𝑦']);
  for (const child of children) {
    expect(child.style.display).toBe('inline-block');
    // The face comes from the run span, so a child sets no face of its own.
    expect(child.style.fontFamily).toBe('');
    expect(child.style.fontSize).toBe('');
  }
  // Only a positive gap becomes a start margin.
  children.forEach((child, index) => {
    const previous = atoms[index]!;
    const gap = atoms[index + 1]!.box.x - (previous.box.x + previous.box.width);
    if (gap > 1e-9) expect(Number.parseFloat(child.style.marginLeft)).toBeCloseTo(gap, 6);
    else expect(child.style.marginLeft).toBe('');
  });
  expect(children.some((child) => child.style.marginLeft === '')).toBe(true);
});

test('draws a delimiter grown around a fraction by scaling its characters vertically', () => {
  const { container, layout } = layoutAndPaint(
    '<w:p><m:oMath><m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr>' +
      '<m:e><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num>' +
      '<m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:e></m:d></m:oMath></w:p>'
  );
  const geometry = linesOf(layout)[0]!.spans.find((span) => span.equation)!.equation!.geometry;
  const delimiter = geometry.kind === 'row' ? geometry.items[0] : geometry;
  if (delimiter?.kind !== 'delimiter') throw new Error('expected a delimiter');
  const equation = container.querySelector<HTMLElement>('[data-docx-equation]')!;
  expect(equation.querySelector('.docx-equation-fallback')).toBeNull();
  expect(equation.querySelector('.docx-equation-fraction-bar')).not.toBeNull();
  const fences = Array.from(
    equation.querySelectorAll<HTMLElement>('.docx-equation-delimiter.docx-equation-text')
  ).filter((span) => span.textContent === '[' || span.textContent === ']');
  expect(fences.map((span) => span.textContent)).toEqual(['[', ']']);
  fences.forEach((span, index) => {
    const stretch = delimiter.fences[index]!.stretch!;
    expect(stretch.scale).toBeGreaterThan(1);
    expect(span.style.transform).toBe(`scaleY(${stretch.scale})`);
    expect(Number.parseFloat(span.style.transformOrigin.split(' ')[1]!)).toBeCloseTo(
      stretch.originY,
      6
    );
  });
  // The fraction parts are not scaled.
  for (const part of equation.querySelectorAll<HTMLElement>('.docx-equation-fraction')) {
    expect(part.style.transform).toBe('');
  }
});

test('draws a group brace widened across its body by scaling from its left edge', () => {
  const { container, layout } = layoutAndPaint(
    '<w:p><m:oMath><m:groupChr><m:e><m:r><m:t>a+b+c+d</m:t></m:r></m:e></m:groupChr></m:oMath></w:p>'
  );
  const stretched: Array<{ text: string; stretch: EquationStretch }> = [];
  const visit = (node: EquationGeometry): void => {
    if (node.kind === 'text') {
      if (node.stretch?.horizontalScale !== undefined) {
        stretched.push({ text: node.text, stretch: node.stretch });
      }
      return;
    }
    if (node.kind === 'row') node.items.forEach(visit);
  };
  visit(linesOf(layout)[0]!.spans.find((span) => span.equation)!.equation!.geometry);
  expect(stretched).toHaveLength(1);
  const { text, stretch } = stretched[0]!;
  expect(text).toBe('\u23DF');
  expect(stretch.horizontalScale).toBeGreaterThan(1);
  const equation = container.querySelector<HTMLElement>('[data-docx-equation]')!;
  expect(equation.querySelector('.docx-equation-fallback')).toBeNull();
  const brace = Array.from(equation.querySelectorAll<HTMLElement>('.docx-equation-text')).find(
    (span) => span.textContent === text
  )!;
  expect(brace.style.transform).toBe(`scale(${stretch.horizontalScale}, ${stretch.scale})`);
  const [originX, originY] = brace.style.transformOrigin.split(' ');
  expect(Number.parseFloat(originX!)).toBe(0);
  expect(Number.parseFloat(originY!)).toBeCloseTo(stretch.originY, 6);
});

describe('equation control color and run shading paint', () => {
  test('rules paint in the m:ctrlPr color and a shaded run paints its fill', () => {
    const { container } = layoutAndPaint(
      '<w:p><m:oMath><m:f><m:fPr><m:ctrlPr><w:rPr><w:color w:val="FF0000"/></w:rPr></m:ctrlPr>' +
        '</m:fPr><m:num><m:r><w:rPr><w:shd w:val="clear" w:color="auto" w:fill="FFC000"/>' +
        '</w:rPr><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f>' +
        '<m:bar><m:e><m:r><m:t>x</m:t></m:r></m:e></m:bar></m:oMath></w:p>'
    );
    const bars = [...container.querySelectorAll<HTMLElement>('.docx-equation-fraction-bar')];
    expect(bars.map((bar) => bar.style.backgroundColor)).toEqual(['#FF0000']);
    // A rule without a control color takes the text color.
    expect(
      container.querySelector<HTMLElement>('.docx-equation-bar')!.style.backgroundColor
    ).not.toContain('FF0000');
    const shaded = [...container.querySelectorAll<HTMLElement>('.docx-equation-text')].find(
      (node) => node.textContent === '𝑎'
    );
    expect(shaded?.style.backgroundColor).toBe('#FFC000');
  });
});

test('draws each cell of a matrix at its place, with no text fallback', () => {
  const cell = (text: string) => `<m:e><m:r><m:t>${text}</m:t></m:r></m:e>`;
  const { container, layout } = layoutAndPaint(
    `<w:p><m:oMath><m:m><m:mr>${cell('a')}${cell('b')}</m:mr>` +
      `<m:mr>${cell('c')}${cell('d')}</m:mr></m:m></m:oMath></w:p>`
  );
  const geometry = linesOf(layout)[0]!.spans.find((span) => span.equation)!.equation!.geometry;
  const matrix = geometry.kind === 'row' ? geometry.items[0] : geometry;
  if (matrix?.kind !== 'matrix') throw new Error('expected a matrix');
  const equation = container.querySelector<HTMLElement>('[data-docx-equation]')!;
  expect(equation.querySelector('.docx-equation-fallback')).toBeNull();
  const cells = Array.from(
    equation.querySelectorAll<HTMLElement>('.docx-equation-matrix.docx-equation-text')
  );
  expect(cells.map((span) => span.textContent)).toEqual(['𝑎', '𝑏', '𝑐', '𝑑']);
  const position = (span: HTMLElement) => [
    Number.parseFloat(span.style.left),
    Number.parseFloat(span.style.top),
  ];
  const [a, b, c, d] = cells.map(position);
  // Columns share their left edges, rows their tops.
  expect(a![1]).toBeCloseTo(b![1]!, 6);
  expect(c![1]).toBeCloseTo(d![1]!, 6);
  expect(c![1]! - a![1]!).toBeGreaterThan(0);
  expect(b![0]! - a![0]!).toBeGreaterThan(0);
  expect(Math.abs(c![0]! - a![0]!)).toBeLessThan(1);
});

for (const [kind, wash] of [
  ['ins', '--doc-revision-insertion-wash'],
  ['del', '--doc-revision-deletion-wash'],
] as const) {
  test(`a tracked ${kind === 'ins' ? 'insertion' : 'deletion'} washes the hit area of an equation, not its host`, () => {
    // `w:ins` / `w:del` (17.13.5.18, 17.13.5.14) around an `m:oMath`: the host spans the painted
    // box, which can be taller than the line, so the wash goes on the line-extent hit area.
    const { container } = layoutAndPaint(
      `<w:p><w:r><w:t>A</w:t></w:r><w:${kind} w:id="1" w:author="Ada" w:date="2026-01-01T00:00:00Z">` +
        `${supported}</w:${kind}></w:p>`
    );
    const host = container.querySelector<HTMLElement>('[data-docx-equation]')!;
    expect(host.dataset.revisionKind).toBe(kind === 'ins' ? 'insert' : 'delete');
    expect(host.style.backgroundColor).toBe('');
    const hit = host.querySelector<HTMLElement>(':scope > .docx-equation-hit')!;
    expect(hit.style.backgroundColor).toBe(`var(${wash})`);
  });
}

test('on a shaped line an equation keeps its painted box and its advance in flow', () => {
  // A right-to-left run (`w:rtl`, 17.3.2.30) makes the line place each span; the equation
  // host still spans its painted box, and its margins give back the line-extent advance.
  const { container, layout } = layoutAndPaint(
    `<w:p><w:r><w:rPr><w:rtl/></w:rPr><w:t>שלום</w:t></w:r>${supported}</w:p>`
  );
  const line = linesOf(layout)[0]!;
  const span = line.spans.find((candidate) => candidate.equation)!;
  const host = container.querySelector<HTMLElement>('[data-docx-equation]')!;
  expect(container.querySelector<HTMLElement>('[data-docx-bidi]')).not.toBeNull();
  expect(host.style.position).toBe('relative');
  expect(host.style.left).not.toBe('');
  const px = (value: string) => parseFloat(value) || 0;
  const flowWidth = px(host.style.width) + px(host.style.marginLeft) + px(host.style.marginRight);
  expect(flowWidth).toBeCloseTo(span.box.width, 6);
  // The hit area keeps the line extent inside the larger host.
  const hit = host.querySelector<HTMLElement>(':scope > .docx-equation-hit')!;
  expect(px(hit.style.width)).toBeCloseTo(span.equation!.geometry.box.width, 6);
});

test('a drop-down button sits beside the frame drawn around a tall equation', () => {
  // A `w:dropDownList` control (17.5.2.15) around a fraction: the frame takes the painted box,
  // which is taller than the line band, and the button is centred on that frame.
  // Glyph ink 2 em above the baseline and 4pt past the advance: taller and wider than the band.
  const fixed = createFixedMeasurer(6, 14);
  const inked: TextMeasurer = {
    ...fixed,
    textOutline: (text, style) => ({
      path: null,
      ink: {
        left: 0,
        top: -style.fontSizePt * 2,
        right: fixed.measure(text, style) + 4,
        bottom: style.fontSizePt * 0.2,
      },
    }),
  };
  const { container } = layoutAndPaint(
    '<w:p><w:sdt><w:sdtPr><w:dropDownList><w:listItem w:value="a"/></w:dropDownList></w:sdtPr>' +
      `<w:sdtContent>${supported}</w:sdtContent></w:sdt></w:p>`,
    inked
  );
  const frame = container.querySelector<HTMLElement>('.docx-content-control-boundary')!;
  const widget = container.querySelector<HTMLElement>('.docx-content-control-widget')!;
  const px = (value: string) => parseFloat(value) || 0;
  const frameTop = px(frame.style.top);
  const frameHeight = px(frame.style.height);
  const size = px(widget.style.height);
  expect(px(widget.style.left)).toBeGreaterThanOrEqual(
    px(frame.style.left) + px(frame.style.width)
  );
  expect(px(widget.style.top)).toBeCloseTo(frameTop + Math.max(0, (frameHeight - size) / 2), 6);
});
