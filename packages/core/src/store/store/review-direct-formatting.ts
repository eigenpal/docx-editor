// w:rPrChange (CT_RPrChange, ECMA-376 Part 1 §17.13.5.31) directly
// inside w:p/w:r/w:rPr (CT_P, §17.3.1.22, CT_R, §17.3.2.25 and
// CT_RPr, §17.3.2.28). Grouping and visibility need the same ancestry.
import { cachedUniqueNode, parentNodeOf } from '../package/ooxml-edit.ts';
import type { OoxmlElement, OoxmlPart } from '../package/ooxml-tree.ts';

interface DirectFormatting {
  readonly paragraph: OoxmlElement;
  // A shared review item can outlive this paragraph. Keep only the token on the decision.
  readonly token: object;
  readonly properties: ReadonlyMap<string, OoxmlElement>;
}
const byParagraph = new WeakMap<OoxmlElement, DirectFormatting>();

// A w:p immediately under w:body (CT_Body, §17.2.2) is outside
// tables, text boxes and controls. Verify this again on every new root.
export function directFormattingReader(count: number) {
  let last: { root: OoxmlElement; value: DirectFormatting } | undefined;
  return (part: OoxmlPart, id: string): DirectFormatting | undefined => {
    const { root } = part;
    if (count < 64 || root.kind !== 'document') return;
    if (last?.root === root && last.value.paragraph.id === id) return last.value;
    const body = root.children[0];
    if (body?.kind !== 'body') return;
    const paragraph = cachedUniqueNode(root, id);
    if (paragraph?.kind !== 'paragraph' || parentNodeOf(part, id) !== body) return;
    let value = byParagraph.get(paragraph);
    if (!value) {
      const properties = new Map<string, OoxmlElement>();
      for (const run of paragraph.children) {
        if (run.kind !== 'run') continue;
        const current = run.children[0];
        if (current?.kind !== 'runProperties') continue;
        for (const change of current.children) {
          if (change.localName === 'rPrChange') properties.set(change.id, current);
        }
      }
      value = { paragraph, token: {}, properties };
      byParagraph.set(paragraph, value);
    }
    last = { root, value };
    return value;
  };
}
