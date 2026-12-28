// Bounded checks for an `EquationExpression` that a caller supplies to replace an equation.
//
// The value comes from outside the engine, so it is treated as untrusted: the walk accepts
// only plain data, bounds its work before it reads arrays, and checks every string as XML
// text before the writer puts it into an `m:t` text or an `m:val` attribute.

import type { EquationExpression } from './omml-equation-expression.ts';
import type { ResolvedOmmlLimits } from './omml-equation.ts';
import { MAX_EQUATION_MATRIX_COLUMNS, MAX_EQUATION_MATRIX_ROWS } from './omml-structure-support.ts';
import { isValidXmlText } from './sinks.ts';

/**
 * Why a supplied expression cannot replace an equation. It reaches the caller as the `detail`
 * of a refused `setMathEquation` (in the store result and the binding `TreeApplyResult`), as
 * the `rejection` of `EquationOps.can(id, 'replaceExpression', expression)`, and as the
 * `rejection` of a refused `EquationOps.applyEquation`.
 *
 * - `invalid-expression`: the value is not an `EquationExpression` (an unknown `kind`, a
 *   missing or mistyped field, or a value that is not plain data, such as a getter, a hidden
 *   field, or a symbol key).
 * - `invalid-xml-text`: a string holds a character that XML text cannot carry.
 * - `depth-limit`, `node-limit`, `text-limit`: the expression, or the OMML written from it,
 *   is larger than the equation limits (`DEFAULT_OMML_LIMITS`). The node limit counts the
 *   written OMML elements, which outnumber the expression nodes.
 * - `ragged-matrix`: the rows of a matrix hold different numbers of cells. A matrix
 *   (`m:m`, ECMA-376 Part 1, 22.1.2.60) draws only with rows of the same length.
 * - `matrix-size`: a matrix has more than 64 rows or 64 columns, or an equation array more
 *   than 64 rows, which the editor cannot draw.
 * - `run-format`: a text `format` that the write cannot copy from a run of the equation. No
 *   run has that format, or the formatted runs differ in markup that no format holds, such as
 *   `w:lang`, so a copy could move that markup to another text.
 * - `unwritable`: the expression holds content that the writer cannot write so that it reads
 *   back the same, such as `controlProperties`, a `fallback`, or a property value outside its
 *   OMML simple type.
 *
 * @public
 */
export type EquationExpressionRejection =
  | 'invalid-expression'
  | 'invalid-xml-text'
  | 'depth-limit'
  | 'node-limit'
  | 'text-limit'
  | 'ragged-matrix'
  | 'matrix-size'
  | 'run-format'
  | 'unwritable';

const CHILD_FIELDS: Readonly<Record<string, readonly string[]>> = {
  bar: ['body'],
  borderBox: ['body'],
  fraction: ['numerator', 'denominator'],
  radical: ['radicand', 'degree'],
  script: ['base', 'subscript', 'superscript'],
  nary: ['body', 'lowerLimit', 'upperLimit'],
  function: ['name', 'argument'],
  limit: ['base', 'limit'],
  accent: ['base'],
  groupCharacter: ['base'],
  phantom: ['body'],
};
const REQUIRED_CHILDREN: Readonly<Record<string, readonly string[]>> = {
  bar: ['body'],
  borderBox: ['body'],
  fraction: ['numerator', 'denominator'],
  radical: ['radicand'],
  script: ['base'],
  nary: ['body'],
  function: ['name', 'argument'],
  limit: ['base', 'limit'],
  accent: ['base'],
  groupCharacter: ['base'],
  phantom: ['body'],
};
const KINDS = new Set([
  'row',
  'text',
  'fallback',
  'delimiter',
  'matrix',
  'equationArray',
  ...Object.keys(CHILD_FIELDS),
]);

/** Keys that would reach an object prototype if a copy assigned them. */
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Set a field of a copy as an own data property, never through a prototype setter. */
function put(copy: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(copy, key, {
    value,
    enumerable: true,
    writable: false,
    configurable: false,
  });
}

class Rejected extends Error {
  constructor(readonly reason: EquationExpressionRejection) {
    super(reason);
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

class ExpressionWalk {
  private nodes = 0;
  private values = 0;
  private textLength = 0;

  constructor(private readonly limits: ResolvedOmmlLimits) {}

  private count(): void {
    this.values += 1;
    // Property records of one node are small; this bound only stops hostile input early.
    if (this.values > this.limits.maxNodes * 16) throw new Rejected('node-limit');
  }

  /** A frozen copy of plain data inside an expression node. */
  data(value: unknown, depth: number): unknown {
    this.count();
    if (depth > this.limits.maxDepth * 4) throw new Rejected('depth-limit');
    if (typeof value === 'string') {
      // Property strings, such as delimiter characters, become attribute values.
      if (value.length > this.limits.maxTextLength) throw new Rejected('text-limit');
      if (!isValidXmlText(value)) throw new Rejected('invalid-xml-text');
      return value;
    }
    if (value === undefined || typeof value === 'number' || typeof value === 'boolean') {
      return value;
    }
    const entries = this.list(value);
    if (entries) return Object.freeze(entries.map((entry) => this.data(entry, depth + 1)));
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of this.fields(value)) put(copy, key, this.data(entry, depth + 1));
    return Object.freeze(copy);
  }

  /**
   * The own fields of a plain record, read once each. A getter, a hidden (non-enumerable)
   * field, or a symbol key makes the value something other than plain data.
   */
  private fields(value: unknown): readonly [string, unknown][] {
    if (!isRecord(value)) throw new Rejected('invalid-expression');
    const keys = Reflect.ownKeys(value);
    if (keys.length > this.limits.maxNodes * 16) throw new Rejected('node-limit');
    return keys.map((key) => {
      this.count();
      const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
      if (typeof key !== 'string' || PROTOTYPE_KEYS.has(key)) {
        throw new Rejected('invalid-expression');
      }
      if (!descriptor || !('value' in descriptor)) {
        throw new Rejected('invalid-expression');
      }
      if (!descriptor.enumerable) throw new Rejected('invalid-expression');
      return [key, descriptor.value as unknown];
    });
  }

  /** Text that the writer puts into `m:t`, counted against the equation text limit. */
  private text(value: unknown): string {
    if (typeof value !== 'string') throw new Rejected('invalid-expression');
    if (!isValidXmlText(value)) throw new Rejected('invalid-xml-text');
    this.textLength += value.length;
    if (this.textLength > this.limits.maxTextLength) throw new Rejected('text-limit');
    return value;
  }

  /** The elements of a plain array, read once each after its length is bounded. */
  private list(
    value: unknown,
    limit = this.limits.maxNodes,
    over: EquationExpressionRejection = 'node-limit'
  ): readonly unknown[] | null {
    if (!Array.isArray(value)) return null;
    const length = Reflect.getOwnPropertyDescriptor(value, 'length')?.value as unknown;
    if (typeof length !== 'number') throw new Rejected('invalid-expression');
    if (length > limit) throw new Rejected(over);
    return Array.from({ length }, (_, index) => {
      const descriptor = Reflect.getOwnPropertyDescriptor(value, index);
      if (!descriptor || !('value' in descriptor)) throw new Rejected('invalid-expression');
      return descriptor.value as unknown;
    });
  }

  private items(
    value: unknown,
    limit?: number,
    over?: EquationExpressionRejection
  ): readonly unknown[] {
    const items = this.list(value, limit, over);
    if (!items) throw new Rejected('invalid-expression');
    return items;
  }

  /**
   * A frozen copy of one expression node. Depth follows the projection: a matrix cell sits
   * two levels below its matrix (`m:mr`, then `m:e`), every other child one level below.
   */
  expression(value: unknown, depth: number): EquationExpression {
    if (depth > this.limits.maxDepth) throw new Rejected('depth-limit');
    this.nodes += 1;
    if (this.nodes > this.limits.maxNodes) throw new Rejected('node-limit');
    const fields = this.fields(value);
    const kind = fields.find(([field]) => field === 'kind')?.[1];
    if (typeof kind !== 'string' || !KINDS.has(kind)) throw new Rejected('invalid-expression');
    // A fallback is text that stands for content outside the expression model: it never reads
    // back as itself, whatever its length or characters.
    if (kind === 'fallback') throw new Rejected('unwritable');
    const children = new Set(CHILD_FIELDS[kind] ?? []);
    if (kind === 'row' || kind === 'delimiter') children.add('items');
    if (kind === 'matrix' || kind === 'equationArray') children.add('rows');
    const copy: Record<string, unknown> = {};
    for (const [field, entry] of fields) {
      if (kind === 'text' && field === 'value') {
        put(copy, field, this.text(entry));
      } else if (kind === 'fallback' && field === 'text') {
        put(copy, field, this.text(entry));
      } else if (!children.has(field)) {
        put(copy, field, this.data(entry, depth + 1));
      } else if (field === 'items') {
        const items = this.items(entry).map((item) => this.expression(item, depth + 1));
        put(copy, field, Object.freeze(items));
      } else if (field === 'rows' && kind === 'equationArray') {
        const rows = this.items(entry, MAX_EQUATION_MATRIX_ROWS, 'matrix-size').map((row) =>
          this.expression(row, depth + 1)
        );
        if (rows.length === 0) throw new Rejected('invalid-expression');
        put(copy, field, Object.freeze(rows));
      } else if (field === 'rows') {
        const rows = this.items(entry, MAX_EQUATION_MATRIX_ROWS, 'matrix-size').map((row) =>
          Object.freeze(
            this.items(row, MAX_EQUATION_MATRIX_COLUMNS, 'matrix-size').map((cell) =>
              this.expression(cell, depth + 2)
            )
          )
        );
        if (rows.some((row) => row.length !== rows[0]!.length)) {
          throw new Rejected('ragged-matrix');
        }
        put(copy, field, Object.freeze(rows));
      } else if (entry !== undefined) {
        put(copy, field, this.expression(entry, depth + 1));
      }
    }
    for (const field of REQUIRED_CHILDREN[kind] ?? []) {
      if (copy[field] === undefined) throw new Rejected('invalid-expression');
    }
    if (kind === 'text' && typeof copy.value !== 'string') throw new Rejected('invalid-expression');
    if (kind === 'fallback' && typeof copy.text !== 'string')
      throw new Rejected('invalid-expression');
    if ((kind === 'row' || kind === 'delimiter') && !Array.isArray(copy.items)) {
      throw new Rejected('invalid-expression');
    }
    if ((kind === 'matrix' || kind === 'equationArray') && !Array.isArray(copy.rows)) {
      throw new Rejected('invalid-expression');
    }
    return Object.freeze(copy) as unknown as EquationExpression;
  }
}

/** A frozen plain copy of a checked expression, or the reason it was refused. */
export type CheckedEquationExpression =
  | { readonly ok: true; readonly expression: EquationExpression }
  | { readonly ok: false; readonly reason: EquationExpressionRejection };

/**
 * Check that `value` is plain expression data within `limits`, and copy it. The writer reads
 * only the copy, so a value that changes after the check cannot reach it. The round trip in
 * {@link sameEquationExpression} decides whether the copy is writable.
 */
export function checkEquationExpression(
  value: unknown,
  limits: ResolvedOmmlLimits
): CheckedEquationExpression {
  try {
    return { ok: true, expression: new ExpressionWalk(limits).expression(value, 1) };
  } catch (error) {
    // A proxy trap that throws makes the value unusable, not the engine.
    return { ok: false, reason: error instanceof Rejected ? error.reason : 'invalid-expression' };
  }
}

/** Fields that the replaced equation's default formatting supplies when the input omits them. */
const CARRIED_FIELDS = new Set(['fontSizePt', 'controlFontSizePt']);

/** A row of one item reads as that item, and nested rows read as one row. */
function normalized(expression: EquationExpression): EquationExpression {
  if (expression.kind !== 'row') return expression;
  const items = expression.items.flatMap((item) => {
    const inner = normalized(item);
    return inner.kind === 'row' ? inner.items : [inner];
  });
  return items.length === 1 ? items[0]! : { kind: 'row', items };
}

function sameValue(input: unknown, written: unknown): boolean {
  if (Array.isArray(input) || Array.isArray(written)) {
    return (
      Array.isArray(input) &&
      Array.isArray(written) &&
      input.length === written.length &&
      input.every((item, index) => sameValue(item, written[index]))
    );
  }
  if (isRecord(input) && isRecord(written)) {
    const left = typeof input.kind === 'string' ? normalized(input as EquationExpression) : input;
    const right =
      typeof written.kind === 'string' ? normalized(written as EquationExpression) : written;
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    for (const key of keys) {
      const mine = (left as Record<string, unknown>)[key];
      const theirs = (right as Record<string, unknown>)[key];
      if (mine === undefined && CARRIED_FIELDS.has(key)) continue;
      if (!sameValue(mine, theirs)) return false;
    }
    return true;
  }
  return Object.is(input, written);
}

/**
 * Whether `written`, an expression read from OMML, holds everything in `input`. A row of one
 * item equals that item. `fontSizePt` and `controlFontSizePt` that `input` omits come from the
 * default formatting of the replaced equation, so they may differ. Pass an equation's current
 * expression as `written` to tell whether writing `input` would change the equation.
 *
 * @internal
 */
export function sameEquationExpression(
  input: EquationExpression,
  written: EquationExpression
): boolean {
  return sameValue(normalized(input), normalized(written));
}
