// Structural allowlist for the bounded Office Math projection.
//
// Every structure accepts only its declared children and property values. Anything else keeps
// the bounded text fallback, so unknown source is never discarded by a projection.

import {
  equationControlPropertiesAreSupported,
  equationMathChild as namedChild,
  equationMathChildren as namedChildren,
  equationRunIsSupported as isSupportedRun,
  equationTextIsSupported,
} from './omml-run-format.ts';
import type { OoxmlGenericElementNode, OoxmlNode } from './ooxml-tree.ts';

const MATH = 'http://schemas.openxmlformats.org/officeDocument/2006/math';

type ChildCounts = Readonly<Record<string, { readonly min: number; readonly max: number }>>;

const OPTIONAL = Object.freeze({ min: 0, max: 1 });
const REQUIRED = Object.freeze({ min: 1, max: 1 });
const ABSENT = Object.freeze({ min: 0, max: 0 });

function isMathElement(node: OoxmlNode, localName?: string): node is OoxmlGenericElementNode {
  return (
    node.kind === 'generic' &&
    node.namespaceUri === MATH &&
    (localName === undefined || node.localName === localName)
  );
}

function hasOnlyMathChildren(node: OoxmlGenericElementNode, counts: ChildCounts): boolean {
  if (node.attributes.length > 0) return false;
  const seen = new Map<string, number>();
  for (const child of node.children) {
    if (!isMathElement(child) || !Object.hasOwn(counts, child.localName)) return false;
    seen.set(child.localName, (seen.get(child.localName) ?? 0) + 1);
  }
  return Object.entries(counts).every(([name, range]) => {
    const count = seen.get(name) ?? 0;
    return count >= range.min && count <= range.max;
  });
}

/** The `m:val` attribute of a math property element. */
export function mathVal(node: OoxmlGenericElementNode): string | undefined {
  return node.attributes.find(
    (attribute) => attribute.namespaceUri === MATH && attribute.localName === 'val'
  )?.value;
}

function hasOnlyMathVal(node: OoxmlGenericElementNode, accepted?: ReadonlySet<string>): boolean {
  if (node.children.length > 0 || node.attributes.length !== 1) return false;
  const value = mathVal(node);
  return value !== undefined && (accepted === undefined || accepted.has(value));
}

/**
 * Check one structure property element. `m:ctrlPr` is accepted beside the declared
 * properties when its run formatting is within the math run allowlist.
 */
function propertyIsSupported(
  property: OoxmlGenericElementNode | null,
  counts: ChildCounts,
  values: (property: OoxmlGenericElementNode) => boolean = () => true
): boolean {
  if (!property) return true;
  if (!hasOnlyMathChildren(property, { ...counts, ctrlPr: OPTIONAL })) return false;
  const control = namedChild(property, 'ctrlPr');
  return (
    (!control || equationControlPropertiesAreSupported(control, controlCharacters(property))) &&
    values(property)
  );
}

const CONTROL_CHARACTER_PROPERTIES: ReadonlySet<string> = new Set([
  'begChr',
  'sepChr',
  'endChr',
  'chr',
]);

/**
 * The characters a structure's properties name for its controls: delimiter characters and
 * the `m:chr` of an operator, accent, or group character. Defaults are never complex-script
 * characters, so only the named ones matter.
 */
function controlCharacters(property: OoxmlGenericElementNode): string {
  let characters = '';
  for (const child of property.children) {
    if (isMathElement(child) && CONTROL_CHARACTER_PROPERTIES.has(child.localName)) {
      characters += mathVal(child) ?? '';
    }
  }
  return characters;
}

/** True when the structure's property element carries `m:ctrlPr`. */
export function equationStructureHasControlProperties(
  node: OoxmlGenericElementNode,
  propertyName: string
): boolean {
  const property = namedChild(node, propertyName);
  return property !== null && namedChild(property, 'ctrlPr') !== null;
}

function containersSupported(node: OoxmlGenericElementNode, names: readonly string[]): boolean {
  return names.every((name) =>
    namedChildren(node, name).every((container) =>
      container.children.every(isSupportedExpressionNode)
    )
  );
}

const BAR_POSITIONS: ReadonlySet<string> = new Set(['top', 'bot']);
const FRACTION_TYPES: ReadonlySet<string> = new Set(['bar']);
const TRUE_VALUES: ReadonlySet<string> = new Set(['1', 'true', 'on']);
const NARY_LIMIT_LOCATIONS: ReadonlySet<string> = new Set(['undOvr', 'subSup']);
const ON_OFF_VALUES: ReadonlySet<string> = new Set(['0', '1', 'true', 'false', 'on', 'off']);

/** `m:borderBoxPr` flags; each is an on/off property. */
export const BORDER_BOX_FLAGS = Object.freeze([
  'hideTop',
  'hideBot',
  'hideLeft',
  'hideRight',
  'strikeH',
  'strikeV',
  'strikeBLTR',
  'strikeTLBR',
] as const);

/** The `m:dPr` properties that name one character. */
export const DELIMITER_CHARACTERS = Object.freeze(['begChr', 'sepChr', 'endChr'] as const);
/** The characters of an `m:d` whose `m:dPr` names none. */
export const DEFAULT_DELIMITER_CHARACTERS = Object.freeze({
  begChr: '(',
  sepChr: '|',
  endChr: ')',
});
const DELIMITER_SHAPES: ReadonlySet<string> = new Set(['centered', 'match']);

/** One character of an `m:d`: the `m:val` of its `m:dPr` property, or the default. */
export function delimiterCharacter(
  node: OoxmlGenericElementNode,
  name: (typeof DELIMITER_CHARACTERS)[number]
): string {
  const property = namedChild(node, 'dPr');
  const character = property ? namedChild(property, name) : null;
  return (character && mathVal(character)) ?? DEFAULT_DELIMITER_CHARACTERS[name];
}

/** A character property (`ST_Char`): one `m:val` of at most one character. */
function isCharacterProperty(node: OoxmlGenericElementNode): boolean {
  return hasOnlyMathVal(node) && [...mathVal(node)!].length <= 1;
}

/** An on/off property: a bare element, or one `m:val` from `ST_OnOff`. */
function isOnOffProperty(node: OoxmlGenericElementNode): boolean {
  if (node.children.length > 0) return false;
  return node.attributes.length === 0 || hasOnlyMathVal(node, ON_OFF_VALUES);
}

/** Whether an on/off property is on. A bare element is on. */
export function mathOnOff(node: OoxmlGenericElementNode | null): boolean {
  if (!node) return false;
  const value = mathVal(node);
  return value === undefined || TRUE_VALUES.has(value);
}

/** The on/off properties of `m:naryPr`. */
const NARY_FLAGS = Object.freeze(['grow', 'subHide', 'supHide'] as const);

/**
 * Whether an on/off property of an `m:nary`'s `m:naryPr` is on: `m:grow`, `m:subHide`, or
 * `m:supHide`. An absent property is off; a present one without `m:val` is on.
 */
export function naryFlag(
  node: OoxmlGenericElementNode,
  flag: (typeof NARY_FLAGS)[number]
): boolean {
  const property = namedChild(node, 'naryPr');
  return property !== null && mathOnOff(namedChild(property, flag));
}

/** The operator of an `m:nary` that names no `m:chr`. */
const DEFAULT_NARY_OPERATOR = '\u222b';

/** The `m:val` of one `m:naryPr` property of an `m:nary`, when present. */
export function naryProperty(node: OoxmlGenericElementNode, name: string): string | undefined {
  const property = namedChild(node, 'naryPr');
  return (property ? namedChild(property, name) : null)?.attributes.find(
    (attribute) => attribute.namespaceUri === MATH && attribute.localName === 'val'
  )?.value;
}

/** The operator an `m:nary` draws. Without `m:chr` it stands for an integral. */
export function naryOperator(node: OoxmlGenericElementNode): string {
  return naryProperty(node, 'chr') ?? DEFAULT_NARY_OPERATOR;
}

/**
 * The most rows a projected matrix may have. With the default work limits of the projection,
 * a matrix reaches its node limit first; this cap keeps the layout grid small whatever the
 * limits are.
 */
export const MAX_EQUATION_MATRIX_ROWS = 64;
/** The most columns a projected matrix may have; see {@link MAX_EQUATION_MATRIX_ROWS}. */
export const MAX_EQUATION_MATRIX_COLUMNS = 64;

const SPACING_RULES: ReadonlySet<string> = new Set(['0', '1', '2', '3', '4']);
const MATRIX_COLUMN_JUSTIFICATIONS: ReadonlySet<string> = new Set(['left', 'center', 'right']);
const MATRIX_BASE_JUSTIFICATIONS: ReadonlySet<string> = new Set(['top', 'center', 'bottom']);
const UNSIGNED_INTEGER_MAX = 4294967295;

/** A decimal `m:val` from 0 to `max`: `ST_UnSignedInteger`, or `ST_Integer255` from 1. */
function isIntegerProperty(node: OoxmlGenericElementNode, min: number, max: number): boolean {
  if (!hasOnlyMathVal(node)) return false;
  const value = mathVal(node)!;
  if (!/^[0-9]{1,10}$/.test(value)) return false;
  const number = Number(value);
  return number >= min && number <= max;
}

/**
 * `m:m` (`CT_M`, ECMA-376 Part 1, 22.1.2.60): `m:mPr` (`CT_MPr`, Part 1, 22.1.2.68), then
 * one or more `m:mr` rows (`CT_MR`, Part 1, 22.1.2.69) of one or more `m:e` cells. Each
 * `m:mc` (`CT_MC`, Part 1, 22.1.2.64) of `m:mcs` (Part 1, 22.1.2.67) holds `m:mcPr`
 * (`CT_MCPr`, Part 1, 22.1.2.66) with `m:count` (`ST_Integer255`, Part 1, 22.1.2.21) and
 * `m:mcJc` (`ST_XAlign`, Part 1, 22.1.2.65). `m:baseJc` (Part 1, 22.1.2.9) takes `top`,
 * `center`, or `bottom`; other `ST_YAlign` values keep the text fallback, as do the `inside`
 * and `outside` column justifications.
 */
function matrixIsSupported(node: OoxmlGenericElementNode): boolean {
  const rows = { min: 1, max: MAX_EQUATION_MATRIX_ROWS };
  if (!hasOnlyMathChildren(node, { mPr: OPTIONAL, mr: rows })) return false;
  // Every row holds the same number of cells. The placement of the cells of a shorter row is
  // not specified, so such a matrix keeps the text fallback.
  const sourceRows = namedChildren(node, 'mr');
  const columns = namedChildren(sourceRows[0]!, 'e').length;
  if (columns < 1 || columns > MAX_EQUATION_MATRIX_COLUMNS) return false;
  const rowsSupported = sourceRows.every(
    (row) =>
      hasOnlyMathChildren(row, { e: { min: columns, max: columns } }) &&
      containersSupported(row, ['e'])
  );
  if (!rowsSupported) return false;
  return propertyIsSupported(
    namedChild(node, 'mPr'),
    {
      baseJc: OPTIONAL,
      plcHide: OPTIONAL,
      rSpRule: OPTIONAL,
      cGpRule: OPTIONAL,
      rSp: OPTIONAL,
      cSp: OPTIONAL,
      cGp: OPTIONAL,
      mcs: OPTIONAL,
    },
    (property) => {
      const valid = (name: string, check: (child: OoxmlGenericElementNode) => boolean) => {
        const child = namedChild(property, name);
        return !child || check(child);
      };
      return (
        valid('baseJc', (child) => hasOnlyMathVal(child, MATRIX_BASE_JUSTIFICATIONS)) &&
        valid('plcHide', isOnOffProperty) &&
        ['rSpRule', 'cGpRule'].every((name) =>
          valid(name, (child) => hasOnlyMathVal(child, SPACING_RULES))
        ) &&
        ['rSp', 'cSp', 'cGp'].every((name) =>
          valid(name, (child) => isIntegerProperty(child, 0, UNSIGNED_INTEGER_MAX))
        ) &&
        valid('mcs', matrixColumnsAreSupported)
      );
    }
  );
}

function matrixColumnsAreSupported(columns: OoxmlGenericElementNode): boolean {
  if (!hasOnlyMathChildren(columns, { mc: { min: 1, max: MAX_EQUATION_MATRIX_COLUMNS } }))
    return false;
  return namedChildren(columns, 'mc').every((column) => {
    if (!hasOnlyMathChildren(column, { mcPr: OPTIONAL })) return false;
    const property = namedChild(column, 'mcPr');
    if (!property) return true;
    if (!hasOnlyMathChildren(property, { count: OPTIONAL, mcJc: OPTIONAL })) return false;
    const count = namedChild(property, 'count');
    const justification = namedChild(property, 'mcJc');
    return (
      (!count || isIntegerProperty(count, 1, 255)) &&
      (!justification || hasOnlyMathVal(justification, MATRIX_COLUMN_JUSTIFICATIONS))
    );
  });
}

/** True when every node belongs to the projected Office Math subset. */
export function isSupportedExpressionNode(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return true;
  if (!isMathElement(node)) return false;
  if (node.localName === 'r') return isSupportedRun(node);
  if (node.localName === 't') return equationTextIsSupported(node);
  if (node.localName === 'bar') {
    return (
      hasOnlyMathChildren(node, { barPr: OPTIONAL, e: REQUIRED }) &&
      propertyIsSupported(namedChild(node, 'barPr'), { pos: OPTIONAL }, (property) => {
        const position = namedChild(property, 'pos');
        return !position || hasOnlyMathVal(position, BAR_POSITIONS);
      }) &&
      containersSupported(node, ['e'])
    );
  }
  if (node.localName === 'borderBox') {
    const counts = Object.fromEntries(BORDER_BOX_FLAGS.map((flag) => [flag, OPTIONAL]));
    return (
      hasOnlyMathChildren(node, { borderBoxPr: OPTIONAL, e: REQUIRED }) &&
      propertyIsSupported(namedChild(node, 'borderBoxPr'), counts, (property) =>
        BORDER_BOX_FLAGS.every((flag) => {
          const value = namedChild(property, flag);
          return !value || isOnOffProperty(value);
        })
      ) &&
      containersSupported(node, ['e'])
    );
  }
  if (node.localName === 'd') {
    return (
      hasOnlyMathChildren(node, { dPr: OPTIONAL, e: { min: 1, max: Number.MAX_SAFE_INTEGER } }) &&
      propertyIsSupported(
        namedChild(node, 'dPr'),
        {
          begChr: OPTIONAL,
          sepChr: OPTIONAL,
          endChr: OPTIONAL,
          grow: OPTIONAL,
          shp: OPTIONAL,
        },
        (property) => {
          const grow = namedChild(property, 'grow');
          const shape = namedChild(property, 'shp');
          return (
            DELIMITER_CHARACTERS.every((name) => {
              const character = namedChild(property, name);
              return !character || isCharacterProperty(character);
            }) &&
            (!grow || isOnOffProperty(grow)) &&
            (!shape || hasOnlyMathVal(shape, DELIMITER_SHAPES))
          );
        }
      ) &&
      containersSupported(node, ['e'])
    );
  }
  if (node.localName === 'm') return matrixIsSupported(node);
  if (node.localName === 'f') {
    return (
      hasOnlyMathChildren(node, { fPr: OPTIONAL, num: REQUIRED, den: REQUIRED }) &&
      propertyIsSupported(namedChild(node, 'fPr'), { type: OPTIONAL }, (property) => {
        const type = namedChild(property, 'type');
        return !type || hasOnlyMathVal(type, FRACTION_TYPES);
      }) &&
      containersSupported(node, ['num', 'den'])
    );
  }
  if (node.localName === 'rad') {
    if (!hasOnlyMathChildren(node, { radPr: OPTIONAL, deg: REQUIRED, e: REQUIRED })) return false;
    const degree = namedChildren(node, 'deg')[0]!;
    return (
      propertyIsSupported(namedChild(node, 'radPr'), { degHide: OPTIONAL }, (property) => {
        const hide = namedChild(property, 'degHide');
        return !hide || (degree.children.length === 0 && hasOnlyMathVal(hide, TRUE_VALUES));
      }) && containersSupported(node, ['deg', 'e'])
    );
  }
  if (node.localName === 'sSup' || node.localName === 'sSub' || node.localName === 'sSubSup') {
    const propertyName = `${node.localName}Pr`;
    return (
      hasOnlyMathChildren(node, {
        [propertyName]: OPTIONAL,
        e: REQUIRED,
        sub: node.localName === 'sSup' ? ABSENT : REQUIRED,
        sup: node.localName === 'sSub' ? ABSENT : REQUIRED,
      }) &&
      propertyIsSupported(namedChild(node, propertyName), {}) &&
      containersSupported(node, ['e', 'sub', 'sup'])
    );
  }
  if (node.localName === 'nary') {
    // `CT_NaryPr` (22.1.2.72): `m:chr`, `m:limLoc`, and the on/off `m:grow` (22.1.2.43),
    // `m:subHide` (22.1.2.113), and `m:supHide` (22.1.2.115).
    return (
      hasOnlyMathChildren(node, { naryPr: OPTIONAL, sub: OPTIONAL, sup: OPTIONAL, e: REQUIRED }) &&
      propertyIsSupported(
        namedChild(node, 'naryPr'),
        {
          chr: OPTIONAL,
          limLoc: OPTIONAL,
          grow: OPTIONAL,
          subHide: OPTIONAL,
          supHide: OPTIONAL,
        },
        (property) => {
          const character = namedChild(property, 'chr');
          const limitLocation = namedChild(property, 'limLoc');
          return (
            (!character || hasOnlyMathVal(character)) &&
            (!limitLocation || hasOnlyMathVal(limitLocation, NARY_LIMIT_LOCATIONS)) &&
            NARY_FLAGS.every((flag) => {
              const value = namedChild(property, flag);
              return !value || isOnOffProperty(value);
            })
          );
        }
      ) &&
      containersSupported(node, ['e', 'sub', 'sup'])
    );
  }
  return false;
}
