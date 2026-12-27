// A header or footer story outlives the document view that it was laid out from.
//
// A story (w:hdr or w:ftr, CT_HdrFtr, ECMA-376 Part 1, 17.10.4 and 17.10.3) is laid out again for
// each page that shows PAGE (17.16.5.44) or NUMPAGES (17.16.5.42). A kept page can ask for that
// after its document closed. So the story keeps the facts it reads, and never the view.

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import {
  openHeadlessDocument,
  type HeadlessDocumentView,
  type OoxmlNode,
} from '@docx-editor.dev/core/store';
import { createDocumentFurnitureSource } from '../document-furniture-source.ts';
import {
  createDocumentLinkProjectors,
  settledPartProjection,
  type DocumentLinkProjectors,
} from '../document-link-projector.ts';
import type { InlineDrawingLayoutContext } from '../drawing-layout.ts';
import { storyDrawingReads } from '../furniture-story-reads.ts';
import type { HeaderFooterStoryLayout } from '../hf-layout.ts';
import {
  createDocumentStyleDependencies,
  createFixedMeasurer,
  createParagraphLayoutCache,
} from '../index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const FOOTER = '/word/footer1.xml';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const field = (name: string) => `<w:fldSimple w:instr=" ${name} ">${run('1')}</w:fldSimple>`;
const link = `<w:hyperlink r:id="rIdL">${run('Site')}</w:hyperlink>`;
const sheet = run('Sheet ') + field('PAGE') + run(' of ') + field('NUMPAGES');
const FOOTERS = {
  'a paragraph': `<w:p>${sheet}</w:p>`,
  'a hyperlink': `<w:p>${link}${sheet}</w:p>`,
  'a table':
    `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:p>${link}${sheet}</w:p></w:tc></w:tr></w:tbl>` +
    '<w:p/>',
};

function open(footer: string, target = 'https://example.com/one', background = false) {
  const bytes = zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
        `<Override PartName="${FOOTER}" ContentType="${TYPE}.footer+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/footer" Target="footer1.xml"/></Relationships>`
    ),
    'word/_rels/footer1.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdL" Type="${R}/hyperlink" Target="${target}" TargetMode="External"/></Relationships>`
    ),
    'word/footer1.xml': strToU8(`<w:ftr xmlns:w="${W}" xmlns:r="${R}">${footer}</w:ftr>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}">${background ? '<w:background w:color="FFFFEE"/>' : ''}` +
        `<w:body><w:p>${run('Body')}</w:p><w:sectPr><w:footerReference w:type="default" r:id="rId1"/></w:sectPr></w:body></w:document>`
    ),
  });
  const opened = openHeadlessDocument(bytes);
  if (!opened.ok) throw new Error('not opened');
  return opened.view;
}

function footerOf(view: HeadlessDocumentView): HeaderFooterStoryLayout {
  const styles = createDocumentStyleDependencies(view);
  const source = createDocumentFurnitureSource({
    view,
    measurer: createFixedMeasurer(6, 14),
    producer: 'test',
    cache: createParagraphLayoutCache<never>(),
    styleCascade: styles.styleCascade,
    linkProjectors: createDocumentLinkProjectors(view),
  });
  return source.sectionFurniture()[0]!.footers.get('default')!;
}

function shown(story: HeaderFooterStoryLayout) {
  const texts: string[] = [];
  const links: string[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (key === 'text' && typeof item === 'string') texts.push(item);
      else if (key === 'href' && typeof item === 'string') links.push(item);
      else walk(item);
    }
  };
  walk(story.fragments);
  return { text: texts.join(''), links: [...new Set(links)] };
}

const paragraphOf = (view: HeadlessDocumentView): OoxmlNode => {
  const root = view.currentPackage().parts.get(FOOTER)!.root;
  return root.children.find((node) => node.kind === 'paragraph')!;
};

describe('a story after its document closed', () => {
  for (const [name, footer] of Object.entries(FOOTERS))
    for (const background of [false, true])
      test(`${name}${background ? ' on a page background' : ''} shows a page it was never laid out for`, () => {
        const { story, view } = (() => {
          const live = open(footer, undefined, background);
          return { story: footerOf(live), view: new WeakRef(live) };
        })();
        // A document opened and dropped after it takes the stale stack slots of the first one.
        open(footer);
        Bun.gc(true);
        expect(view.deref()).toBeUndefined();

        const page = { pageNumber: 48, pageCount: 1234, sheetNumber: 48 };
        const late = story.withPageContext(page);
        const fresh = footerOf(open(footer, undefined, background)).withPageContext(page);
        expect(shown(late).text).toContain('Sheet 48 of 1234');
        expect(shown(late).links).toEqual(
          footer.includes('hyperlink') ? ['https://example.com/one'] : []
        );
        expect(late.fragments).toEqual(fresh.fragments);
        expect(late.flowHeight).toBe(fresh.flowHeight);
        expect(late.rId).toBe('rId1');
        // The same page gives the same story, so memos by story identity still hit.
        expect(story.withPageContext(page)).toBe(late);
      });
});

describe('settledPartProjection', () => {
  test('gives the links and tokens of the live projectors', () => {
    const view = open(FOOTERS['a hyperlink']);
    const live = createDocumentLinkProjectors(view);
    const settled = settledPartProjection(live, FOOTER);
    const paragraph = paragraphOf(view);
    const hyperlink = (paragraph as { children: readonly OoxmlNode[] }).children.find(
      (node) => node.kind === 'hyperlink'
    )!;
    expect(settled.projectLink(hyperlink)).toEqual(live.projectLinkForPart(FOOTER)(hyperlink));
    expect(settled.tokenForParagraph(paragraph)).not.toBe('');
    expect(settled.tokenForParagraph(paragraph)).toBe(
      live.tokenForParagraphForPart(FOOTER, paragraph)
    );
  });

  test('stays the same object until the relationships of the part change', () => {
    let view = open(FOOTERS['a hyperlink']);
    let revision = 0;
    const moving = new Proxy({} as HeadlessDocumentView, {
      get: (_, key) =>
        key === 'packageRevision'
          ? () => revision
          : (view as unknown as Record<PropertyKey, unknown>)[key],
    });
    const live = createDocumentLinkProjectors(moving);
    const paragraph = paragraphOf(view);
    const first = settledPartProjection(live, FOOTER);
    const token = first.tokenForParagraph(paragraph);
    // Another body revision with the same relationships.
    revision = 1;
    expect(settledPartProjection(live, FOOTER)).toBe(first);

    view = open(FOOTERS['a hyperlink'], 'https://example.com/two');
    revision = 2;
    const second = settledPartProjection(live, FOOTER);
    expect(second.tokenForParagraph(paragraph)).toBe(
      live.tokenForParagraphForPart(FOOTER, paragraph)
    );
    expect(second.tokenForParagraph(paragraph)).not.toBe(token);
    // The earlier story still projects what it was laid out with.
    expect(first.tokenForParagraph(paragraph)).toBe(token);
  });

  test('uses projectors that a host made as they are', () => {
    const view = open(FOOTERS['a hyperlink']);
    const own = { ...createDocumentLinkProjectors(view) };
    const calls: string[] = [];
    const host: DocumentLinkProjectors = {
      ...own,
      projectLinkForPart: (partName) => (link) => (
        calls.push(`${partName} ${link.kind}`),
        own.projectLinkForPart(partName)(link)
      ),
      tokenForParagraphForPart: () => 'host token',
    };
    const settled = settledPartProjection(host, FOOTER);
    const paragraph = paragraphOf(view);
    settled.projectLink((paragraph as { children: readonly OoxmlNode[] }).children[0]!);
    expect(calls).toEqual([`${FOOTER} hyperlink`]);
    expect(settled.tokenForParagraph(paragraph)).toBe('host token');
  });
});

describe('storyDrawingReads', () => {
  const live = Object.freeze({
    ownerPartName: FOOTER,
    project: () => null,
    resourceOf: () => {
      throw new Error('a part without drawings has no picture');
    },
  }) as InlineDrawingLayoutContext;
  const token = (partName: string, node: OoxmlNode) => `${partName} ${node.kind}`;
  const partOf = (footer: string) => open(footer).currentPackage().parts.get(FOOTER)!;
  // w:drawing is CT_Drawing, 17.3.3.9.
  const drawing =
    '<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
    '<wp:extent cx="190500" cy="190500"/><wp:docPr id="1" name="Shape"/>' +
    '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
    '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"/></a:graphic>' +
    '</wp:inline></w:drawing></w:r></w:p>';

  test('a part without drawings keeps no live context', () => {
    const reads = storyDrawingReads(partOf(FOOTERS['a table']), undefined, live, token);
    expect(reads.layout).not.toBe(live);
    expect(reads.layout!.ownerPartName).toBe(FOOTER);
    // One context for each live one, so a cache that keys on it still hits.
    expect(storyDrawingReads(partOf('<w:p/>'), undefined, live, token).layout).toBe(reads.layout!);
    expect(reads.tokenForParagraph!(partOf('<w:p/>').root)).toBe(`${FOOTER} paragraph`);
  });

  test('a part with a drawing, or a document with picture bullets, keeps the live context', () => {
    expect(storyDrawingReads(partOf(drawing), undefined, live, token).layout).toBe(live);
    const bullets = { abstractNums: new Map(), nums: new Map(), pictureBullets: new Map() };
    expect(storyDrawingReads(partOf('<w:p/>'), bullets, live, token).layout).toBe(live);
  });

  test('a source without drawing inputs adds none', () => {
    expect(storyDrawingReads(partOf('<w:p/>'), undefined, undefined, undefined)).toEqual({});
  });
});
