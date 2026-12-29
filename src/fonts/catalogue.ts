// The fonts Kaku ships, usable with every theme: a family that came with one theme works in another,
// because the site copies its files and writes its @font-face rules (src/render/site.ts).

import { DEVICE_FONTS, KAKU_FONTS } from "../../themes/fonts.generated";

export interface KakuFontFace {
  /** One weight ("600"), or the range of a variable font ("200 900"). */
  weight: string;
  slant: string;
  /** Where Kaku serves the file, among its static assets. */
  url: string;
  range?: string;
}

export { DEVICE_FONTS, KAKU_FONTS };

/** True for a font every site can pick: one Kaku ships, or one a theme expects on the device. */
export const isKakuFont = (family: string): boolean => Object.hasOwn(KAKU_FONTS, family) || DEVICE_FONTS.includes(family);
