import { isDevelopment } from './is-development';

/** The packaged parts that a top-level `render…` prop of `<DocxEditor>` replaces. */
const PARTS = {
  FontNotice: { prop: 'fontNotice', noun: 'font notice' },
  LoadingBar: { prop: 'loadingBar', noun: 'loading bar' },
} as const;

const warned = new Set<string>();

/**
 * Warn once, in development, when `renderFontNotice` or `renderLoadingBar` cannot do what it
 * says: it replaces the `children` of the part's own prop, and neither `false` for that prop
 * nor `chrome={false}` renders the part.
 */
export function warnRenderProp(
  part: keyof typeof PARTS,
  value: boolean | { children?: unknown },
  hasRenderProp: boolean,
  chrome: boolean
): void {
  if (!hasRenderProp || !isDevelopment()) return;
  const { prop, noun } = PARTS[part];
  const problem = !chrome
    ? `is ignored with chrome={false}, which renders no ${noun}. ` +
      `Compose <DocxEditor.${part}> yourself instead.`
    : value === false
      ? `is ignored with ${prop}={false}, which renders no ${noun}.`
      : typeof value === 'object' && value.children
        ? `replaces ${prop}.children. Pass only one.`
        : null;
  if (problem === null) return;
  const message = `[docx-editor] render${part} ${problem}`;
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(message);
}
