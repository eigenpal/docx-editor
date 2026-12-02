// Bounded parser for the compact linear-math subset that equation replacement accepts.
//
// Matrices (`m:m`, ECMA-376 Part 1, 22.1.2.60) use a narrow notation: `■(a&b@c&d)`, with `&`
// between the cells (`m:e`) of a row and `@` between the rows (`m:mr`, 22.1.2.69). A matrix
// starts only at `■(`, or at its ASCII spelling `\matrix(`, so no other input changes meaning.
// A delimiter (`m:d`, 22.1.2.24) around a matrix is recognized only when an opening fence comes
// right before the matrix and the matching closing fence comes right after it: `(■(…))`,
// `[■(…)]`, `|■(…)|`, or `‖■(…)‖`. The fences become `m:begChr` and `m:endChr` (22.1.2.10,
// 22.1.2.33). Braces keep their grouping meaning, and every other fence character stays text.
// Inside a cell, `(` and `)` must balance, and `&`, `@`, and an unbalanced `)` end the cell.

import type { EquationExpression } from './omml-equation-expression.ts';
import type { LinearMathRejection, ResolvedOmmlLimits } from './omml-equation.ts';
import { MAX_EQUATION_MATRIX_COLUMNS, MAX_EQUATION_MATRIX_ROWS } from './omml-structure-support.ts';
import { isValidXmlText } from './sinks.ts';

/** A rejection of compact input, with its reason. @internal */
export class LinearMathError extends Error {
  constructor(readonly reason: LinearMathRejection) {
    super(reason);
  }
}

/** The fences that compact syntax spells around a matrix: opening → closing. */
export const COMPACT_MATRIX_FENCES: ReadonlyMap<string, string> = new Map([
  ['(', ')'],
  ['[', ']'],
  ['|', '|'],
  ['‖', '‖'],
]);

/** Where a matrix starts: `■(`. */
export const COMPACT_MATRIX_START = '■(';
/** The ASCII spelling of {@link COMPACT_MATRIX_START}, for input. The renderer writes `■(`. */
export const COMPACT_MATRIX_ALIAS = '\\matrix(';

/** The length of the matrix start at `index` of `input`, or 0 when no matrix starts there. */
export function compactMatrixStartAt(input: string, index: number): number {
  if (input.startsWith(COMPACT_MATRIX_START, index)) return COMPACT_MATRIX_START.length;
  if (input.startsWith(COMPACT_MATRIX_ALIAS, index)) return COMPACT_MATRIX_ALIAS.length;
  return 0;
}

class LinearMathParser {
  private index = 0;
  private nodes = 0;
  /** One open-parenthesis count per matrix cell that is being read, innermost last. */
  private readonly cells: number[] = [];
  /**
   * Matrices already read, by start index: a fence that finds no closing partner reads its
   * matrix again as plain content, and this keeps nested failed fences linear.
   */
  private readonly matrices = new Map<
    number,
    { expression: EquationExpression; end: number; nodes: number }
  >();

  constructor(
    private readonly input: string,
    private readonly limits: ResolvedOmmlLimits
  ) {}

  parse(): EquationExpression {
    if (this.input.length === 0) throw new LinearMathError('empty');
    if (this.input.length > this.limits.maxTextLength) throw new LinearMathError('text-limit');
    if (!isValidXmlText(this.input)) throw new LinearMathError('invalid-xml-text');
    const expression = this.sequence(undefined, 1);
    if (this.index !== this.input.length) throw new LinearMathError('invalid-syntax');
    return expression;
  }

  private make<T extends EquationExpression>(expression: T, depth: number): T {
    if (depth > this.limits.maxDepth) throw new LinearMathError('depth-limit');
    this.nodes += 1;
    if (this.nodes > this.limits.maxNodes) throw new LinearMathError('node-limit');
    return Object.freeze(expression);
  }

  private sequence(stop: '}' | ']' | 'cell' | undefined, depth: number): EquationExpression {
    if (depth > this.limits.maxDepth) throw new LinearMathError('depth-limit');
    const children: EquationExpression[] = [];
    while (this.index < this.input.length && this.input[this.index] !== stop) {
      if (stop === 'cell' && this.cellEndsAt(this.index)) break;
      if (this.input[this.index] === '}' || this.input[this.index] === ']') {
        throw new LinearMathError('invalid-syntax');
      }
      children.push(this.scripted(depth + 1));
    }
    if (stop !== undefined && stop !== 'cell') {
      if (this.input[this.index] !== stop) throw new LinearMathError('invalid-syntax');
      this.index += 1;
    }
    if (children.length === 0) return this.make({ kind: 'row', items: Object.freeze([]) }, depth);
    return children.length === 1
      ? children[0]!
      : this.make({ kind: 'row', items: Object.freeze(children) }, depth);
  }

  private scripted(depth: number): EquationExpression {
    const groupedBase = this.input[this.index] === '{';
    let base = this.primary(depth + 1);
    let prefix: EquationExpression | undefined;
    let subscript: EquationExpression | undefined;
    let superscript: EquationExpression | undefined;
    while (this.input[this.index] === '^' || this.input[this.index] === '_') {
      const marker = this.input[this.index++]!;
      const operand = this.scriptOperand(depth + 1);
      if (marker === '^') {
        if (superscript) throw new LinearMathError('invalid-syntax');
        superscript = operand;
      } else {
        if (subscript) throw new LinearMathError('invalid-syntax');
        subscript = operand;
      }
    }
    if (subscript || superscript) {
      if (!groupedBase && base.kind === 'text') {
        const characters = Array.from(base.value);
        if (characters.length > 1) {
          prefix = this.make({ kind: 'text', value: characters.slice(0, -1).join('') }, depth + 1);
          base = this.make({ kind: 'text', value: characters.at(-1)! }, depth + 1);
        }
      }
      base = this.make(
        {
          kind: 'script',
          base,
          ...(subscript === undefined ? {} : { subscript }),
          ...(superscript === undefined ? {} : { superscript }),
        },
        depth
      );
    }
    return prefix ? this.make({ kind: 'row', items: [prefix, base] }, depth) : base;
  }

  private scriptOperand(depth: number): EquationExpression {
    if (this.input[this.index] === '{') return this.braced(depth + 1);
    // An unbraced operand is one character, so `x^■(a)` would raise only `■` and leave `(a)` as
    // text. A matrix, fenced or not, must be braced as a script operand: `x^{■(a)}`.
    if (compactMatrixStartAt(this.input, this.index) > 0 || this.fenceBeforeMatrix(this.index)) {
      throw new LinearMathError('invalid-syntax');
    }
    const value = this.codePoint();
    if (value === null || '^_{}[]'.includes(value)) throw new LinearMathError('invalid-syntax');
    return this.make({ kind: 'text', value }, depth);
  }

  private braced(depth: number): EquationExpression {
    if (this.input[this.index] !== '{') throw new LinearMathError('invalid-syntax');
    this.index += 1;
    const expression = this.sequence('}', depth + 1);
    if (expression.kind === 'row' && expression.items.length === 0) {
      throw new LinearMathError('invalid-syntax');
    }
    return expression;
  }

  private primary(depth: number): EquationExpression {
    const fenced = this.fencedMatrix(depth);
    if (fenced) return fenced;
    if (compactMatrixStartAt(this.input, this.index) > 0) return this.matrix(depth);
    if (this.input[this.index] === '{') {
      const numerator = this.braced(depth + 1);
      if (this.input[this.index] === '/' && this.input[this.index + 1] === '{') {
        this.index += 1;
        const denominator = this.braced(depth + 1);
        return this.make({ kind: 'fraction', numerator, denominator }, depth);
      }
      return numerator;
    }
    if (this.input[this.index] === '√') {
      this.index += 1;
      let degree: EquationExpression | undefined;
      if (this.input[this.index] === '[') {
        this.index += 1;
        degree = this.sequence(']', depth + 1);
        if (degree.kind === 'row' && degree.items.length === 0) {
          throw new LinearMathError('invalid-syntax');
        }
      }
      if (this.input[this.index] !== '{') throw new LinearMathError('invalid-syntax');
      return this.make(
        {
          kind: 'radical',
          radicand: this.braced(depth + 1),
          ...(degree === undefined ? {} : { degree }),
        },
        depth
      );
    }
    if (this.input[this.index] === '∑') {
      this.index += 1;
      let lowerLimit: EquationExpression | undefined;
      let upperLimit: EquationExpression | undefined;
      if (this.input[this.index] === '[') {
        this.index += 1;
        lowerLimit = this.sequence(']', depth + 1);
        if (lowerLimit.kind === 'row' && lowerLimit.items.length === 0) {
          throw new LinearMathError('invalid-syntax');
        }
      }
      if (this.input[this.index] === '^') {
        this.index += 1;
        if (this.input[this.index] !== '[') throw new LinearMathError('invalid-syntax');
        this.index += 1;
        upperLimit = this.sequence(']', depth + 1);
        if (upperLimit.kind === 'row' && upperLimit.items.length === 0) {
          throw new LinearMathError('invalid-syntax');
        }
      }
      if (this.input[this.index] !== '{') throw new LinearMathError('invalid-syntax');
      return this.make(
        {
          kind: 'nary',
          operator: '∑',
          body: this.braced(depth + 1),
          ...(lowerLimit === undefined ? {} : { lowerLimit }),
          ...(upperLimit === undefined ? {} : { upperLimit }),
        },
        depth
      );
    }
    const start = this.index;
    const cell = this.cells.length - 1;
    while (this.index < this.input.length) {
      const character = this.input[this.index]!;
      if ('{}[]^_√∑'.includes(character)) break;
      if (compactMatrixStartAt(this.input, this.index) > 0) break;
      // A fence before a matrix starts a delimiter; the first character is text either way.
      if (this.index > start && this.fenceBeforeMatrix(this.index)) break;
      if (cell >= 0) {
        if (this.cellEndsAt(this.index)) break;
        if (character === '(') this.cells[cell]! += 1;
        if (character === ')') this.cells[cell]! -= 1;
      }
      this.index += 1;
    }
    if (this.index === start) throw new LinearMathError('invalid-syntax');
    return this.make({ kind: 'text', value: this.input.slice(start, this.index) }, depth);
  }

  /** In a matrix cell: `&`, `@`, or a `)` that closes no `(` of the cell ends it. */
  private cellEndsAt(index: number): boolean {
    const character = this.input[index];
    return (
      character === '&' ||
      character === '@' ||
      (character === ')' && this.cells[this.cells.length - 1] === 0)
    );
  }

  private fenceBeforeMatrix(index: number): boolean {
    return (
      COMPACT_MATRIX_FENCES.has(this.input[index]!) &&
      compactMatrixStartAt(this.input, index + 1) > 0
    );
  }

  /** `■(cells)`: rows split by `@`, cells by `&`. Every row has the same number of cells. */
  private matrix(depth: number): EquationExpression {
    const start = this.index;
    const known = this.matrices.get(start);
    // Only a fence that finds no partner reads a matrix twice, and its first read is two
    // levels deeper than the second (`fencedMatrix` reads at `depth + 2`). The first read
    // therefore passed every depth check that this read makes, so the memo needs no depth.
    if (known) {
      this.nodes += known.nodes;
      if (this.nodes > this.limits.maxNodes) throw new LinearMathError('node-limit');
      this.index = known.end;
      return known.expression;
    }
    const nodes = this.nodes;
    const expression = this.readMatrix(depth);
    this.matrices.set(start, { expression, end: this.index, nodes: this.nodes - nodes });
    return expression;
  }

  private readMatrix(depth: number): EquationExpression {
    this.index += compactMatrixStartAt(this.input, this.index);
    const rows: EquationExpression[][] = [[]];
    for (;;) {
      this.cells.push(0);
      const cell = this.sequence('cell', depth + 2);
      const open = this.cells.pop();
      if (open !== 0) throw new LinearMathError('invalid-syntax');
      rows[rows.length - 1]!.push(cell);
      const separator = this.input[this.index++];
      if (separator === ')') break;
      if (separator === '@') rows.push([]);
      else if (separator !== '&') throw new LinearMathError('invalid-syntax');
    }
    if (rows.some((cells) => cells.length !== rows[0]!.length)) {
      throw new LinearMathError('ragged-matrix');
    }
    // The projection draws at most 64 rows and 64 columns; a larger matrix would be written
    // and then show only its text fallback.
    if (rows.length > MAX_EQUATION_MATRIX_ROWS || rows[0]!.length > MAX_EQUATION_MATRIX_COLUMNS) {
      throw new LinearMathError('matrix-size');
    }
    return this.make(
      {
        kind: 'matrix',
        rows: Object.freeze(rows.map((cells) => Object.freeze(cells))),
        columns: Object.freeze([]),
        baseJustification: 'center',
        hidePlaceholders: false,
        rowSpacing: Object.freeze({ rule: 0, value: 0 }),
        columnGap: Object.freeze({ rule: 0, value: 0 }),
        minColumnWidth: 0,
      },
      depth
    );
  }

  /**
   * A fence right before a matrix and its closing fence right after it: a delimiter around
   * the matrix. Otherwise null, with nothing read: the fence stays what it is today.
   */
  private fencedMatrix(depth: number): EquationExpression | null {
    if (!this.fenceBeforeMatrix(this.index)) return null;
    const opening = this.input[this.index]!;
    const closing = COMPACT_MATRIX_FENCES.get(opening)!;
    const start = this.index;
    const nodes = this.nodes;
    this.index += 1;
    const matrix = this.matrix(depth + 2);
    if (this.input[this.index] !== closing) {
      this.index = start;
      this.nodes = nodes;
      return null;
    }
    this.index += 1;
    return this.make(
      {
        kind: 'delimiter',
        opening,
        closing,
        separator: '|',
        items: Object.freeze([matrix]),
        grow: true,
        shape: 'centered',
      },
      depth
    );
  }

  private codePoint(): string | null {
    if (this.index >= this.input.length) return null;
    const point = this.input.codePointAt(this.index);
    if (point === undefined) return null;
    const value = String.fromCodePoint(point);
    this.index += value.length;
    return value;
  }
}

/**
 * Parse `input` into an expression within `limits`. Throws {@link LinearMathError} when the
 * input is outside the subset or the limits. @internal
 */
export function parseLinearMathExpression(
  input: string,
  limits: ResolvedOmmlLimits
): EquationExpression {
  return new LinearMathParser(input, limits).parse();
}
