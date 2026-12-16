import { WML_NAMESPACE_URI, type OoxmlElement } from '../store/package/ooxml-tree.ts';
import type { ParagraphBreakRequest } from './paragraph-break-request.ts';
import { ordinaryTableParagraph } from './table-ordinary-paragraph.ts';

// A w:hyperlink (CT_Hyperlink, ECMA-376 Part 1 §17.16.22) around
// the whole entry has one target. Its id and anchor affect navigation,
// never the measured label. Exclude fields, revisions, drawings and
// incomplete links. A TOC (§17.16.5.68) can also be laid out without
// a link projector. In that case the label carries no destination.
export function contentsLink(
  paragraph: OoxmlElement,
  request: Omit<ParagraphBreakRequest, 'cache' | 'cacheKey'>
) {
  const { flow, tabStops, bodyLineUnit } = request;
  const ranges = flow.tocLinkStyleRanges;
  if (bodyLineUnit === undefined || tabStops.stops.length > 16) return;
  if (flow.projectLink) {
    if (
      ranges?.length !== 1 ||
      ranges[0]!.styleIds.length > 4 ||
      ranges[0]!.styleIds.some((id) => id.length > 128)
    )
      return;
  } else if (ranges?.length) return;
  const [props, link] = paragraph.children;
  if (
    paragraph.children.length !== 2 ||
    props?.kind !== 'paragraphProperties' ||
    props.children.length > 32 ||
    link?.kind !== 'hyperlink' ||
    link.children.length > 16 ||
    link.attributes.length !== 1 ||
    link.attributes[0]!.namespaceUri !== WML_NAMESPACE_URI ||
    link.attributes[0]!.localName !== 'anchor'
  )
    return;
  // w:tabs (CT_Tabs, §17.3.1.38) and w:ptab (CT_PTab, §17.3.3.23)
  // can depend on the containing column as well as the text width.
  for (const prop of props.children) {
    if (prop.namespaceUri === WML_NAMESPACE_URI && prop.localName === 'tabs') {
      if (!prop.children.every(ordinaryTableParagraph)) return;
    } else if (!ordinaryTableParagraph(prop)) return;
  }
  let text = '';
  for (const run of link.children) {
    if (run.kind !== 'run') return;
    const rPr = run.children[0]?.kind === 'runProperties' ? run.children[0] : undefined;
    if (rPr && !ordinaryTableParagraph(rPr)) return;
    if (run.children.length !== (rPr ? 2 : 1)) return;
    const child = run.children.at(-1)!;
    if (child.kind === 'text' && child.children.length === 1) {
      const value = child.children[0]!.value;
      if (text.length + value.length > 512) return;
      text += value;
    } else if (
      child.namespaceUri !== WML_NAMESPACE_URI ||
      child.localName !== 'ptab' ||
      child.children.length
    )
      return;
  }
  if (!text) return;
  const tag = JSON.stringify([
    bodyLineUnit,
    flow.showFieldCodes,
    ranges,
    flow.marginExtent,
    tabStops,
    text,
  ]);
  return { link, tag };
}
