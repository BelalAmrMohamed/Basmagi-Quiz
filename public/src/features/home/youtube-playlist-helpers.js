// PURE helpers for the playlist window list (no DOM).
export const SEARCH_MIN_ITEMS = 12; // the search box shows only with MORE than this many items

/** Arabic-friendly normalisation: no diacritics/tatweel, alef/ya/ta-marbuta unified, lower case. */
export function normalizeText(s) {
  return String(s ?? "")
    .normalize("NFKC")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[\u0622\u0623\u0625\u0671]/g, "\u0627")
    .replace(/\u0649/g, "\u064A")
    .replace(/\u0629/g, "\u0647")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export const shouldShowSearch = (count) => count > SEARCH_MIN_ITEMS;

/** Indices of items whose title matches every word of the query. Empty query = all. */
export function filterPlaylistItems(items, query) {
  const words = normalizeText(query).split(" ").filter(Boolean);
  const out = [];
  (items || []).forEach((it, i) => {
    const title = normalizeText(it?.title);
    if (words.every((w) => title.includes(w))) out.push(i);
  });
  return out;
}
