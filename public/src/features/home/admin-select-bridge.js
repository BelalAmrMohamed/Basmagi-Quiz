// Lets an item's «إدارة» submenu start selection mode in the current course / folder view.
// The view's admin toolbar registers a handler; menus ask for a «تحديد» action only while one is live.
import { CHECK_SQUARE_ICON_SVG } from "./icons.js";

let current = null; // { fn, alive }

/** Registers the view's handler. `alive()` says whether its grid is still on the page. */
export function setSelectHandler(fn, alive) {
  current = { fn, alive };
}

export const canSelectInView = () => Boolean(current && current.alive());

export function requestSelect(item) {
  if (canSelectInView()) current.fn(item);
}

/** [] outside a selectable view, otherwise the single «تحديد» submenu action for `item`. */
export function selectActions(item) {
  return canSelectInView()
    ? [{ label: "تحديد", icon: CHECK_SQUARE_ICON_SVG, onClick: () => requestSelect(item) }]
    : [];
}
