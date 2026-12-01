// Records `-webkit-` style writes. happy-dom drops `-webkit-text-stroke-*` and
// `-webkit-text-fill-color` from inline styles (capricorn86/happy-dom#2401), so a test reads
// what paint wrote instead of what the style object kept. happy-dom calls `setProperty` on
// the target behind its style proxy, so writes are one ordered list, not keyed by style.
// The page's inherited-text reset is left out: every painted page writes it. So are the
// measured-text pins, which every text element writes as the reset value or `inherit`.

import { INHERITED_TEXT_RESET, MEASURED_TEXT_PROPERTIES } from '../page-host-isolation.ts';

const PAGE_RESET = new Set([
  ...INHERITED_TEXT_RESET.map(([name, value]) => `${name}:${value}`),
  ...MEASURED_TEXT_PROPERTIES.map(([name]) => `${name}:inherit`),
  ...MEASURED_TEXT_PROPERTIES.map(([name, value]) => `${name}:${value}`),
]);

/** Each `-webkit-` property paint writes, in order, until `stop()`. */
export function recordWebkitStyleWrites(): {
  readonly writes: Array<readonly [name: string, value: string]>;
  stop(): void;
} {
  const proto = CSSStyleDeclaration.prototype;
  const setProperty = proto.setProperty;
  const writes: Array<readonly [string, string]> = [];
  proto.setProperty = function (this: CSSStyleDeclaration, name, value, priority) {
    if (name.startsWith('-webkit-') && !PAGE_RESET.has(`${name}:${String(value)}`))
      writes.push([name, String(value)]);
    return setProperty.call(this, name, value, priority);
  };
  return {
    writes,
    stop: () => {
      proto.setProperty = setProperty;
    },
  };
}
