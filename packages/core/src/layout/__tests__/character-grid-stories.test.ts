// The stories that take the character pitch of a document grid: `w:docGrid/@w:charSpace`
// (CT_DocGrid, ECMA-376 Part 1 §17.6.5) under the type `linesAndChars` (ST_DocGrid, §17.18.14).
import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { openDocumentForExport } from '../../export/export-session.ts';
import { forEachSemanticSpan, type SemanticStoryKind } from '../export-traversal.ts';
import type { TextMeasurer } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const WORD_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

// Every character is 10 pt, plus the character spacing.
const measurer: TextMeasurer = {
  measure: (text, style) => text.length * (10 + style.characterSpacingPt),
  lineMetrics: () => ({ height: 14, baseline: 11 }),
};

const TEXT = '<w:r><w:t>漢字漢字</w:t></w:r>';
const TEXT_BOX =
  `<w:r><w:drawing xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}">` +
  '<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
  '<wp:simplePos x="0" y="0"/>' +
  '<wp:positionH relativeFrom="page"><wp:posOffset>2743200</wp:posOffset></wp:positionH>' +
  '<wp:positionV relativeFrom="page"><wp:posOffset>2743200</wp:posOffset></wp:positionV>' +
  '<wp:extent cx="1828800" cy="914400"/><wp:effectExtent l="0" t="0" r="0" b="0"/>' +
  '<wp:wrapNone/><wp:docPr id="1" name="Text box"/>' +
  `<a:graphic><a:graphicData uri="${WPS}"><wps:wsp>` +
  '<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1828800" cy="914400"/></a:xfrm>' +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>' +
  `<wps:txbx><w:txbxContent><w:p>${TEXT}</w:p></w:txbxContent></wps:txbx><wps:bodyPr/>` +
  '</wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';

// Both kinds of note hold the same text as the body. The endnote reference
// (w:endnoteReference, CT_FtnEdnRef, §17.11.7) points to w:endnote (CT_FtnEdn, §17.11.2)
// in w:endnotes (CT_Endnotes, §17.11.8).
function notes(kind: 'footnote' | 'endnote'): string {
  return (
    `<w:${kind}s xmlns:w="${W}">` +
    `<w:${kind} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${kind}>` +
    `<w:${kind} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${kind}>` +
    `<w:${kind} w:id="1"><w:p>${TEXT}</w:p></w:${kind}></w:${kind}s>`
  );
}

/** One section with the same text in its body, a text box, a header, a footer and both notes. */
function documentBytes(charSpace: number): Uint8Array {
  const stories = {
    header: `<w:hdr xmlns:w="${W}"><w:p>${TEXT}</w:p></w:hdr>`,
    footer: `<w:ftr xmlns:w="${W}"><w:p>${TEXT}</w:p></w:ftr>`,
    footnotes: notes('footnote'),
    endnotes: notes('endnote'),
  };
  const names = Object.keys(stories);
  const body =
    `<w:p>${TEXT}${TEXT_BOX}<w:r><w:footnoteReference w:id="1"/></w:r>` +
    '<w:r><w:endnoteReference w:id="1"/></w:r></w:p><w:sectPr>' +
    '<w:headerReference w:type="default" r:id="header"/>' +
    '<w:footerReference w:type="default" r:id="footer"/>' +
    '<w:pgSz w:w="12240" w:h="15840"/>' +
    '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>' +
    `<w:docGrid w:type="linesAndChars" w:linePitch="312" w:charSpace="${charSpace}"/></w:sectPr>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${WORD_TYPE}.document.main+xml"/>` +
        names
          .map(
            (name) =>
              `<Override PartName="/word/${name}.xml" ContentType="${WORD_TYPE}.${name}+xml"/>`
          )
          .join('') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="document" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">${names
        .map((name) => `<Relationship Id="${name}" Type="${R}/${name}" Target="${name}.xml"/>`)
        .join('')}</Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`
    ),
    ...Object.fromEntries(
      Object.entries(stories).map(([name, xml]) => [`word/${name}.xml`, strToU8(xml)])
    ),
  });
}

/** The width of the Han text in each story, without the note marks. */
async function storyWidths(charSpace: number): Promise<Partial<Record<SemanticStoryKind, number>>> {
  const opened = openDocumentForExport(documentBytes(charSpace), { measurer });
  if (!opened.ok) throw new Error(opened.reason);
  try {
    const widths: Partial<Record<SemanticStoryKind, number>> = {};
    forEachSemanticSpan(await opened.session.layout(), ({ story, span }) => {
      if (/\p{Script=Han}/u.test(span.text)) widths[story] = (widths[story] ?? 0) + span.box.width;
    });
    return widths;
  } finally {
    opened.session.dispose();
  }
}

test.each([
  [0, 40],
  [4096, 44],
  [-2048, 38],
])(
  'a character space of %p changes body text, not text boxes, headers, footers or notes',
  async (charSpace, body) => {
    expect(await storyWidths(charSpace)).toEqual({
      body,
      textbox: 40,
      header: 40,
      footer: 40,
      footnote: 40,
      endnote: 40,
    });
  }
);
