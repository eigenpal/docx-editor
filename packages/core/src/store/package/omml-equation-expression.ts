// The bounded expression tree that the OMML projection reads OMML into.

/**
 * Marks a structure whose property element carries `m:ctrlPr` operator run formatting that
 * compact replacement cannot reproduce.
 *
 * The source keeps those properties verbatim. Layout draws the operator glyphs with the
 * default math formatting. When every `m:ctrlPr` of the equation holds only default
 * formatting, no structure carries this mark: compact replacement writes the same control
 * properties back on each structure it emits.
 */
export interface EquationControlSource {
  /** The structure carries non-default `m:ctrlPr` properties, so compact replacement refuses it. */
  readonly controlProperties?: true;
  /**
   * Font size of the structure, in points. The source is the `w:sz` value of the run
   * properties in the structure's `m:ctrlPr`, which counts half-points.
   *
   * Layout sizes script offsets and bar strokes and gaps from this size, not from the size of
   * the runs inside the structure. When it is not set, those use the size of the text around
   * the equation. A script or fraction after the first atom of the equation takes its offsets
   * from the size of that first atom instead. Set whether or not the control properties are
   * default. Radicals and n-ary operators with limits below and above do not use it yet.
   */
  readonly controlFontSizePt?: number;
  /**
   * Color of the structure's control characters, from the `w:color` (ISO/IEC 29500-1
   * 17.3.2.6) of the run properties in its `m:ctrlPr` (22.1.2.23): six hex digits in upper
   * case. Layout draws the control characters in it: the n-ary operator, the fraction rule,
   * the radical sign and rule, the delimiter characters, the bar rule, and the box rules and
   * strikes. Arguments, limits, and a radical degree keep their own color. Not set when the
   * control names no color or `auto`, so the control characters take the text color.
   */
  readonly controlColor?: string;
  /**
   * Highlight of the structure's control characters, from the `w:highlight` (ISO/IEC 29500-1
   * 17.3.2.15) of the run properties in its `m:ctrlPr` (22.1.2.23): an `ST_HighlightColor`
   * name, or `none`. Layout fills the control characters with it. Not set when the control
   * names no highlight, so the control characters keep the highlight of the text around.
   */
  readonly controlHighlight?: string;
}

/**
 * Run shading from `w:shd` (`CT_Shd`, ISO/IEC 29500-1 17.3.2.32 and 17.3.5). Theme attributes
 * stay in the source. Layout reads the hex values that files carry beside them.
 */
export interface EquationRunShading {
  /** `w:val`: the `ST_Shd` pattern (17.18.78). */
  readonly pattern: string;
  /** `w:color`: the pattern color, six hex digits in upper case, or `auto`. */
  readonly color?: string;
  /** `w:fill`: the background color, six hex digits in upper case, or `auto`. */
  readonly fill?: string;
  /** `w:themeColor`: the theme color that the pattern color comes from. */
  readonly themeColor?: string;
}

/**
 * One equation (`m:oMath`, ECMA-376 Part 1, 22.1.2.77) as a bounded tree of plain data.
 *
 * Each `kind` stands for one OMML structure: `row` for a sequence, `text` for a run (`m:r`),
 * and `bar`, `fraction`, `radical`, `script` (sub- and superscripts), `nary`, `delimiter`,
 * `matrix`, and `borderBox` for the structure of that name. `fallback` stands for content
 * outside the model, as its plain text.
 *
 * Read the current tree from `SurfaceEquation.expression`. To change an equation, copy the
 * tree, change the structures or text that you need, and pass the copy to
 * `EquationOps.applyEquation`. `EquationOps.can(id, 'replaceExpression', copy)` checks the
 * copy without a write.
 *
 * Some fields only report source markup and cannot be written: `fallback` nodes and
 * `controlProperties`. The `format` of a text node can be written when a run of the same
 * equation already has that format: the write copies that run's properties. The copy is
 * refused as `run-format` when no run has the format, or when the formatted runs differ in
 * markup that no format holds, such as `w:lang`, so that markup never moves to another text.
 * To add text in an equation whose runs have formats, copy the `format` of a neighbor. Other
 * content is refused as `unwritable` (see `EquationExpressionRejection`). A write must also
 * read back as the same tree, so a value outside its OMML simple type is refused the same
 * way.
 *
 * @public
 */
export type EquationExpression =
  | { readonly kind: 'row'; readonly items: readonly EquationExpression[] }
  | {
      readonly kind: 'text';
      readonly value: string;
      /**
       * Authored font size of the run, in points. The source is the `w:sz` value of the
       * run properties (`w:rPr`), which counts half-points.
       *
       * Set only when every run of the equation holds the same default math formatting: the
       * Cambria Math font, italic, one size, and at most a language. Such runs have no
       * `format`, so compact replacement stays available and writes the same `w:rPr` back.
       * Otherwise the size is in `format.fontSizePt`. When neither field is set, the text
       * takes the size of the surrounding text. To read the size of any text expression,
       * use `format?.fontSizePt ?? fontSizePt`.
       */
      readonly fontSizePt?: number;
      /**
       * Source formatting of the run. Set when the run has its own supported formatting and
       * the equation does not use the uniform default math formatting. Compact replacement
       * refuses an equation that has a text expression with a `format`, because it cannot
       * write that formatting back.
       */
      readonly format?: {
        readonly fontFamily?: string;
        /**
         * Authored font size of the run, in points. The source is the `w:sz` value of the
         * run properties (`w:rPr`), which counts half-points. Set when the run has a
         * `format` and a `w:sz`. The top-level `fontSizePt` is not set in that case.
         */
        readonly fontSizePt?: number;
        readonly bold?: boolean;
        readonly italic?: boolean;
        readonly literal?: boolean;
        readonly normalText?: boolean;
        readonly mathStyle?: 'p' | 'b' | 'i' | 'bi';
        /**
         * Alphabet of the run from `m:scr` (ISO/IEC 29500-1 22.1.2.94, `ST_Script` 22.1.3.9).
         * Set when the run names a script; an absent `m:scr` means `roman`. The text keeps its
         * source characters. Layout draws letters and digits as their Mathematical
         * Alphanumeric Symbols (U+1D400 to U+1D7FF, with the Letterlike Symbols forms such as
         * `ℝ`) for this script and `mathStyle`. A character with no such form keeps its glyph.
         */
        readonly script?:
          'roman' | 'script' | 'fraktur' | 'double-struck' | 'sans-serif' | 'monospace';
        /**
         * Text color from `w:color` (ISO/IEC 29500-1 17.3.2.6): six hex digits in upper case,
         * or `auto`. The run draws the `w:val` color. An `auto` run takes the color of the
         * text around the equation.
         */
        readonly color?: string;
        /**
         * Highlight from `w:highlight` (ISO/IEC 29500-1 17.3.2.15): an `ST_HighlightColor`
         * name. `none` draws no highlight.
         */
        readonly highlight?: string;
        /**
         * Shading from `w:shd` (ISO/IEC 29500-1 17.3.2.32). The run draws it behind its text,
         * as body text does. A highlight draws over it.
         */
        readonly shading?: EquationRunShading;
      };
    }
  | ({
      readonly kind: 'bar';
      readonly body: EquationExpression;
      readonly position: 'top' | 'bottom';
    } & EquationControlSource)
  | ({
      readonly kind: 'fraction';
      readonly numerator: EquationExpression;
      readonly denominator: EquationExpression;
      /**
       * `m:type` (`ST_FType`, ISO/IEC 29500-1 22.1.2.118, 22.1.3.4) when it is not `bar`:
       * `skw` draws the numerator and denominator beside a diagonal slash, `lin` draws them on
       * one line with a slash, and `noBar` stacks them without a rule. Not set for a fraction
       * with a horizontal bar.
       */
      readonly type?: 'skw' | 'lin' | 'noBar';
    } & EquationControlSource)
  | ({
      readonly kind: 'radical';
      readonly radicand: EquationExpression;
      readonly degree?: EquationExpression;
    } & EquationControlSource)
  | ({
      readonly kind: 'script';
      readonly base: EquationExpression;
      readonly subscript?: EquationExpression;
      readonly superscript?: EquationExpression;
    } & EquationControlSource)
  | ({
      readonly kind: 'nary';
      /** The operator character from `m:chr`, or `∫` when the source names none. */
      readonly operator: string;
      readonly body: EquationExpression;
      readonly lowerLimit?: EquationExpression;
      readonly upperLimit?: EquationExpression;
      /**
       * Where the limits sit, from `m:limLoc`: `undOvr` below and above the operator, `subSup`
       * to its right as a subscript and superscript. Not set when the source names none.
       * Inline equations place the limits to the right either way. An `m:oMath` alone in its
       * paragraph is a display equation, as an `m:oMathPara` is, and follows this location.
       */
      readonly limitLocation?: 'undOvr' | 'subSup';
      /**
       * `m:grow` (ISO/IEC 29500-1 22.1.2.43) is on: the operator grows vertically to the
       * height of its operand. Compact replacement refuses it.
       */
      readonly grow?: true;
      /**
       * `m:subHide` (ISO/IEC 29500-1 22.1.2.113) is on: the lower limit does not appear. An
       * empty hidden limit takes no space. `lowerLimit` keeps the content of the source limit.
       * The subclause leaves such content open. Layout draws it at the start of the upper
       * limit, or of the body when the upper limit is hidden too. Compact replacement refuses
       * it.
       */
      readonly lowerLimitHidden?: true;
      /**
       * `m:supHide` (ISO/IEC 29500-1 22.1.2.115) is on: the upper limit does not appear. An
       * empty hidden limit takes no space. `upperLimit` keeps the content of the source limit.
       * Layout draws it at the start of the body. Compact replacement refuses it.
       */
      readonly upperLimitHidden?: true;
    } & EquationControlSource)
  | ({
      /**
       * `m:d`: arguments between an opening and a closing character, with a separator
       * character between arguments. Each character is the source `m:val`, or the default
       * (`(`, `)`, and `|`) when the source names none. An empty string draws nothing.
       */
      readonly kind: 'delimiter';
      readonly opening: string;
      readonly closing: string;
      readonly separator: string;
      /** The `m:e` arguments, in source order. There is at least one. */
      readonly items: readonly EquationExpression[];
      /**
       * `m:grow`: the characters stretch to the height of the arguments. An omitted `m:grow`
       * is on for a delimiter (ISO/IEC 29500-1). Only brackets, braces, and vertical bars grow.
       */
      readonly grow: boolean;
      /**
       * `m:shp`: `centered` characters cover the arguments evenly above and below the math
       * axis; `match` characters cover exactly the arguments.
       */
      readonly shape: 'centered' | 'match';
    } & EquationControlSource)
  | ({
      /**
       * `m:m` (`CT_M`, ECMA-376 Part 1, 22.1.2.60): cells in rows and columns. A matrix has
       * no characters of its own; an enclosing delimiter draws them.
       */
      readonly kind: 'matrix';
      /**
       * The `m:mr` rows, in source order, each with its `m:e` cells. There is at least one
       * row, and every row has the same number of cells, at least one. An empty cell is an
       * empty `row` expression. A matrix whose rows differ in length keeps the text fallback.
       */
      readonly rows: readonly (readonly EquationExpression[])[];
      /**
       * The `m:mc` column groups of `m:mcs`, in source order. Each group sets the
       * justification (`m:mcJc`) of the next `count` columns (`m:count`). Columns that no
       * group reaches are centered. Use {@link equationMatrixColumnJustification} to read the
       * justification of one column.
       */
      readonly columns: readonly EquationMatrixColumnGroup[];
      /**
       * `m:baseJc`: which part of the matrix sits on the baseline of the text around it.
       * `center` centers the ink of the cells on the math axis; `top` and `bottom` put the first
       * or the last row on the baseline.
       */
      readonly baseJustification: 'top' | 'center' | 'bottom';
      /**
       * `m:plcHide` (Part 1, 22.1.2.83): placeholders, which mark where text can be inserted,
       * do not appear. Layout keeps the room of a placeholder in an empty cell and draws no
       * placeholder in either state, because a cell does not take a caret in place.
       */
      readonly hidePlaceholders: boolean;
      /** `m:rSpRule` and `m:rSp`: the space between rows. */
      readonly rowSpacing: EquationMatrixSpacing;
      /** `m:cGpRule` and `m:cGp`: the gap between columns. */
      readonly columnGap: EquationMatrixSpacing;
      /** `m:cSp`: the least width of each column, in twentieths of a point. */
      readonly minColumnWidth: number;
    } & EquationControlSource)
  | ({
      /**
       * `m:borderBox`: the body inside a rectangle. A hidden edge draws no rule and keeps no
       * gap. Strikes cross the box horizontally, vertically, or along a diagonal.
       */
      readonly kind: 'borderBox';
      readonly body: EquationExpression;
      readonly hidden: EquationBoxEdges;
      readonly strikes: EquationBoxStrikes;
    } & EquationControlSource)
  | ({
      /**
       * `m:eqArr` (`CT_EqArr`, ISO/IEC 29500-1 22.1.2.34): one row per `m:e`, stacked. Within
       * a row, every odd `&` in the text of the row is an alignment point and every even `&`
       * a spacer; neither draws. The rows keep their `&` characters as text.
       */
      readonly kind: 'equationArray';
      /** The `m:e` rows, in source order. There is at least one. */
      readonly rows: readonly EquationExpression[];
      /**
       * `m:baseJc` (22.1.2.9) of `m:eqArrPr` (22.1.2.35): which part of the array sits on the
       * baseline of the text around it. The default is `center`.
       */
      readonly baseJustification: 'top' | 'center' | 'bottom';
    } & EquationControlSource)
  | ({
      /**
       * `m:func` (`CT_Func`, 22.1.2.39): a function name (`m:fName`, 22.1.2.37) applied to an
       * argument, with a thin space between them.
       */
      readonly kind: 'function';
      readonly name: EquationExpression;
      readonly argument: EquationExpression;
    } & EquationControlSource)
  | ({
      /**
       * `m:limLow` (22.1.2.54) or `m:limUpp` (22.1.2.56): a base with reduced-size text
       * (`m:lim`, 22.1.2.52) centred below (`lower`) or above (`upper`) it.
       */
      readonly kind: 'limit';
      readonly position: 'lower' | 'upper';
      readonly base: EquationExpression;
      readonly limit: EquationExpression;
    } & EquationControlSource)
  | ({
      /**
       * `m:acc` (`CT_Acc`, 22.1.2.1): a combining mark drawn above the base. `character` is the
       * `m:chr` (22.1.2.20) of `m:accPr` (22.1.2.2), or U+0302 when the source names none.
       */
      readonly kind: 'accent';
      readonly character: string;
      readonly base: EquationExpression;
    } & EquationControlSource)
  | ({
      /**
       * `m:groupChr` (`CT_GroupChr`, 22.1.2.41): a character, such as a brace, stretched to the
       * width of the base and drawn below or above it. `character` is the `m:chr` of
       * `m:groupChrPr` (22.1.2.42), or U+23DF when the source names none.
       */
      readonly kind: 'groupCharacter';
      readonly character: string;
      /** `m:pos` (22.1.2.84): where the character sits. The default is `bottom`. */
      readonly position: 'top' | 'bottom';
      /**
       * `m:vertJc` (22.1.2.119): `top` puts the top of the structure on the baseline,
       * `bottom` its bottom. The default is `top`.
       */
      readonly verticalJustification: 'top' | 'bottom';
      readonly base: EquationExpression;
    } & EquationControlSource)
  | ({
      /**
       * `m:phant` (`CT_Phant`, 22.1.2.81): the body keeps its space, and draws only when
       * `show` is on. The zero flags remove its width, ascent, or descent from that space.
       */
      readonly kind: 'phantom';
      readonly body: EquationExpression;
      /** `m:show` (22.1.2.96). The default is on. */
      readonly show: boolean;
      /** `m:zeroWid` (22.1.2.124). */
      readonly zeroWidth: boolean;
      /** `m:zeroAsc` (22.1.2.122). */
      readonly zeroAscent: boolean;
      /** `m:zeroDesc` (22.1.2.123). */
      readonly zeroDescent: boolean;
      /**
       * `m:transp` (22.1.2.117): operator spacing around the phantom treats its content as
       * present. Kept for the source; layout spaces a phantom as an ordinary atom either way.
       */
      readonly transparent: boolean;
    } & EquationControlSource)
  | { readonly kind: 'fallback'; readonly text: string };

/** The edges of an `m:borderBox` (22.1.2.11) that its properties (22.1.2.12) hide. */
export interface EquationBoxEdges {
  /** `m:hideTop` (22.1.2.47): the top edge is not drawn. */
  readonly top: boolean;
  /** `m:hideBot` (22.1.2.44): the bottom edge is not drawn. */
  readonly bottom: boolean;
  /** `m:hideLeft` (22.1.2.45): the left edge is not drawn. */
  readonly left: boolean;
  /** `m:hideRight` (22.1.2.46): the right edge is not drawn. */
  readonly right: boolean;
}

/** The strikes an `m:borderBox` draws across its body. */
export interface EquationBoxStrikes {
  /** `m:strikeH`: a horizontal line through the centre. */
  readonly horizontal: boolean;
  /** `m:strikeV`: a vertical line through the centre. */
  readonly vertical: boolean;
  /** `m:strikeBLTR`: from the bottom-left corner to the top-right corner. */
  readonly bottomLeftToTopRight: boolean;
  /** `m:strikeTLBR`: from the top-left corner to the bottom-right corner. */
  readonly topLeftToBottomRight: boolean;
}

/** One `m:mc` (`CT_MC`) of a matrix: a justification for the next `count` columns. */
export interface EquationMatrixColumnGroup {
  /** `m:count` (`ST_Integer255`): how many columns the group covers, from 1 to 255. */
  readonly count: number;
  /** `m:mcJc` (`ST_XAlign`): the horizontal justification of each cell in those columns. */
  readonly justification: 'left' | 'center' | 'right';
}

/**
 * A matrix spacing rule (`ST_SpacingRule`, ECMA-376 Part 1, 22.1.3.11) with its value.
 *
 * Rules 0, 1, and 2 give single, one-and-a-half, and double spacing, and ignore `value`. Rule
 * 3 gives exactly `value` twentieths of a point. Rule 4 gives `value` half lines between rows,
 * or `value` half ems between columns. For rows, the subclause text of Part 1, 22.1.2.92 says
 * that rule 3 counts points, but this layout counts twentieths of a point, as `m:cGp` does. Rows
 * never come closer than their typographic extents, whatever the rule.
 */
export interface EquationMatrixSpacing {
  /** `m:rSpRule` or `m:cGpRule`: the rule, from 0 to 4. */
  readonly rule: 0 | 1 | 2 | 3 | 4;
  /** `m:rSp` or `m:cGp` (`ST_UnSignedInteger`). */
  readonly value: number;
}

/**
 * The justification of column `index` (from 0) of a matrix: the group of `m:mcs` that reaches
 * it, or `center` when none does.
 *
 * @internal
 */
export function equationMatrixColumnJustification(
  columns: readonly EquationMatrixColumnGroup[],
  index: number
): 'left' | 'center' | 'right' {
  let start = 0;
  for (const group of columns) {
    start += group.count;
    if (index < start) return group.justification;
  }
  return 'center';
}
