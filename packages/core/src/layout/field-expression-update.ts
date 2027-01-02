// An explicit update evaluates nested fields from their sources and changes
// only the visible result of the enclosing field. ECMA-376 Part 1 §17.16.2,
// fldChar (CT_FldChar §17.16.18), instrText (CT_Text §17.16.23) and
// fldSimple (CT_SimpleField §17.16.19). Never interpret a cached result as code.
import { listBookmarks } from '../store/package/bookmark-list.ts';
import { bookmarkNameKey } from '../store/package/bookmark-names.ts';
import { MAX_FIELD_INSTRUCTION_CHARS } from '../store/package/field-nodes.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import type { OoxmlElement, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { MAX_FIELD_OPERANDS, type LocatedField } from '../store/store/tree-op-field-locate.ts';
import { MAX_FIELD_RESULT_TEXT_CHARS } from '../store/store/tree-op-field-results.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import type { documentFieldData } from './field-document-data.ts';
import { evaluateExpression, EXPRESSION_INSTRUCTION } from './field-expressions.ts';
import { matchAllowlistedPageField } from './field-instruction.ts';
import { formatPageRefNumber, pageRefHost, projectPageFieldValue } from './field-page-furniture.ts';
import { parsePropertyUpdate } from './field-property-update.ts';
import { formatRefText } from './field-ref-format.ts';
import { parseRefInstruction, refSpecModifiersOf } from './field-ref-parse.ts';
import { bookmarkRangeText, MAX_REF_TEXT_CHARS } from '../store/package/field-ref-text.ts';
import { STYLE_INSTRUCTION, type bodyStyleReader } from './field-style-update.ts';
import type { StyleCascadeTable } from './style-cascade.ts';
import { tableValueReader } from './field-table-values.ts';
import { caretAt } from './semantic-interaction.ts';
import type { SemanticLayout } from './semantic-records.ts';

interface Sources {
  readonly part: OoxmlPart;
  readonly styles: StyleCascadeTable | undefined;
  readonly style: ReturnType<typeof bodyStyleReader>;
  readonly layout: SemanticLayout | (() => string) | undefined;
  readonly data: () => ReturnType<typeof documentFieldData>;
  readonly now: Date | undefined;
  readonly language: (paragraph: OoxmlElement, field: LocatedField) => string | null | undefined;
}

export function expressionReader({ part, layout, data, now, language, style, styles }: Sources) {
  // REF (§17.16.5.51), PAGEREF (§17.16.5.45), bookmarkStart (CT_Bookmark
  // §17.13.6.2) and bookmarkEnd (CT_MarkupRange §17.13.6.1).
  function index() {
    return new Map(listBookmarks(part).map((m) => [bookmarkNameKey(m.name), m]));
  }
  let bookmarks: ReturnType<typeof index> | undefined;
  function target(name: string) {
    const mark = (bookmarks ??= index()).get(bookmarkNameKey(name));
    return mark?.copies === 1 ? mark : null;
  }
  function bookmark(name: string) {
    const mark = target(name);
    if (!mark || mark.start.paragraphId !== mark.end.paragraphId) return null;
    const node = findNode(part, mark.start.paragraphId);
    if (node?.kind !== 'paragraph') return null;
    const value = bookmarkRangeText(node, mark.name);
    return value.length && value.length < MAX_REF_TEXT_CHARS ? value : null;
  }

  const cells = tableValueReader(part, styles, read);
  function read(paragraph: OoxmlElement, outer: LocatedField): string | null {
    let budget = MAX_FIELD_OPERANDS;
    function evaluate(field: LocatedField): string | null {
      const code = field.instruction;
      if (code.length > MAX_FIELD_INSTRUCTION_CHARS) return null;
      if (EXPRESSION_INSTRUCTION.test(code)) {
        const values: (string | null)[] = [];
        for (const operand of field.operands ?? []) {
          if (--budget < 0) return null;
          const text = evaluate(operand);
          if (text === null || text.length > MAX_FIELD_RESULT_TEXT_CHARS) return null;
          values.push(text);
        }
        return evaluateExpression(code, {
          bookmark,
          values,
          separator: data().separator,
          cells: (name) => cells(paragraph, name),
        });
      }
      if (field.operands) return null;
      if (STYLE_INSTRUCTION.test(code)) return style(paragraph, outer, field);
      const property = parsePropertyUpdate(code);
      if (property) return property(data(), now, language(paragraph, field) ?? 'und');
      // PAGE (§17.16.5.44), NUMPAGES (§17.16.5.42) and SECTIONPAGES (§17.16.5.55)
      // use the page of the enclosing result. Its operands have no independent caret.
      const pageField = matchAllowlistedPageField(code);
      if (pageField) {
        if (!layout || paragraph.kind !== 'paragraph') return null;
        if (typeof layout === 'function') return layout();
        const span = paragraphOffsetIndex(paragraph).spanOf(outer.fieldNodeId);
        const caret = span && caretAt(layout, { paragraphId: paragraph.id, offset: span.start });
        const page = caret && layout.pages[caret.pageIndex];
        if (!page) return null;
        return (
          projectPageFieldValue(
            pageField.kind,
            {
              ...pageRefHost(page),
              pageCount: layout.pages.length,
              sectionPageCount: page.pageFieldSource?.sectionPageCount,
            },
            pageField
          ) || null
        );
      }
      const spec = parseRefInstruction(code);
      if (!spec || spec.numberSwitch) return null;
      const mods = refSpecModifiersOf(spec);
      if (mods.noteRef) return null;
      if (mods.pageRef) {
        const mark = target(spec.bookmark);
        if (!layout || !mark) return null;
        if (typeof layout === 'function') return layout();
        const caret = caretAt(layout, mark.start);
        const page = caret && layout.pages[caret.pageIndex];
        return page ? formatPageRefNumber(pageRefHost(page), mods.pageFormat) || null : null;
      }
      const text = bookmark(spec.bookmark);
      return text === null ? null : formatRefText(text, mods.textCase);
    }
    return evaluate(outer);
  }
  return read;
}
