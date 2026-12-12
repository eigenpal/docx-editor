// The mark that tells an editor a function is an on-demand font resolver, kept apart from
// `index.ts` so the package entry stays within its line cap.

/**
 * The mark that tells `useDocxSource` a function is an on-demand resolver rather than a
 * zero-argument loader. `Symbol.for` of the same key `@docx-editor.dev/core`'s
 * `defineFontResolver` uses.
 *
 * Written out here rather than imported, for the same reason the face types in `index.ts`
 * are structural copies: this package has no runtime or type dependency on the engine, so a
 * host can install font bytes without installing an editor. A registered symbol is
 * identical across module copies, so both spellings produce the same mark.
 */
const FONT_RESOLVER_BRAND: unique symbol = Symbol.for('docx-editor.dev/font-resolver') as never;

/** The string half of the same mark; see {@link FontResolverMark}. */
const FONT_RESOLVER_MARK_KEY = 'docx-editor.dev/font-resolver';

/**
 * The TYPE-level half of the resolver mark, structurally identical to the editor
 * contract's `FontResolverMark`.
 *
 * A string key rather than a symbol precisely so the two unify without this package
 * importing anything from the engine: two `unique symbol` declarations in two packages are
 * two different types. Because they unify, `useFonts(packagedFonts())` typechecks against
 * a `FontOrigin` list that REQUIRES the mark, and a hand-written resolver that forgot
 * `defineFontResolver` does not.
 */
export interface FontResolverMark {
  /** Always `true`. Set non-enumerably on the resolvers this package builds. */
  readonly 'docx-editor.dev/font-resolver': true;
}

/** Set both halves of the mark on a resolver, non-enumerably. */
export function markResolver<T extends object>(resolve: T): T & FontResolverMark {
  const descriptor = { value: true, enumerable: false, configurable: true } as const;
  Object.defineProperty(resolve, FONT_RESOLVER_BRAND, descriptor);
  Object.defineProperty(resolve, FONT_RESOLVER_MARK_KEY, descriptor);
  return resolve as T & FontResolverMark;
}
