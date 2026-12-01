import test from "node:test";
import assert from "node:assert/strict";

class Node_ {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.dataset = {};
    this.attrs = {};
    this.className = "";
    this.textContent = "";
    this.innerHTML = "";
    this.classList = { add: (...c) => { this.className = [this.className, ...c].filter(Boolean).join(" "); } };
  }
  append(...n) { this.children.push(...n); }
  appendChild(n) { this.children.push(n); return n; }
  setAttribute(k, v) { this.attrs[k] = v; if (k === "class") this.className = v; }
  addEventListener() {}
  querySelector(sel) {
    const cls = sel.startsWith(".") ? sel.slice(1) : null;
    for (const c of this.children) {
      if (cls && c.className.split(/\s+/).includes(cls)) return c;
      const found = c.querySelector?.(sel);
      if (found) return found;
    }
    return null;
  }
}

globalThis.document = {
  createElement: (t) => new Node_(t),
  createElementNS: (_ns, t) => new Node_(t),
  getElementById: () => null,
  addEventListener: () => {},
};
if (!globalThis.localStorage) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
}

const { createCourseCell } = await import("../public/src/features/home/course-cell.js");
const { createUserCourseCard } = await import("../public/src/features/home/user-course-card.js");
const { userContentToFolderCounts } = await import("../public/src/features/home/course-count.js");
const { EMPTY_TEXT } = await import("../public/src/features/home/folder-card-model.js");

test("createCourseCell with contents uses «عناصر» label and per-kind chips", () => {
  const cell = createCourseCell({
    name: "فيزياء",
    contents: { quizCount: 2, lessonCount: 3, videoCount: 1, playlistCount: 0, notebookCount: 0, subfolderCount: 1 },
    onActivate: () => {},
  });
  const face = cell.children[0];
  const s = face.children.find((n) => n.tag === "s");
  const chips = face.querySelector(".fc-chips");
  assert.equal(s.textContent, "7 عناصر");
  assert.ok(chips);
  assert.deepEqual(chips.children.map((c) => c.dataset.kind), ["quiz", "lesson", "youtube", "folder"]);
  assert.deepEqual(chips.children.map((c) => c.children.at(-1).textContent), ["2", "3", "1", "1"]);
  assert.equal(face.attrs["aria-label"], "فيزياء, مجلد واحد · امتحانان · 3 دروس · فيديو واحد");
});

test("createCourseCell with empty contents shows EMPTY_TEXT and no chips", () => {
  const cell = createCourseCell({
    name: "كيمياء",
    contents: { quizCount: 0, lessonCount: 0, notebookCount: 0, videoCount: 0, playlistCount: 0, subfolderCount: 0 },
    onActivate: () => {},
  });
  const face = cell.children[0];
  const s = face.children.find((n) => n.tag === "s");
  assert.equal(s.textContent, EMPTY_TEXT);
  assert.equal(face.querySelector(".fc-chips"), null);
});

test("createUserCourseCard uses «عناصر» label and per-kind chips", () => {
  const rows = [
    { id: "c1", meta: { id: "c1", type: "course", title: "برمجة", parentId: null } },
    { id: "q1", meta: { id: "q1", title: "امتحان 1", parentId: "c1" } },
    { id: "l1", meta: { id: "l1", type: "lesson", title: "درس 1", parentId: "c1" } },
    { id: "n1", meta: { id: "n1", type: "notebook", title: "دفتر 1", parentId: "c1" } },
  ];
  const card = createUserCourseCard(rows[0], {
    showContextMenu: () => {},
    navigateToFolder: () => {},
    handleDragOver: () => {},
    handleDragLeave: () => {},
    handleDrop: () => {},
    getSelectedUserContent: () => new Set(),
    updateBulkActionBar: () => {},
    readUserContent: () => rows,
    getChildren: (all, pid) => all.filter((r) => r.meta?.parentId === pid),
  });
  const summary = card.querySelector(".ucc-summary");
  const chips = card.querySelector(".fc-chips");
  assert.equal(summary.textContent, "3 عناصر");
  assert.ok(chips);
  assert.deepEqual(chips.children.map((c) => c.dataset.kind), ["quiz", "lesson", "notebook"]);
  assert.deepEqual(chips.children.map((c) => c.children.at(-1).textContent), ["1", "1", "1"]);
});

test("userContentToFolderCounts folds folderCount and courseCount into subfolderCount", () => {
  const mapped = userContentToFolderCounts({
    quizCount: 4,
    lessonCount: 2,
    notebookCount: 1,
    videoCount: 3,
    playlistCount: 1,
    folderCount: 2,
    courseCount: 3,
    total: 16,
  });
  assert.deepEqual(mapped, {
    quizCount: 4,
    lessonCount: 2,
    notebookCount: 1,
    videoCount: 3,
    playlistCount: 1,
    subfolderCount: 5,
  });
});
