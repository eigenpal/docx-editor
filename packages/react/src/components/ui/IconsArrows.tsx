/**
 * Inline SVG Icons - Material Symbols, the arrow set for row and column moves.
 *
 * Official Material Symbols from Google Fonts, bundled as inline SVGs.
 * Source: https://fonts.google.com/icons
 *
 * Split from `Icons.tsx` at its line cap; `scripts/extract-icons.mjs` reads this file too.
 */

import { SvgIcon, type IconProps } from './icon-base';

export function IconArrowForward(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M647-440H160v-80h487L423-744l57-56 320 320-320 320-57-56 224-224Z" />
    </SvgIcon>
  );
}

export function IconArrowUpward(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M440-160v-487L216-423l-56-57 320-320 320 320-56 57-224-224v487h-80Z" />
    </SvgIcon>
  );
}

export function IconArrowDownward(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M440-800v487L216-537l-56 57 320 320 320-320-56-57-224 224v-487h-80Z" />
    </SvgIcon>
  );
}
