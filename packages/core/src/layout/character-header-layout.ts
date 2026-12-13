// Character-style header values and body pagination settle together in a bounded pass.
import type { OoxmlPart } from '@docx-editor.dev/core/store';
import { createLayoutSession, type LayoutSession } from './layout-session.ts';
import { drainLayoutSteps, type LayoutSteps } from './layout-steps.ts';
import { stableHash } from '../store/comparators/canonical.ts';
import {
  characterStyleFields,
  mayReferenceStyle,
  type CharacterStyleField,
} from './field-character-style.ts';
import {
  characterStyleIndex,
  characterStylePageValues,
  styleNamed,
} from './character-style-index.ts';
import { registerCharacterHeaderPages } from './character-header-pages.ts';
import { headersWithStyleValues } from './character-header-swap.ts';
import type { PageFurniture } from './page-furniture-insets.ts';
import type { SemanticLayout } from './semantic-records.ts';
import type { SemanticLayoutOptions } from './semantic-layout-options.ts';
import { characterStyleValuesToken, sameCharacterStyleValues } from './character-style-tokens.ts';
import { enumerateDocumentSections } from './section-properties.ts';
import { storyNeedsPageFields, type FieldPageContext } from './field-page-furniture.ts';
import type { HeaderFooterStoryLayout } from './hf-layout.ts';

const MAX_CHARACTER_HEADER_PASSES = 8;
interface HeaderValues {
  values: readonly ReadonlyMap<string, string>[];
  contexts: readonly FieldPageContext[];
}
const sessionSeeds = new WeakMap<
  object,
  HeaderValues & {
    /** The session holds the prior header text. Always refresh the published headers. */
    needsSwap?: boolean;
    saved?: LayoutSession;
    index: object;
    cacheToken: string;
    options: SemanticLayoutOptions;
    reserves: readonly number[];
  }
>();
const fieldsByPart = new WeakMap<OoxmlPart, readonly CharacterStyleField[]>();
function fields(part: OoxmlPart): readonly CharacterStyleField[] {
  let result = fieldsByPart.get(part);
  if (!result) {
    result = characterStyleFields(part.root);
    fieldsByPart.set(part, result);
  }
  return result;
}

export function layoutWithCharacterHeaders(
  part: OoxmlPart,
  options: SemanticLayoutOptions,
  run: (options: SemanticLayoutOptions) => SemanticLayout
): SemanticLayout {
  return drainLayoutSteps(
    layoutWithCharacterHeadersSteps(part, options, function* (opts) {
      return run(opts);
    })
  );
}

/** Only the pass with the saved header can pause. Live header passes finish together. */
export function* layoutWithCharacterHeadersSteps(
  part: OoxmlPart,
  options: SemanticLayoutOptions,
  run: (options: SemanticLayoutOptions) => LayoutSteps<SemanticLayout>
): LayoutSteps<SemanticLayout> {
  const setup = characterHeaderSetup(part, options);
  const { session } = options;
  if (!setup) {
    if (session) sessionSeeds.delete(session);
    return yield* run(options);
  }
  const { furniture, dynamic, queries, index } = setup;
  const seed = resumableSeed(options, index);
  // Only live projections enter this history. A stale saved result is not a reserve floor.
  const reserves: number[] = seed ? [...seed.reserves] : [];
  let admittedReserves: number[] = seed ? [...seed.reserves] : [];
  const project = (
    values: readonly ReadonlyMap<string, string>[],
    contexts: readonly FieldPageContext[],
    token: string,
    warm = false
  ): SemanticLayoutOptions => {
    if (!warm) admittedReserves = [];
    const replacements = new Map<PageFurniture, PageFurniture>();
    for (const original of furniture) {
      const replacement: PageFurniture = { ...original };
      const cache = new Map<string, HeaderFooterStoryLayout>();
      const projectedHeights = new Map<number, number>();
      registerCharacterHeaderPages(replacement, {
        token,
        reserveHeight: (page) => {
          // A continued section can project its header without owning the sheet's
          // inset. Only an inset read admits its live height into reserve history.
          const height = Math.max(reserves[page] ?? 0, projectedHeights.get(page) ?? 0);
          reserves[page] = height;
          admittedReserves[page] = height;
          return height;
        },
        resolve(variant, page) {
          const story = original.headers.get(variant);
          const selected = values[page];
          if (!story || !dynamic.has(story) || !selected?.size) {
            projectedHeights.delete(page);
            return story;
          }
          const key = `${variant}:${page}`;
          let projected = cache.get(key);
          if (!projected) {
            projected = story.withPageContext({
              ...contexts[page]!,
              characterStyleValues: selected,
            });
            cache.set(key, projected);
          }
          projectedHeights.set(page, projected.flowHeight);
          return projected;
        },
      });
      replacements.set(original, replacement);
    }
    return {
      ...options,
      furniture: options.furniture ? replacements.get(options.furniture) : undefined,
      sectionFurniture: options.sectionFurniture?.map((value) =>
        value ? replacements.get(value) : undefined
      ),
    };
  };
  const textTokens = new Map<string, string>();
  const tokenOf = (
    values: readonly ReadonlyMap<string, string>[],
    contexts: readonly FieldPageContext[]
  ) =>
    stableHash(
      JSON.stringify(
        values.map((value, page) => [
          characterStyleValuesToken(value, textTokens),
          contexts[page],
          reserves[page] ?? 0,
        ])
      )
    );
  const contextsOf = (layout: SemanticLayout): readonly FieldPageContext[] =>
    layout.pages.map((page) => ({
      pageNumber: page.pageFieldSource?.pageNumber ?? page.index + 1,
      pageCount: layout.pages.length,
      sectionPageCount: page.pageFieldSource?.sectionPageCount ?? layout.pages.length,
      format: page.pageFieldSource?.format,
      sheetNumber: page.index + 1,
    }));
  let previousToken = seed?.cacheToken ?? '';
  let lastPass: HeaderValues | undefined = seed;
  const valuesOf = (layout: SemanticLayout) =>
    characterStylePageValues(index, layout, [...queries.values()], options.listItems);
  // STYLEREF (§17.16.5.59) in w:hdr (CT_HdrFtr, ECMA-376 Part 1 §17.10.4)
  // can change the body inset. After such a change, keep the saved and live
  // checkpoints separate. Alternating their geometry in one session resets every
  // w:sectPr (CT_SectPr, §§17.6.17 and 17.6.18) on every edit. Remove the saved pass while
  // it can pause, so an interrupted run cannot publish partial checkpoints.
  const prior = session && sessionSeeds.get(session);
  const saved = prior && !seed ? (prior.saved ?? createLayoutSession()) : undefined;
  if (session && saved) sessionSeeds.delete(session);
  let current = seed
    ? drainLayoutSteps(run(project(seed.values, seed.contexts, previousToken, true)))
    : yield* run(saved ? { ...options, session: saved } : options);
  const seen = new Set<string>();
  if (previousToken) seen.add(previousToken);
  for (let pass = 0; pass < MAX_CHARACTER_HEADER_PASSES; pass += 1) {
    const values = valuesOf(current);
    const contexts = contextsOf(current);
    // The first pass showed saved results. When no header changes height under the values it
    // selects, that pass already placed the body the projected passes would place, so only
    // the header fragments change. A pass reused from an earlier revision can carry headers
    // that showed other values, so this also runs when every value is empty.
    if (pass === 0 && !previousToken) {
      const settled = headersWithStyleValues(current, values, contexts, furniture, dynamic);
      if (settled || values.every((value) => value.size === 0)) {
        // Live values fit again. Restore the caller's own checkpoints at the saved
        // height once. The removed seed prevents another private pass.
        if (saved) return yield* layoutWithCharacterHeadersSteps(part, options, run);
        return settled ?? current;
      }
    }
    // The inset reader raises and consumes the reserve together. When it
    // admitted every reserve, compare the live fields directly. This avoids
    // serializing and hashing every page twice to exclude reserve changes.
    const previous = lastPass;
    const settled =
      previous &&
      previous.values.length === values.length &&
      values.every((value, page) => {
        const before = previous.contexts[page]!;
        const after = contexts[page]!;
        return (
          (admittedReserves[page] ?? 0) === (reserves[page] ?? 0) &&
          samePageContext(before, after) &&
          sameCharacterStyleValues(previous.values[page]!, value)
        );
      });
    const token = settled ? previousToken : tokenOf(values, contexts);
    if (token === previousToken) {
      if (options.session)
        sessionSeeds.set(options.session, {
          saved: saved ?? prior?.saved,
          index,
          cacheToken: previousToken,
          options,
          reserves: [...reserves],
          values,
          contexts,
        });
      return current;
    }
    if (seen.has(token)) throw new Error('character-style header layout did not converge');
    seen.add(token);
    previousToken = token;
    lastPass = { values, contexts };
    // A w:hdr (CT_HdrFtr, §17.10.4) containing STYLEREF (§17.16.5.59)
    // can wrap to a different height from the saved result and keep
    // that height through many edits. Retain only the original projection
    // under its own token. Publish fresh header text over that layout.
    if (
      pass === 0 &&
      session &&
      saved &&
      prior &&
      token !== prior.cacheToken &&
      options.styleCascade === prior.options.styleCascade &&
      options.measurer === prior.options.measurer &&
      sameProjectedHeights(prior, lastPass, dynamic, queries, part, options) &&
      tokenOf(prior.values, prior.contexts) === prior.cacheToken
    ) {
      const projected = drainLayoutSteps(
        run(project(prior.values, prior.contexts, prior.cacheToken))
      );
      const nextContexts = contextsOf(projected);
      // If pagination moves a field or its source, restart the usual
      // projection loop with its own reserves and convergence history.
      if (
        nextContexts.length === contexts.length &&
        nextContexts.every((next, i) => samePageContext(contexts[i]!, next)) &&
        valuesOf(projected).every((value, i) => sameCharacterStyleValues(values[i]!, value))
      ) {
        const changed = headersWithStyleValues(projected, values, contexts, furniture, dynamic);
        if (changed) {
          sessionSeeds.set(session, {
            saved,
            index,
            options,
            needsSwap: true,
            cacheToken: prior.cacheToken,
            values: prior.values,
            contexts: prior.contexts,
            reserves: [],
          });
          return changed;
        }
      }
      reserves.length = 0;
    }
    current = drainLayoutSteps(run(project(values, contexts, token)));
  }
  throw new Error('character-style header layout exceeded its pass limit');
}

/** The same revision's settled state, when this pass repeats it with identical options. */
function resumableSeed(options: SemanticLayoutOptions, index: object) {
  const candidate = options.session ? sessionSeeds.get(options.session) : undefined;
  if (candidate?.index !== index || candidate.needsSwap) return undefined;
  const previous = candidate.options;
  const keys = new Set([...Object.keys(previous), ...Object.keys(options)]);
  for (const key of keys) {
    if (key === 'session') continue;
    const before = previous[key as keyof SemanticLayoutOptions];
    const after = options[key as keyof SemanticLayoutOptions];
    if (key === 'sectionFurniture' && Array.isArray(before) && Array.isArray(after)) {
      if (before.length !== after.length || before.some((value, i) => value !== after[i]))
        return undefined;
    } else if (before !== after) return undefined;
  }
  return candidate;
}

/** The header queries a pass must project, or null when none apply and one pass suffices. */
function characterHeaderSetup(part: OoxmlPart, options: SemanticLayoutOptions) {
  if (options.showFieldCodes) return null;
  const furniture = new Set<PageFurniture>();
  if (options.furniture) furniture.add(options.furniture);
  for (const value of options.sectionFurniture ?? []) if (value) furniture.add(value);
  const queries = new Map<string, CharacterStyleField>();
  const dynamic = new Set<HeaderFooterStoryLayout>();
  for (const value of furniture) {
    for (const story of value.headers.values()) {
      if (!story.part) continue;
      const found = fields(story.part);
      if (found.length) dynamic.add(story);
      for (const query of found) queries.set(query.key, query);
    }
  }
  const styles = options.styleCascade;
  if (!styles) return null;
  const paragraphStyles = new Set<string>();
  for (const [key, query] of queries) {
    const style = styleNamed(styles, query.name);
    if (!style) queries.delete(key);
    else if (style.type === 'paragraph') paragraphStyles.add(style.styleId);
  }
  if (!queries.size) return null;
  if (queries.size > 128) throw new Error('character-style header queries exceed their bound');
  const index = characterStyleIndex(part, options, paragraphStyles);
  if (!index) return null;
  return { furniture, dynamic, queries, index };
}

function samePageContext(a: FieldPageContext, b: FieldPageContext): boolean {
  return (
    a.pageNumber === b.pageNumber &&
    a.pageCount === b.pageCount &&
    a.sectionPageCount === b.sectionPageCount &&
    a.format === b.format &&
    a.sheetNumber === b.sheetNumber
  );
}

// Check every possible header of every affected page. A section can
// consult a different variant before it finishes pagination. Bound the
// extra work. Leave page fields and anchored drawings to normal placement.
function sameProjectedHeights(
  before: HeaderValues,
  after: HeaderValues,
  dynamic: ReadonlySet<HeaderFooterStoryLayout>,
  queries: ReadonlyMap<string, CharacterStyleField>,
  part: OoxmlPart,
  options: SemanticLayoutOptions
): boolean {
  if (before.values.length !== after.values.length) return false;
  // An even page with w:mirrorMargins (CT_OnOff, §17.15.1.57) or a side
  // gutter (w:pgMar, CT_PageMar, §17.6.11) may reposition a header table.
  if (
    [...dynamic].some((story) => story.positionedContent) &&
    (options.geometry?.evenPageMargin ||
      options.pageMarginSettings?.mirrorMargins ||
      enumerateDocumentSections(part, options.displayMode, options.revisionAuthorFilter).some(
        (section) => section.properties.margins.gutterTwips
      ))
  )
    return false;
  for (const story of dynamic) {
    if (!story.part || story.anchoredDrawings?.length || storyNeedsPageFields(story.pageFieldNeeds))
      return false;
  }
  let remaining = 64;
  for (let page = 0; page < before.values.length; page++) {
    const context = after.contexts[page]!;
    if (!samePageContext(before.contexts[page]!, context)) return false;
    const from = before.values[page]!,
      to = after.values[page]!;
    if (sameCharacterStyleValues(from, to)) continue;
    remaining -= dynamic.size;
    if (!from.size || !to.size || remaining < 0) return false;
    const names: string[] = [];
    for (const key of new Set([...from.keys(), ...to.keys()])) {
      if (from.get(key) === to.get(key)) continue;
      const query = queries.get(key);
      if (!query) return false;
      names.push(query.name);
    }
    try {
      for (const story of dynamic) {
        // A section may share this page with a different header. Check
        // every candidate that can refer to any of the changed styles.
        if (!names.some((name) => mayReferenceStyle(story.part!.root, name))) continue;
        const left = story.withPageContext({ ...context, characterStyleValues: from });
        const right = story.withPageContext({ ...context, characterStyleValues: to });
        if (
          left.flowHeight !== right.flowHeight ||
          left.anchoredDrawings?.length ||
          right.anchoredDrawings?.length
        )
          return false;
      }
    } catch {
      // An unused variant might not fit. Actual placement reports any failure.
      return false;
    }
  }
  return true;
}
