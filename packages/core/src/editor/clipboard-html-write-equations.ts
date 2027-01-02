// Equations in the interop `text/html` flavour.
//
// Each `m:oMath` or `m:oMathPara` atom copies twice. Receivers read OMML from an
// `<!--[if gte msEquation 12]>` comment when the document root declares the `m` prefix;
// italic and bold variables travel as `<i>` and `<b>` wrappers, and run color as a span.
// Other receivers read the MathML in the downlevel `<![if !msEquation]>` block.
// All text and values are escaped, so no comment can close early, and node and depth
// limits bound the walk.
import { escapeXml, escapeXmlAttribute } from '../store/package/sinks.ts';
import { equationArrayParts } from '../store/package/omml-equation-structures.ts';
import {
  OFFICE_MATH_NAMESPACE_URI,
  equationMatrixColumnJustification,
  projectOmmlEquation,
  type EquationExpression,
} from '../store/package/omml-equation.ts';
import {
  isOmmlDisplay,
  isOmmlEquationAtom,
  projectOmmlDisplay,
} from '../store/package/omml-display.ts';
import { isEquationContentPart } from '../store/package/omml-run-format.ts';
import { mathOnOff } from '../store/package/omml-structure-support.ts';
import type { OoxmlNode } from '../store/package/ooxml-tree.ts';
import { WML_NAMESPACE_URI } from '../store/package/ooxml-shared.ts';

/** The namespace that clipboard HTML uses for the `m` prefix. */
export const DESKTOP_HTML_MATH_NAMESPACE = 'http://schemas.microsoft.com/office/2004/12/omml';
const MATHML_NAMESPACE = 'http://www.w3.org/1998/Math/MathML';

const MAX_NODES = 4096;
const MAX_DEPTH = 32;

interface Walk {
  left: number;
  failed: boolean;
}

function enter(walk: Walk, depth: number): boolean {
  if (walk.failed || depth > MAX_DEPTH || walk.left <= 0) {
    walk.failed = true;
    return false;
  }
  walk.left -= 1;
  return true;
}

function isMath(node: OoxmlNode, localName?: string): boolean {
  return (
    node.kind !== 'textValue' &&
    node.namespaceUri === OFFICE_MATH_NAMESPACE_URI &&
    (localName === undefined || node.localName === localName)
  );
}

function valueOf(node: OoxmlNode, namespaceUri: string): string | undefined {
  if (node.kind === 'textValue') return undefined;
  return node.attributes.find(
    (attribute) => attribute.localName === 'val' && attribute.namespaceUri === namespaceUri
  )?.value;
}

function textOf(node: OoxmlNode, walk: Walk, depth: number): string {
  if (!enter(walk, depth)) return '';
  if (node.kind === 'textValue') return node.value;
  let out = '';
  for (const child of node.children) out += textOf(child, walk, depth + 1);
  return out;
}

const NORMAL_TEXT_PROPERTIES = '<m:rPr><m:nor/></m:rPr>';

/** One math run with the clipboard formatting wrappers. */
function runHtml(run: OoxmlNode, walk: Walk, depth: number): string {
  if (run.kind === 'textValue') return '';
  let text = '';
  let segments: string[] | undefined;
  let style: string | undefined;
  let normal = false;
  let color: string | undefined;
  for (const child of run.children) {
    if (isMath(child, 't')) text += textOf(child, walk, depth + 1);
    else if (isEquationContentPart(child)) {
      // The external OMML cannot carry the w:contentPart relationship
      // (CT_Rel, §17.3.3.2). Keep a plain notice between the styled runs.
      if (!enter(walk, depth + 1)) return '';
      (segments ??= []).push(text);
      text = '';
    } else if (isMath(child, 'rPr') && child.kind !== 'textValue') {
      for (const property of child.children) {
        if (isMath(property, 'sty')) style = valueOf(property, OFFICE_MATH_NAMESPACE_URI);
        // m:nor (CT_OnOff, §22.1.2.74) can explicitly disable normal text.
        if (property.kind === 'generic' && isMath(property, 'nor')) normal = mathOnOff(property);
      }
    } else if (
      child.kind !== 'textValue' &&
      child.namespaceUri === WML_NAMESPACE_URI &&
      child.localName === 'rPr'
    ) {
      const colorNode = child.children.find(
        (property) => property.kind !== 'textValue' && property.localName === 'color'
      );
      const value = colorNode ? valueOf(colorNode, WML_NAMESPACE_URI) : undefined;
      if (value && /^[0-9A-Fa-f]{6}$/.test(value)) color = value.toUpperCase();
    }
  }
  // Without an italic wrapper anywhere in the equation, an unwrapped
  // variable can inherit math italics. State the upright style explicitly.
  const properties = normal
    ? NORMAL_TEXT_PROPERTIES
    : style === 'p' || style === 'b'
      ? `<m:rPr><m:sty m:val="${style}"/></m:rPr>`
      : '';
  const italic = !normal && (style === undefined || style === 'i' || style === 'bi');
  const bold = style === 'b' || style === 'bi';
  const styled = (value: string): string => {
    if (value.length === 0) return '';
    let html = `<m:r>${properties}${escapeXml(value)}</m:r>`;
    if (color !== undefined) html = `<span style="color:#${color}">${html}</span>`;
    if (italic) html = `<i>${html}</i>`;
    if (bold) html = `<b>${html}</b>`;
    return html;
  };
  if (!segments) return styled(text);
  segments.push(text);
  return segments.map(styled).join(`<m:r>${NORMAL_TEXT_PROPERTIES}[XML]</m:r>`);
}

function ommlHtml(node: OoxmlNode, walk: Walk, depth: number): string {
  if (node.kind === 'textValue' || !isMath(node) || !enter(walk, depth)) return '';
  if (node.localName === 'r') return runHtml(node, walk, depth);
  // The clipboard carries run properties as HTML wrappers, never as `m:ctrlPr` markup.
  if (node.localName === 'ctrlPr') return '';
  const value = valueOf(node, OFFICE_MATH_NAMESPACE_URI);
  const attribute = value === undefined ? '' : ` m:val="${escapeXmlAttribute(value)}"`;
  let inner = '';
  for (const child of node.children) inner += ommlHtml(child, walk, depth + 1);
  return inner.length > 0
    ? `<m:${node.localName}${attribute}>${inner}</m:${node.localName}>`
    : `<m:${node.localName}${attribute}/>`;
}

/**
 * The `mathcolor` attribute for a `w:color` (ISO/IEC 29500-1 17.3.2.6) or `m:ctrlPr` color:
 * six hex digits. `auto` and other values add nothing.
 */
function colorAttribute(color: string | undefined): string {
  return color !== undefined && /^[0-9A-Fa-f]{6}$/.test(color) ? ` mathcolor="#${color}"` : '';
}

type TextFormat = Extract<EquationExpression, { kind: 'text' }>['format'];

/**
 * Map m:scr (CT_Script, ECMA-376 Part 1 §22.1.2.94) and m:sty (CT_Style,
 * §22.1.2.111) to MathML. A single-letter identifier defaults to italic.
 */
function mathVariant(format: TextFormat): string {
  const script = format?.script;
  if (script === undefined || script === 'roman') {
    switch (format?.mathStyle) {
      case 'p':
        return ' mathvariant="normal"';
      case 'b':
        return ' mathvariant="bold"';
      case 'bi':
        return ' mathvariant="bold-italic"';
      default:
        return '';
    }
  }
  const bold = format?.mathStyle === 'b' || format?.mathStyle === 'bi';
  const italic = (format?.mathStyle ?? 'i') === 'i' || format?.mathStyle === 'bi';
  const variant =
    script === 'sans-serif'
      ? bold && italic
        ? 'sans-serif-bold-italic'
        : bold
          ? 'bold-sans-serif'
          : italic
            ? 'sans-serif-italic'
            : 'sans-serif'
      : bold && (script === 'script' || script === 'fraktur')
        ? `bold-${script}`
        : script;
  return ` mathvariant="${variant}"`;
}

function textTokens(text: string, attributes = ''): string {
  let out = '';
  for (const token of text.match(/\d+(?:\.\d+)?|\p{L}|\s+|./gu) ?? []) {
    if (/^\s+$/.test(token)) continue;
    const escaped = escapeXml(token);
    if (/^\d/.test(token)) out += `<mn${attributes}>${escaped}</mn>`;
    else if (/^\p{L}$/u.test(token)) out += `<mi${attributes}>${escaped}</mi>`;
    else out += `<mo${attributes}>${escaped}</mo>`;
  }
  return out;
}

function mathml(expression: EquationExpression, depth: number): string {
  if (depth > MAX_DEPTH) return '';
  const row = (inner: EquationExpression): string => `<mrow>${mathml(inner, depth + 1)}</mrow>`;
  switch (expression.kind) {
    case 'text': {
      const color = colorAttribute(expression.format?.color);
      return expression.format?.normalText
        ? `<mtext${color}>${escapeXml(expression.value)}</mtext>`
        : textTokens(expression.value, color + mathVariant(expression.format));
    }
    case 'fallback':
      return `<mtext>${escapeXml(expression.text)}</mtext>`;
    case 'row':
      return expression.items.map((item) => mathml(item, depth + 1)).join('');
    case 'bar': {
      const bar = `<mo${colorAttribute(expression.controlColor)}>¯</mo>`;
      return expression.position === 'top'
        ? `<mover accent="true">${row(expression.body)}${bar}</mover>`
        : `<munder accentunder="true">${row(expression.body)}${bar}</munder>`;
    }
    case 'borderBox': {
      const notation = [
        expression.hidden.top ? '' : 'top',
        expression.hidden.bottom ? '' : 'bottom',
        expression.hidden.left ? '' : 'left',
        expression.hidden.right ? '' : 'right',
        expression.strikes.horizontal ? 'horizontalstrike' : '',
        expression.strikes.vertical ? 'verticalstrike' : '',
        expression.strikes.bottomLeftToTopRight ? 'updiagonalstrike' : '',
        expression.strikes.topLeftToBottomRight ? 'downdiagonalstrike' : '',
      ]
        .filter(Boolean)
        .join(' ');
      return `<menclose notation="${notation}">${row(expression.body)}</menclose>`;
    }
    case 'delimiter': {
      const stretchy =
        (expression.grow ? '' : ' stretchy="false"') + colorAttribute(expression.controlColor);
      const fence = (character: string) =>
        character ? `<mo fence="true"${stretchy}>${escapeXml(character)}</mo>` : '';
      const separator = expression.separator
        ? `<mo separator="true"${stretchy}>${escapeXml(expression.separator)}</mo>`
        : '';
      return (
        `<mrow>${fence(expression.opening)}` +
        expression.items.map(row).join(separator) +
        `${fence(expression.closing)}</mrow>`
      );
    }
    case 'matrix': {
      // The first or last row sits on the baseline for `top` and `bottom`; MathML centers a
      // table on the math axis by default, as a centered matrix does.
      const align =
        expression.baseJustification === 'top'
          ? ' align="baseline 1"'
          : expression.baseJustification === 'bottom'
            ? ' align="baseline -1"'
            : '';
      const columns = expression.rows[0]!.map((_, index) =>
        equationMatrixColumnJustification(expression.columns, index)
      );
      const rows = expression.rows
        .map((cells) => `<mtr>${cells.map((cell) => `<mtd>${row(cell)}</mtd>`).join('')}</mtr>`)
        .join('');
      const columnAlign = columns.every((column) => column === 'center')
        ? ''
        : ` columnalign="${columns.join(' ')}"`;
      return `<mtable${align}${columnAlign}>${rows}</mtable>`;
    }
    case 'fraction':
      // `m:type` (22.1.2.118): noBar stacks without a rule; skw and lin set a slash.
      if (expression.type === 'skw' || expression.type === 'lin') {
        return `<mrow>${row(expression.numerator)}<mo>/</mo>${row(expression.denominator)}</mrow>`;
      }
      return `<mfrac${expression.type === 'noBar' ? ' linethickness="0"' : ''}>${row(expression.numerator)}${row(expression.denominator)}</mfrac>`;
    case 'equationArray': {
      // Each row splits at its ampersands (22.1.2.34): parts before an alignment point align
      // right, parts after it align left.
      const rows = expression.rows.map(equationArrayParts);
      const columns = Math.max(...rows.map((parts) => parts.length));
      const cells = rows
        .map(
          (parts) =>
            `<mtr>${parts.map((part) => `<mtd><mrow>${part.map((item) => mathml(item, depth + 1)).join('')}</mrow></mtd>`).join('')}</mtr>`
        )
        .join('');
      const columnAlign =
        columns > 1
          ? ` columnalign="${Array.from({ length: columns }, (_, index) => (index % 2 === 0 ? 'right' : 'left')).join(' ')}"`
          : '';
      return `<mtable${columnAlign}>${cells}</mtable>`;
    }
    case 'function':
      return `<mrow>${row(expression.name)}<mo>&#x2061;</mo>${row(expression.argument)}</mrow>`;
    case 'limit':
      return expression.position === 'lower'
        ? `<munder>${row(expression.base)}${row(expression.limit)}</munder>`
        : `<mover>${row(expression.base)}${row(expression.limit)}</mover>`;
    case 'accent':
      return `<mover accent="true">${row(expression.base)}<mo${colorAttribute(expression.controlColor)}>${escapeXml(expression.character)}</mo></mover>`;
    case 'groupCharacter': {
      const character = `<mo stretchy="true"${colorAttribute(expression.controlColor)}>${escapeXml(expression.character)}</mo>`;
      return expression.position === 'top'
        ? `<mover>${row(expression.base)}${character}</mover>`
        : `<munder>${row(expression.base)}${character}</munder>`;
    }
    case 'phantom':
      return expression.show
        ? row(expression.body)
        : `<mphantom>${row(expression.body)}</mphantom>`;
    case 'radical':
      return expression.degree === undefined
        ? `<msqrt>${row(expression.radicand)}</msqrt>`
        : `<mroot>${row(expression.radicand)}${row(expression.degree)}</mroot>`;
    case 'script': {
      const base = row(expression.base);
      if (expression.subscript && expression.superscript) {
        return `<msubsup>${base}${row(expression.subscript)}${row(expression.superscript)}</msubsup>`;
      }
      if (expression.subscript) return `<msub>${base}${row(expression.subscript)}</msub>`;
      if (expression.superscript) return `<msup>${base}${row(expression.superscript)}</msup>`;
      return base;
    }
    case 'nary': {
      // `m:grow` (22.1.2.43) makes the operator stretchy. A hidden limit (`m:subHide`,
      // 22.1.2.113; `m:supHide`, 22.1.2.115) does not appear, so the MathML leaves it out with
      // its content, and the OMML half of the copy keeps the source.
      const operator =
        `<mo${expression.grow ? ' stretchy="true"' : ''}${colorAttribute(expression.controlColor)}>` +
        `${escapeXml(expression.operator)}</mo>`;
      const lower =
        expression.lowerLimit && !expression.lowerLimitHidden ? row(expression.lowerLimit) : '';
      const upper =
        expression.upperLimit && !expression.upperLimitHidden ? row(expression.upperLimit) : '';
      const [both, under, over] =
        expression.limitLocation === 'subSup'
          ? ['msubsup', 'msub', 'msup']
          : ['munderover', 'munder', 'mover'];
      const scripted =
        lower && upper
          ? `<${both}>${operator}${lower}${upper}</${both}>`
          : lower
            ? `<${under}>${operator}${lower}</${under}>`
            : upper
              ? `<${over}>${operator}${upper}</${over}>`
              : operator;
      return `<mrow>${scripted}${row(expression.body)}</mrow>`;
    }
  }
}

/**
 * Interop HTML for one equation atom, or '' for any other node. The OMML half is dropped
 * when its walk exceeds the limits; the MathML half always travels.
 */
export function equationHtml(node: OoxmlNode): string {
  if (!isOmmlEquationAtom(node)) return '';
  const display = isOmmlDisplay(node);
  const projection = display ? projectOmmlDisplay(node) : projectOmmlEquation(node);
  const walk: Walk = { left: MAX_NODES, failed: false };
  const omml = ommlHtml(node, walk, 0);
  const fallback =
    projection === null
      ? ''
      : `<math xmlns="${MATHML_NAMESPACE}"${display ? ' display="block"' : ''}>` +
        `${mathml(projection.expression, 0)}</math>`;
  if (walk.failed || omml.length === 0) return fallback;
  return `<!--[if gte msEquation 12]>${omml}<![endif]--><![if !msEquation]>${fallback}<![endif]>`;
}

/** True when interop HTML carries equations, so its root must declare `m`. */
export function hasEquationHtml(html: string): boolean {
  return html.includes('<!--[if gte msEquation 12]>');
}
