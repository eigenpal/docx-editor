// A missing family falls back to a face of its own class, in measurement and in paint.

import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import type { FontSource, FontSourceSubstitution } from '../../contracts/editor.ts';
import { openHeadlessDocument } from '../../store/headless-document-view.ts';
import {
  fontFamilyClassFromName,
  fontTableFamilyClass,
} from '../../store/package/font-family-class.ts';
import { fontTableClasses } from '../../store/package/font-table-alternates.ts';
import { DEFAULT_CANVAS_FONT_STACK, fallbackStackForFamily } from '../canvas-measurer.ts';
import {
  admittedDocumentSubstitutions,
  applyDocumentFontSubstitutions,
  documentFontSubstitutionPlan,
  fallbacksForMissingFamilies,
} from '../document-font-substitution.ts';
import { composeFontConfiguration } from '../font-composition.ts';
import { standInFontResolver } from '../font-fallback-resolvers.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** A document that sets one run in `family`, with an optional font table entry. */
function documentWith(
  family: string,
  tableEntry = `<w:font w:name="${family}"/>`,
  slots = `w:ascii="${family}" w:hAnsi="${family}"`,
  defaultFamily = 'Calibri'
) {
  return documentWithRuns(
    `<w:r><w:rPr><w:rFonts ${slots}/></w:rPr><w:t>Text</w:t></w:r>`,
    tableEntry,
    defaultFamily
  );
}

function documentWithRuns(runs: string, tableEntry: string, defaultFamily: string) {
  const opened = openHeadlessDocument(
    zipSync({
      '[Content_Types].xml': strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
      ),
      '_rels/.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
      ),
      'word/_rels/document.xml.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="f" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable" Target="fontTable.xml"/></Relationships>'
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}"><w:body><w:p>${runs}</w:p></w:body></w:document>`
      ),
      'word/fontTable.xml': strToU8(`<w:fonts xmlns:w="${W}">${tableEntry}</w:fonts>`),
      'word/styles.xml': strToU8(
        `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${defaultFamily}" w:hAnsi="${defaultFamily}"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
      ),
    })
  );
  if (!opened.ok) throw new Error(opened.reason);
  return opened.view;
}

function source(family: string, weight: number, style: 'normal' | 'italic'): FontSource {
  return {
    request: { family, weight, style },
    id: `${family}-${weight}-${style}`,
    bytes: new Uint8Array([1]),
    hash: '0'.repeat(64),
    faceIndex: 0,
  };
}

const FACES = [
  [400, 'normal'],
  [700, 'normal'],
  [400, 'italic'],
  [700, 'italic'],
] as const;

/** Bundled faces under their own names, reached from document font names by host substitution. */
function hostFonts() {
  const pairs = [
    ['Calibri', 'Carlito'],
    ['Arial', 'Liberation Sans'],
    ['Times New Roman', 'Liberation Serif'],
    ['Courier New', 'Liberation Mono'],
  ] as const;
  const sources = pairs.flatMap(([, face]) =>
    FACES.map(([weight, style]) => source(face, weight, style))
  );
  const substitutions: FontSourceSubstitution[] = pairs.flatMap(([word, face]) =>
    FACES.map(([weight, style]) => ({
      from: { family: word, weight, style },
      to: { family: face, weight, style },
    }))
  );
  return composeFontConfiguration({ sources, substitutions });
}

function fallbackOf(family: string, tableEntry?: string, slots?: string): string | undefined {
  const document = documentWith(family, tableEntry, slots);
  const plan = documentFontSubstitutionPlan(document, [family]);
  const fonts = applyDocumentFontSubstitutions(hostFonts(), plan);
  return fonts.substitutions?.find(
    (substitution) => substitution.from.family === family && substitution.from.weight === 400
  )?.to.family;
}

test('the name and the font table state a family class', () => {
  expect(fontFamilyClassFromName('Lexington Serif')).toBe('serif');
  expect(fontFamilyClassFromName('Some Sans Serif')).toBe('sans');
  expect(fontFamilyClassFromName('Fira Mono')).toBe('mono');
  expect(fontFamilyClassFromName('Garamond')).toBe('serif');
  expect(fontFamilyClassFromName('Lexington')).toBeUndefined();
  expect(fontTableFamilyClass('roman', undefined)).toBe('serif');
  expect(fontTableFamilyClass('swiss', 'fixed')).toBe('mono');
  expect(fontTableFamilyClass('decorative', undefined)).toBeUndefined();
  const table = documentWith(
    'Lexington',
    '<w:font w:name="Lexington"><w:family w:val="roman"/></w:font>'
  );
  expect(fontTableClasses(table.currentPackage()).get('lexington')).toBe('serif');
});

test('a missing serif family falls back to the serif face, not the sans-serif default', () => {
  expect(fallbackOf('Lexington Serif')).toBe('Liberation Serif');
});

test('a qualified family uses its own entry even when the base family has a different class', () => {
  const entry = (name: string, kind: string) =>
    `<w:font w:name="${name}"><w:family w:val="${kind}"/></w:font>`;
  const family = 'Orchard (A3)';
  const expected = fallbackOf('Control', entry('Control', 'roman'));
  expect(expected).toBeDefined();
  expect(fallbackOf(family, entry('Orchard', 'modern') + entry(family, 'roman'))).toBe(expected);
  expect(fallbackOf(family, entry(family, 'modern'))).not.toBe(expected);
});

test('the font table class decides a family whose name states none', () => {
  expect(
    fallbackOf('Lexington', '<w:font w:name="Lexington"><w:family w:val="roman"/></w:font>')
  ).toBe('Liberation Serif');
  expect(
    fallbackOf('Lexington', '<w:font w:name="Lexington"><w:pitch w:val="fixed"/></w:font>')
  ).toBe('Liberation Mono');
});

test('a family of no stated class keeps the document default, through its host substitute', () => {
  expect(fallbackOf('Lexington')).toBe('Carlito');
});

test('a host substitute keeps its family when the host also has the class fallback face', () => {
  // The host maps the family to a metric twin and also supplies the document default
  // (Calibri) under its own name. The class fallback must not replace the twin.
  const host = hostFonts();
  const installedCalibri = FACES.map(([weight, style]) => source('Calibri', weight, style));
  const twin = FACES.map(([weight, style]) => source('Twin Sans', weight, style));
  const fonts = composeFontConfiguration({
    sources: [...host.sources, ...installedCalibri, ...twin],
    substitutions: [
      ...FACES.map(([weight, style]) => ({
        from: { family: 'Lexington Sans', weight, style },
        to: { family: 'Twin Sans', weight, style },
      })),
      ...(host.substitutions ?? []),
    ],
  });
  const document = documentWith(
    'Lexington Sans',
    '<w:font w:name="Lexington Sans"><w:family w:val="swiss"/></w:font>'
  );
  const plan = documentFontSubstitutionPlan(document, ['Lexington Sans']);
  const applied = applyDocumentFontSubstitutions(fonts, plan);
  const first = applied.substitutions?.find(
    (substitution) => substitution.from.family === 'Lexington Sans'
  );
  expect(first?.to.family).toBe('Twin Sans');
});

test('a family that falls back is still reported as substituted', () => {
  const document = documentWith('Lexington Serif');
  const plan = documentFontSubstitutionPlan(document, ['Lexington Serif']);
  const fonts = applyDocumentFontSubstitutions(hostFonts(), plan);
  // The test configuration has no real bytes, so admission is judged by the planned target.
  const snapshot = { resolve: () => ({}) } as never;
  expect(admittedDocumentSubstitutions(fonts, plan, snapshot).has('lexington serif')).toBe(true);
});

test('a family the host maps itself is served, not reported as substituted', () => {
  // The host serves Lexington Serif with the same face the plan's fallback reaches.
  const document = documentWith('Lexington Serif');
  const plan = documentFontSubstitutionPlan(document, ['Lexington Serif']);
  const own = { family: 'Lexington Serif', weight: 400, style: 'normal' as const };
  const hostSubstitutions = [
    { from: own, to: { family: 'Liberation Serif', weight: 400, style: 'normal' as const } },
  ];
  const fonts = applyDocumentFontSubstitutions(
    composeFontConfiguration({ ...hostFonts(), substitutions: hostSubstitutions }),
    plan
  );
  const snapshot = { resolve: () => ({}) } as never;
  const reported = admittedDocumentSubstitutions(fonts, plan, snapshot, hostSubstitutions);
  expect(reported.has('lexington serif')).toBe(false);
});

test('paint and canvas measurement fall back through a stack of the same class', () => {
  expect(fallbackStackForFamily('Lexington Serif')).toContain('serif');
  expect(fallbackStackForFamily('Lexington Serif')).toContain('Liberation Serif');
  expect(fallbackStackForFamily('Fira Mono')).toContain('monospace');
  expect(fallbackStackForFamily('Lexington')).toBe(DEFAULT_CANVAS_FONT_STACK);
  expect(fallbackStackForFamily(null)).toBe(DEFAULT_CANVAS_FONT_STACK);
  // A host's own stack still serves a family of no class, but a classed family takes the class
  // stack in both paths: paint never sees the host's stack.
  expect(fallbackStackForFamily('Lexington', 'Custom, sans-serif')).toBe('Custom, sans-serif');
  expect(fallbackStackForFamily('Lexington Serif', 'Custom, sans-serif')).toBe(
    fallbackStackForFamily('Lexington Serif')
  );
});

test('a family the host already substitutes keeps the host face', () => {
  // Arial is not a source, but the host maps it to its metric twin; the document default's
  // substitute must not take its place.
  expect(fallbackOf('Arial')).toBe('Liberation Sans');
});

test('the document default family is not reported as a document substitution', () => {
  const document = documentWith('Calibri');
  const plan = documentFontSubstitutionPlan(document, ['Calibri']);
  const fonts = applyDocumentFontSubstitutions(hostFonts(), plan);
  const snapshot = { resolve: () => ({}) } as never;
  expect(admittedDocumentSubstitutions(fonts, plan, snapshot).has('calibri')).toBe(false);
});

test('a font table class that names an object property is no class at all', () => {
  const entry = '<w:font w:name="Example"><w:family w:val="constructor"/></w:font>';
  expect(fontTableFamilyClass('constructor', undefined)).toBeUndefined();
  expect(() =>
    documentFontSubstitutionPlan(documentWith('Example', entry), ['Example'])
  ).not.toThrow();
  expect(fallbackOf('Example', entry)).toBe('Carlito');
});

test('a classed family named in every script slot still falls back by its Latin slots', () => {
  // The East Asian and complex-script slot defaults differ from the Latin one, which made the
  // family ambiguous and left it with no substitution.
  const slots = `w:ascii="Lexington Serif" w:hAnsi="Lexington Serif" w:eastAsia="Lexington Serif" w:cs="Lexington Serif"`;
  expect(fallbackOf('Lexington Serif', undefined, slots)).toBe('Liberation Serif');
});

test('a family the platform has installed keeps its own face', () => {
  const document = documentWith('Georgia');
  const plan = documentFontSubstitutionPlan(document, ['Georgia']);
  expect(plan.fallbacks.get('georgia')).toBe('Times New Roman');
  const fallbacks = fallbacksForMissingFamilies(plan.fallbacks, (family) => family === 'georgia');
  const fonts = applyDocumentFontSubstitutions(hostFonts(), plan, fallbacks);
  expect(fonts.substitutions?.some((substitution) => substitution.from.family === 'Georgia')).toBe(
    false
  );
});

test('Garamond falls back to the serif face and keeps its own line box there', () => {
  const document = documentWith('Garamond');
  const plan = documentFontSubstitutionPlan(document, ['Garamond']);
  const fonts = applyDocumentFontSubstitutions(hostFonts(), plan);
  const garamond = fonts.substitutions?.filter(
    (substitution) => substitution.from.family === 'Garamond'
  );
  expect(garamond?.length).toBe(4);
  for (const substitution of garamond ?? []) {
    expect(substitution.to.family).toBe('Liberation Serif');
    // hhea ascent 1765 and descent 539 over 2048 units per em.
    expect(substitution.lineMetrics?.heightEm).toBeCloseTo(2304 / 2048, 9);
    expect(substitution.lineMetrics?.baselineEm).toBeCloseTo(1765 / 2048, 9);
  }
});

test('a missing weight of a supplied family uses that family’s own box', () => {
  const family = 'Helvetica';
  const plan = documentFontSubstitutionPlan(documentWith(family), [family]);
  const fonts = applyDocumentFontSubstitutions({ sources: [source(family, 400, 'normal')] }, plan);
  const bold = fonts.substitutions?.find(
    ({ from }) => from.family === family && from.weight === 700 && from.style === 'normal'
  );
  expect(bold?.to).toEqual({ family, weight: 400, style: 'normal' });
  expect(bold?.lineMetrics).toBeUndefined();
});

test('a listed font name reads its font table entry under its first family', () => {
  const listed = 'Lexington, Georgia, serif';
  const entry = `<w:font w:name="${listed}"><w:family w:val="roman"/></w:font>`;
  expect(fallbackOf('Lexington', entry, `w:ascii="${listed}" w:hAnsi="${listed}"`)).toBe(
    'Liberation Serif'
  );
  // A name that names no face describes nothing, not the face it paints in.
  const stray = documentWith(
    'Lexington',
    '<w:font w:name="&quot;Stray&quot;, serif"><w:family w:val="modern"/></w:font>'
  );
  expect([...fontTableClasses(stray.currentPackage()).keys()]).toEqual([]);
});

test('a family the host answers for some faces gets no class fallback for its other faces', () => {
  // The host answers the faces that text used first. The italic arrives later, and the
  // serif document default sends the swiss family to the sans-serif fallback face.
  const document = documentWith(
    'Brand Light',
    '<w:font w:name="Brand Light"><w:family w:val="swiss"/></w:font><w:font w:name="Times New Roman"><w:family w:val="roman"/></w:font>',
    undefined,
    'Times New Roman'
  );
  const plan = documentFontSubstitutionPlan(document, ['Brand Light'], [], 'Times New Roman');
  expect(plan.fallbacks.get('brand light')).toBe('Arial');
  const host = hostFonts();
  const answered = ([400, 700] as const).map((weight) => ({
    from: { family: 'Brand Light', weight, style: 'normal' as const },
    to: { family: 'Carlito', weight, style: 'normal' as const },
  }));
  const fonts = applyDocumentFontSubstitutions(
    composeFontConfiguration({ ...host, substitutions: [...answered, ...host.substitutions!] }),
    plan
  );
  const brand = fonts.substitutions?.filter(
    (substitution) => substitution.from.family === 'Brand Light'
  );
  // The faces the host did not serve stand in through its family, not the class fallback.
  expect(
    brand?.map(({ from, to }) => `${from.weight} ${from.style} ${to.family} ${to.style}`)
  ).toEqual([
    '400 italic Carlito italic',
    '700 italic Carlito italic',
    '400 normal Carlito normal',
    '700 normal Carlito normal',
  ]);
});

test('a host substitute without bytes keeps the class fallback for the family', () => {
  // A resolver names its targets before it fetches them. A failed fetch leaves the name only.
  const document = documentWith(
    'Brand Light',
    '<w:font w:name="Brand Light"><w:family w:val="swiss"/></w:font><w:font w:name="Times New Roman"><w:family w:val="roman"/></w:font>',
    undefined,
    'Times New Roman'
  );
  const plan = documentFontSubstitutionPlan(document, ['Brand Light'], [], 'Times New Roman');
  const host = hostFonts();
  const unfetched = ([400, 700] as const).map((weight) => ({
    from: { family: 'Brand Light', weight, style: 'normal' as const },
    to: { family: 'Unfetched', weight, style: 'normal' as const },
  }));
  const fonts = applyDocumentFontSubstitutions(
    composeFontConfiguration({ ...host, substitutions: [...unfetched, ...host.substitutions!] }),
    plan
  );
  const brand = fonts.substitutions?.filter(
    (substitution) =>
      substitution.from.family === 'Brand Light' && substitution.to.family !== 'Unfetched'
  );
  expect(brand?.map((substitution) => substitution.to.family)).toEqual([
    'Liberation Sans',
    'Liberation Sans',
    'Liberation Sans',
    'Liberation Sans',
  ]);
});

test('a localized family that the host serves in English gets no fallback for its other faces', () => {
  const document = documentWith(
    'メイリオ',
    '<w:font w:name="メイリオ"><w:family w:val="swiss"/></w:font><w:font w:name="Times New Roman"><w:family w:val="roman"/></w:font>',
    undefined,
    'Times New Roman'
  );
  const plan = documentFontSubstitutionPlan(document, ['メイリオ'], [], 'Times New Roman');
  expect(plan.fallbacks.get('メイリオ')).toBeDefined();
  const host = hostFonts();
  const answered = {
    from: { family: 'Meiryo', weight: 400, style: 'normal' as const },
    to: { family: 'Carlito', weight: 400, style: 'normal' as const },
  };
  const fonts = applyDocumentFontSubstitutions(
    composeFontConfiguration({ ...host, substitutions: [answered, ...host.substitutions!] }),
    plan
  );
  const localized = fonts.substitutions?.filter(
    (substitution) => substitution.from.family === 'メイリオ'
  );
  expect(localized?.map(({ from, to }) => `${from.weight} ${from.style} ${to.family}`)).toEqual([
    '400 normal Carlito',
    '400 italic Carlito',
    '700 normal Carlito',
    '700 italic Carlito',
  ]);
});

test('a localized family name that the host serves covers its English name too', () => {
  const document = documentWith(
    'Meiryo',
    '<w:font w:name="Meiryo"><w:family w:val="swiss"/></w:font><w:font w:name="Times New Roman"><w:family w:val="roman"/></w:font>',
    undefined,
    'Times New Roman'
  );
  const plan = documentFontSubstitutionPlan(document, ['Meiryo'], [], 'Times New Roman');
  const host = hostFonts();
  const answered = {
    from: { family: 'メイリオ', weight: 400, style: 'normal' as const },
    to: { family: 'Liberation Mono', weight: 400, style: 'normal' as const },
  };
  const fonts = applyDocumentFontSubstitutions(
    composeFontConfiguration({ ...host, substitutions: [answered, ...host.substitutions!] }),
    plan
  );
  const english = fonts.substitutions?.filter(
    (substitution) => substitution.from.family === 'Meiryo'
  );
  expect(english?.map(({ to }) => to.family)).toEqual([
    'Liberation Mono',
    'Liberation Mono',
    'Liberation Mono',
    'Liberation Mono',
  ]);
});

test('a missing bold italic stands in through the italic, which paint picks first', () => {
  // The host serves the regular, bold, and italic faces through one family, and no bold italic.
  // Paint matches the style before the weight, so measurement takes the italic and adds the
  // synthesized bold, as paint does.
  const document = documentWith(
    'Brand Light',
    '<w:font w:name="Brand Light"><w:family w:val="swiss"/></w:font><w:font w:name="Times New Roman"><w:family w:val="roman"/></w:font>',
    undefined,
    'Times New Roman'
  );
  const plan = documentFontSubstitutionPlan(document, ['Brand Light'], [], 'Times New Roman');
  const host = hostFonts();
  const served = [
    [400, 'normal'],
    [700, 'normal'],
    [400, 'italic'],
  ] as const;
  const fonts = applyDocumentFontSubstitutions(
    composeFontConfiguration({
      sources: [
        ...served.map(([weight, style]) => source('Stand In', weight, style)),
        ...host.sources,
      ],
      substitutions: [
        ...served.map(([weight, style]) => ({
          from: { family: 'Brand Light', weight, style },
          to: { family: 'Stand In', weight, style },
        })),
        ...host.substitutions!,
      ],
    }),
    plan
  );
  const boldItalic = fonts.substitutions?.find(
    ({ from }) => from.family === 'Brand Light' && from.weight === 700 && from.style === 'italic'
  );
  expect(boldItalic?.to).toEqual({ family: 'Stand In', weight: 400, style: 'italic' });
});

test('a family served only in bold stands in through the bold face for its regular text', () => {
  const document = documentWith(
    'Brand Light',
    '<w:font w:name="Brand Light"><w:family w:val="swiss"/></w:font><w:font w:name="Times New Roman"><w:family w:val="roman"/></w:font>',
    undefined,
    'Times New Roman'
  );
  const plan = documentFontSubstitutionPlan(document, ['Brand Light'], [], 'Times New Roman');
  const host = hostFonts();
  const fonts = applyDocumentFontSubstitutions(
    composeFontConfiguration({
      sources: [source('Stand In', 700, 'normal'), ...host.sources],
      substitutions: [
        {
          from: { family: 'Brand Light', weight: 700, style: 'normal' },
          to: { family: 'Stand In', weight: 700, style: 'normal' },
        },
        ...host.substitutions!,
      ],
    }),
    plan
  );
  const brand = fonts.substitutions?.filter(({ from }) => from.family === 'Brand Light');
  expect(
    brand
      ?.map(
        ({ from, to }) => `${from.weight} ${from.style} > ${to.family} ${to.weight} ${to.style}`
      )
      .sort()
  ).toEqual([
    '400 italic > Stand In 700 normal',
    '400 normal > Stand In 700 normal',
    '700 italic > Stand In 700 normal',
    '700 normal > Stand In 700 normal',
  ]);
});

test('a variable pitch rejects the inferred fixed width of a modern family', () => {
  expect(fontTableFamilyClass('modern', 'variable')).toBeUndefined();
  expect(fontTableFamilyClass('modern', 'fixed')).toBe('mono');
  expect(fontTableFamilyClass('modern', undefined)).toBe('mono');
});

test('the Latin default precedes only the built-in generic text fallback', async () => {
  const family = 'Unlisted';
  const document = documentWith(
    family,
    '<w:font w:name="Unlisted"><w:family w:val="modern"/><w:pitch w:val="variable"/></w:font>',
    undefined,
    'Document Face'
  );
  const plan = documentFontSubstitutionPlan(document, [family]);
  expect(plan.fallbacks.get('unlisted')).toBe('Document Face');
  const generic = await standInFontResolver(async (names) =>
    [...names].flatMap((name) => FACES.map(([w, s]) => source(name, w, s)))
  )({ families: [family], defaultFamily: 'Document Face' });
  const defaults = FACES.map(([w, s]) => source('Document Face', w, s));
  const resolve = (substitutions: readonly FontSourceSubstitution[], extra: FontSource[]) =>
    applyDocumentFontSubstitutions(
      composeFontConfiguration({
        sources: [...generic.sources, ...extra],
        substitutions: [...substitutions],
      }),
      plan
    ).substitutions?.filter((s) => s.from.family === family);
  const result = resolve(generic.substitutions, defaults);
  expect(result).toHaveLength(4);
  for (const sub of result!) {
    expect(sub.to).toEqual({ ...sub.from, family: 'Document Face' });
    expect(sub.match).toBe('coverage');
  }
  expect(resolve(generic.substitutions, [])).toEqual(generic.substitutions);
  // A host can explicitly request the same face and coverage level.
  const explicit = generic.substitutions.map((s) => ({ ...s }));
  expect(resolve(explicit, defaults)).toEqual(explicit);
  const unspecified = documentWith(family, undefined, undefined, 'Document Face');
  const neutral = documentFontSubstitutionPlan(unspecified, [family]);
  expect(neutral.preferDocumentDefault?.has('unlisted')).toBe(false);
});

test('a missing display face prefers the supplied base family and reports different widths', async () => {
  const family = 'Example DISPLAY';
  const document = documentWith(family);
  const plan = documentFontSubstitutionPlan(document, [family]);
  const base = FACES.map(([w, s]) => source('Example', w, s));
  const generic = await standInFontResolver(async (names) =>
    [...names].flatMap((name) => FACES.map(([w, s]) => source(name, w, s)))
  )({ families: [family], defaultFamily: 'Text Face' });
  for (const host of [[], generic.substitutions]) {
    const fonts = applyDocumentFontSubstitutions(
      composeFontConfiguration({
        sources: [...base, ...generic.sources],
        substitutions: host,
      }),
      plan
    );
    const replacements = fonts.substitutions?.filter((s) => s.from.family === family);
    expect(replacements).toHaveLength(4);
    for (const sub of replacements!) {
      expect(sub.to).toEqual({ ...sub.from, family: 'Example' });
      expect(sub.match).toBe('coverage');
    }
    const snapshot = { resolve: () => ({}) } as never;
    expect(admittedDocumentSubstitutions(fonts, plan, snapshot, host).has('example display')).toBe(
      true
    );
  }
});

test('direct faces, named alternatives, and explicit host mappings precede display fallback', () => {
  const family = 'Example Display';
  const document = documentWith(family);
  const regular = source(family, 400, 'normal');
  const base = source('Example', 400, 'normal');
  const custom = source('Chosen', 400, 'normal');
  const explicit = { from: regular.request, to: custom.request };
  const mapped = (
    sources: FontSource[],
    substitutions: FontSourceSubstitution[] = [],
    view = document
  ) =>
    applyDocumentFontSubstitutions(
      composeFontConfiguration({ sources, substitutions }),
      documentFontSubstitutionPlan(view, [family])
    ).substitutions?.find(
      (s) => s.from.family === family && s.from.weight === 400 && s.from.style === 'normal'
    );
  expect(mapped([base, regular])).toBeUndefined();
  expect(mapped([base, custom], [explicit])).toEqual(explicit);
  const alternate = documentWith(
    family,
    '<w:font w:name="Example Display"><w:altName w:val="Chosen"/></w:font>'
  );
  expect(mapped([base, custom], [], alternate)?.to).toEqual(custom.request);
  expect(mapped([base])?.to).toEqual(base.request);
  expect(mapped([custom])).toBeUndefined();
});

test('display fallback respects an unavailable face and requires a complete suffix', () => {
  const base = source('Example', 400, 'normal');
  const fonts = composeFontConfiguration({ sources: [base] });
  const resolve = (family: string) => {
    const from = { family, weight: 400, style: 'normal' as const };
    const plan = documentFontSubstitutionPlan(documentWith(family), [family]);
    const replacements = applyDocumentFontSubstitutions(fonts, plan, plan.fallbacks, [
      from,
    ]).substitutions;
    expect(
      replacements?.some(
        (s) => s.from.family === family && s.from.weight === 400 && s.from.style === 'normal'
      )
    ).not.toBe(true);
    return replacements?.find((s) => s.from.family === family && s.from.weight === 700)?.to;
  };
  expect(resolve('Example Display')).toEqual(base.request);
  expect(resolve('Example Display Text')).toBeUndefined();
  expect(resolve('ExampleDisplay')).toBeUndefined();
});

const symbolFamily = 'Example Symbols';
const latinSymbol = (code: string) =>
  `<w:r><w:sym w:font="${symbolFamily}" w:char="${code}"/></w:r>`;

function symbolPlan(runs: string, charset = '00', theme: string | null = 'Theme Text') {
  const doc = documentWithRuns(
    runs,
    `<w:font w:name="${symbolFamily}"><w:charset w:val="${charset}"/></w:font>`,
    'Body Text'
  );
  return documentFontSubstitutionPlan(
    {
      currentPackage: () => doc.currentPackage(),
      stylesRoot: () => doc.stylesRoot(),
      documentThemeFonts: () => ({ ...doc.documentThemeFonts(), minor: theme }),
    },
    [symbolFamily]
  );
}

test('printable symbols in an unavailable Latin family use the minor theme face', async () => {
  const plan = symbolPlan(latinSymbol('003D') + latinSymbol('0027'));
  const theme = FACES.map(([w, s]) => source('Theme Text', w, s));
  const generic = await standInFontResolver(async (names) =>
    [...names].flatMap((name) => FACES.map(([w, s]) => source(name, w, s)))
  )({ families: [symbolFamily], defaultFamily: 'Body Text' });
  const resolve = (mapped: readonly FontSourceSubstitution[], extras: readonly FontSource[] = []) =>
    applyDocumentFontSubstitutions(
      composeFontConfiguration({
        sources: [...theme, ...generic.sources, ...extras],
        substitutions: mapped,
      }),
      plan
    ).substitutions?.filter((sub) => sub.from.family === symbolFamily) ?? [];
  for (const mapping of [[], generic.substitutions]) {
    const result = resolve(mapping);
    expect(result).toHaveLength(4);
    for (const sub of result) {
      expect(sub.to).toEqual({ ...sub.from, family: 'Theme Text' });
      expect(sub.lineMetrics).toBeUndefined();
    }
  }
  const explicit = generic.substitutions.map((row) => ({ ...row }));
  expect(resolve(explicit)).toEqual(explicit);
  expect(
    resolve(
      [],
      FACES.map(([w, s]) => source(symbolFamily, w, s))
    )
  ).toEqual([]);
});

test('mixed codes, symbol character sets and ordinary runs keep the existing face selection', () => {
  const symbol = latinSymbol('003D');
  const ordinary = `<w:r><w:rPr><w:rFonts w:ascii="${symbolFamily}"/></w:rPr><w:t>A</w:t></w:r>`;
  for (const plan of [
    symbolPlan(symbol, '02'),
    symbolPlan(symbol, '00', null),
    symbolPlan(symbol + latinSymbol('F024')),
    symbolPlan(latinSymbol('F024') + symbol),
    symbolPlan(symbol + latinSymbol('007F')),
    symbolPlan(latinSymbol('000A') + symbol),
    symbolPlan(latinSymbol('0041Z') + symbol),
    symbolPlan(ordinary + symbol),
  ]) {
    expect(plan.fallbacks.get(symbolFamily.toLowerCase())).not.toBe('Theme Text');
  }
});
