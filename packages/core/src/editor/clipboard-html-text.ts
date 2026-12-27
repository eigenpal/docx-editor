// The text of the external-HTML walk — split from clipboard-html-read.ts at the max-lines cap.

import type { FlowContext, Projection } from './clipboard-html-projection.ts';
import { isFurnitureOnly, rPrXml, textRunXml } from './clipboard-html-run-xml.ts';

/** A piece ending in a line break, also when a revision around the break closes there. */
const LINE_BREAK_END = /<w:br\/><\/w:r>(?:<\/w:(?:ins|del)>)*$/;

/** Append the runs of one text node, with its white space collapsed outside `<pre>`. */
export function collectText(raw: string, ctx: FlowContext, runs: string[], p: Projection): void {
  if (ctx.pre) {
    const parts = raw.replace(/\r\n?/g, '\n').split('\n');
    for (let index = 0; index < parts.length; index += 1) {
      // Every line past the first charges the walk budget: one text node full
      // of newlines must not amplify one charged unit into unbounded output.
      if (index > 0) {
        p.nodesLeft -= 1;
        if (p.nodesLeft <= 0) {
          p.truncated = true;
          return;
        }
        runs.push(`<w:r>${rPrXml(ctx.run)}<w:br/></w:r>`);
      }
      const part = parts[index]!;
      if (part.length > 0) runs.push(textRunXml(part, ctx.run));
    }
    if (ctx.lines && raw.length > 0) ctx.lines.started = true;
    return;
  }
  // Collapse ASCII whitespace only: an NBSP is real content the source preserves, and
  // JS `\s` would fold it into a plain breakable space.
  let collapsed = raw.replace(/[ \t\r\n\f\v]+/g, ' ');
  // A collapsed space that starts the line after a `<br>` does not render, so it is not text.
  if (collapsed.startsWith(' ') && LINE_BREAK_END.test(runs[runs.length - 1] ?? '')) {
    collapsed = collapsed.slice(1);
  }
  if (collapsed.length === 0) return;
  // Whitespace between blocks: bookmark furniture is not visible content, so a
  // standalone anchor must not turn the gap into a space paragraph — but a
  // bookmark WRAPPING real content stays visible and keeps the word gap.
  if (collapsed === ' ' && isFurnitureOnly(runs)) return;
  runs.push(textRunXml(collapsed, ctx.run));
  if (ctx.lines) ctx.lines.started = true;
}
