// The product's own mark. The artwork is the built favicon (webpack.config.js derives it from
// media/schaltpult.svg), which the server serves without a session, so sign-in can show it too.

import { h } from "../webview/dom.js";

export const BRAND_NAME = "Schaltpult";

/** Decorative: the name beside it, or the surface's own heading, carries the meaning. */
export function brandMark(size: number): HTMLImageElement {
  const mark = h("img", "brand-mark");
  mark.src = "/favicon.svg";
  mark.alt = "";
  mark.width = size;
  mark.height = size;
  mark.draggable = false;
  return mark;
}

/** The mark with the product name. Not a control: there is no home view to open. */
export function brandLockup(size: number): HTMLElement {
  const brand = h("div", "brand");
  const name = h("span", "brand-name");
  name.textContent = BRAND_NAME;
  brand.append(brandMark(size), name);
  return brand;
}
