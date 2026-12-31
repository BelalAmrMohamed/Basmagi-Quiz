// ============================================================================
// public/src/features/home/category-sort.js
// PURE sorting helpers for published course/folder contents.
//
// Design (matches Windows Explorer + user requirements):
//   - Valid sortBy:  "name" | "updated_at" | "created_at" | "type"
//   - Valid sortDir: "asc"  | "desc"
//   - Default (when null/unset): folders sorted by name (asc), files kept in
//     their default manifest order (quiz -> lesson -> notebook -> youtube).
//   - Folders ALWAYS stay pinned at the top above files (except when sorted
//     explicitly by "type" descending, wait — user chose: "Folders always
//     pinned at the top; items below sorted by the chosen option (unless
//     sorting by Type)"). When sortBy === "type" && sortDir === "desc", folders
//     move with the type order; otherwise folders are pinned at the top and
//     sorted among themselves using the same field/direction.
// ============================================================================

export const SORT_FIELDS = [
  { id: "name", label: "الاسم" },
  { id: "updated_at", label: "تاريخ التعديل" },
  { id: "created_at", label: "تاريخ الإنشاء" },
  { id: "type", label: "النوع" },
];

export const SORT_DIRECTIONS = [
  { id: "asc", label: "تصاعدي" },
  { id: "desc", label: "تنازلي" },
];

export const VALID_SORT_BY = new Set(SORT_FIELDS.map((f) => f.id));
export const VALID_SORT_DIR = new Set(SORT_DIRECTIONS.map((d) => d.id));

const TYPE_RANK = {
  folder: 0,
  quiz: 1,
  lesson: 2,
  notebook: 3,
  youtube: 4,
};

const collator = new Intl.Collator(["ar", "en"], { numeric: true, sensitivity: "base" });

/** Normalizes DB/UI sort preference values into `{ sortBy, sortDir }` or nulls. */
export function normalizeSortPreference(sortBy, sortDir) {
  const by = VALID_SORT_BY.has(sortBy) ? sortBy : null;
  if (!by) return { sortBy: null, sortDir: null };
  const dir = VALID_SORT_DIR.has(sortDir) ? sortDir : defaultDirectionForField(by);
  return { sortBy: by, sortDir: dir };
}

/** Returns the natural default direction when switching to a field. */
export function defaultDirectionForField(sortBy) {
  return sortBy === "created_at" || sortBy === "updated_at" ? "desc" : "asc";
}

function parseTimestamp(value) {
  if (!value) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const normalized = String(value).replace(/\s+-\s+/, " ");
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? null : ms;
}

function getDisplayName(entry) {
  const item = entry.item;
  return String(item?.name ?? item?.title ?? item?.meta?.title ?? "").trim();
}

function getCreatedAtMs(entry) {
  const item = entry.item;
  return parseTimestamp(
    item?.createdAt ?? item?.created_at ?? item?.meta?.createdAt ?? item?.meta?.created_at ?? null,
  );
}

function getUpdatedAtMs(entry) {
  const item = entry.item;
  return parseTimestamp(
    item?.updatedAt ??
      item?.updated_at ??
      item?.syncedAt ??
      item?.synced_at ??
      item?.meta?.updatedAt ??
      item?.meta?.updated_at ??
      item?.meta?.syncedAt ??
      item?.createdAt ??
      item?.created_at ??
      item?.meta?.createdAt ??
      null,
  );
}

function compareNames(a, b) {
  return collator.compare(getDisplayName(a), getDisplayName(b));
}

function compareNullableNumbers(a, b, dir) {
  if (a === null && b === null) return 0;
  if (a === null) return 1; // missing timestamps always sink to the end
  if (b === null) return -1;
  return dir === "desc" ? b - a : a - b;
}

function compareByField(a, b, sortBy, sortDir) {
  const sign = sortDir === "desc" ? -1 : 1;

  if (sortBy === "name") {
    const c = compareNames(a, b);
    return c !== 0 ? c * sign : a.index - b.index;
  }

  if (sortBy === "created_at") {
    const c = compareNullableNumbers(getCreatedAtMs(a), getCreatedAtMs(b), sortDir);
    if (c !== 0) return c;
    return compareNames(a, b) || a.index - b.index;
  }

  if (sortBy === "updated_at") {
    const c = compareNullableNumbers(getUpdatedAtMs(a), getUpdatedAtMs(b), sortDir);
    if (c !== 0) return c;
    return compareNames(a, b) || a.index - b.index;
  }

  if (sortBy === "type") {
    const ra = TYPE_RANK[a.kind] ?? 99;
    const rb = TYPE_RANK[b.kind] ?? 99;
    if (ra !== rb) return (ra - rb) * sign;
    const c = compareNames(a, b);
    return c !== 0 ? c : a.index - b.index;
  }

  return a.index - b.index;
}

/**
 * Sorts published entries inside a course/folder.
 * Each entry has shape: `{ kind: "folder"|"quiz"|"lesson"|"notebook"|"youtube", item, ... }`.
 * Returns a NEW array without mutating the input.
 *
 * When `sortBy` is null/unset, returns a shallow copy in original order.
 */
export function sortCategoryEntries(entries, sortBy, sortDir) {
  const list = Array.isArray(entries) ? entries : [];
  const pref = normalizeSortPreference(sortBy, sortDir);
  if (!pref.sortBy) return list.slice();

  const indexed = list.map((entry, index) => ({ ...entry, index }));

  // Sorting by Type respects the direction for folders as well (so Type Desc
  // puts youtube -> notebook -> lesson -> quiz -> folder).
  if (pref.sortBy === "type") {
    indexed.sort((a, b) => compareByField(a, b, pref.sortBy, pref.sortDir));
    return indexed.map(({ index: _i, ...rest }) => rest);
  }

  // For Name / Date created / Date modified: folders stay pinned at the top,
  // sorted among themselves by the chosen option, and files sit below, also
  // sorted by the chosen option.
  const folders = indexed.filter((e) => e.kind === "folder");
  const files = indexed.filter((e) => e.kind !== "folder");

  folders.sort((a, b) => compareByField(a, b, pref.sortBy, pref.sortDir));
  files.sort((a, b) => compareByField(a, b, pref.sortBy, pref.sortDir));

  return [...folders, ...files].map(({ index: _i, ...rest }) => rest);
}
