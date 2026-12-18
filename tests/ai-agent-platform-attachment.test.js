import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPlatformCourseAttachment,
  buildPlatformFolderAttachment,
  countAttachmentTree,
  findAttachmentNode,
  treeCountFacts,
} from "../public/src/components/ai-agent/core/platform-attachment.js";
import { expandPlatformAttachment } from "../public/src/components/ai-agent/core/chat-attachments.js";
import { parseFacts } from "../public/src/components/ai-agent/ai-agent-attachment-preview.js";

// Shaped like quizManifest.js's categoryTree: `subcategories` holds child KEYS.
const categoryTree = {
  "Image Processing": {
    key: "Image Processing", name: "Image Processing", path: ["Image Processing"],
    subcategories: ["Image Processing/Lecture Codes", "Image Processing/Empty"],
    exams: [{ id: "EX1", dbId: "db-1", title: "Midterm", questionCount: 20 }],
    lessons: [{ id: "les-1", slug: "intro", title: "Intro", sectionCount: 4, passwordProtected: true }],
    notebooks: [], youtube: [],
  },
  "Image Processing/Lecture Codes": {
    key: "Image Processing/Lecture Codes", name: "Lecture Codes", path: ["Image Processing", "Lecture Codes"], parent: "Image Processing",
    subcategories: [], exams: [], lessons: [],
    notebooks: [
      { id: "nb-1", title: "Lecture 4 - Cropping", runtime: "matlab", cellCount: 12 },
      { id: "nb-2", title: "Lecture 5", runtime: "matlab", cellCount: 8 },
    ],
    youtube: [
      { itemType: "youtube_video", id: "yt-1", title: "Cropping explained", youtubeId: "dQw4w9WgXcQ", durationSeconds: 125, channelTitle: "Ch" },
      { itemType: "youtube_playlist", id: "yt-2", title: "All lectures", playlistId: "PL1", totalCount: 9 },
    ],
  },
  "Image Processing/Empty": { key: "Image Processing/Empty", name: "Empty", path: ["Image Processing", "Empty"], parent: "Image Processing", subcategories: [], exams: [], lessons: [], notebooks: [], youtube: [] },
};

test("a folder that holds only notebooks is no longer reported as empty", () => {
  const att = buildPlatformFolderAttachment(categoryTree["Image Processing/Lecture Codes"], categoryTree);
  assert.equal(att.kind, "folder");
  assert.equal(att.payload.tree[0].children.length, 4);
  assert.equal(att.payload.totalNotebookCount, 2);
  assert.match(att.summary, /عدد الدفاتر: 2/);
});

test("a course tree carries every kind of content, recursively", () => {
  const att = buildPlatformCourseAttachment(categoryTree["Image Processing"], categoryTree);
  assert.equal(att.kind, "course");
  assert.deepEqual(
    { q: att.payload.totalQuizCount, l: att.payload.totalLessonCount, n: att.payload.totalNotebookCount, v: att.payload.totalVideoCount, p: att.payload.totalPlaylistCount, f: att.payload.totalFolderCount },
    { q: 1, l: 1, n: 2, v: 1, p: 1, f: 2 },
  );
  const root = att.payload.tree[0];
  assert.equal(root.kind, "course");
  const codes = root.children.find((c) => c.id === "Image Processing/Lecture Codes");
  assert.deepEqual(codes.children.map((c) => c.kind), ["notebook", "notebook", "youtube", "youtube"]);
  assert.equal(codes.children[2].youtubeId, "dQw4w9WgXcQ");
  assert.equal(codes.children[2].duration, "2:05");
  assert.equal(codes.children[3].videoCount, 9);
  const lesson = root.children.find((c) => c.kind === "lesson");
  assert.equal(lesson.passwordProtected, true);
});

test("the summary stays in the 'label: value — label: value' shape the preview parses", () => {
  const att = buildPlatformCourseAttachment(categoryTree["Image Processing"], categoryTree);
  const facts = parseFacts(att.summary);
  assert.ok(facts && facts.length >= 5);
  assert.equal(treeCountFacts(countAttachmentTree([])), "المحتوى: فارغ");
  assert.ok(parseFacts("المحتوى: فارغ"));
});

test("a parent cycle in the category tree cannot loop forever", () => {
  const loop = { a: { key: "a", name: "a", subcategories: ["b"] }, b: { key: "b", name: "b", subcategories: ["a"] } };
  const att = buildPlatformFolderAttachment(loop.a, loop);
  assert.equal(att.payload.tree[0].children[0].children[0].children.length, 0);
});

test("findAttachmentNode finds nested leaves by id, dbId or slug, and only of the asked kinds", () => {
  const att = buildPlatformCourseAttachment(categoryTree["Image Processing"], categoryTree);
  assert.equal(findAttachmentNode(att, "nb-1", ["lesson", "notebook"]).title, "Lecture 4 - Cropping");
  assert.equal(findAttachmentNode(att, "db-1", ["quiz"]).id, "EX1");
  assert.equal(findAttachmentNode(att, "intro", ["lesson", "notebook"]).id, "les-1");
  assert.equal(findAttachmentNode(att, "nb-1", ["quiz"]), null);
  assert.equal(findAttachmentNode(att, "", ["quiz"]), null);
});

test("the model is told how to read a tree and is never asked to paste content", () => {
  const att = buildPlatformFolderAttachment(categoryTree["Image Processing/Lecture Codes"], categoryTree);
  const text = expandPlatformAttachment(att);
  assert.match(text, /fetch_attached_lesson/);
  assert.match(text, /Lecture 4 - Cropping/);
  assert.match(text, /nb-1/);
});

test("an attachment picked without content still exposes its id to the model", () => {
  const text = expandPlatformAttachment({ kind: "quiz", id: "EX1", title: "Midterm", source: "platform" });
  assert.match(text, /EX1/);
});

import { describeAttachment } from "../public/src/components/ai-agent/core/chat-attachments.js";
import { collectLeafNodes, nodeToAttachment, findNodeInAttachments } from "../public/src/components/ai-agent/core/platform-attachment.js";
import { findSupersededTreeAttachments, collectConversationAttachments } from "../public/src/components/ai-agent/core/turn-runner.js";
import { serializeWireMessage } from "../public/src/components/ai-agent/core/chat-messages.js";

test("describeAttachment gives every kind a title, subtitle and accent", () => {
  assert.deepEqual(
    (({ accent, badge, subtitle }) => ({ accent, badge, subtitle }))(describeAttachment({ kind: "file", name: "report.pdf", mimeType: "application/pdf", base64: "A".repeat(4096) })),
    { accent: "pdf", badge: "PDF", subtitle: "PDF · 3 KB" },
  );
  const img = describeAttachment({ kind: "file", name: "s.png", mimeType: "image/png", base64: "AAAA" });
  assert.equal(img.accent, "image");
  assert.match(img.thumb, /^data:image\/png;base64,/);
  const nb = describeAttachment({ kind: "lesson", itemType: "notebook", title: "L4", summary: "عدد الخلايا: 12 — x: y" });
  assert.equal(nb.accent, "notebook");
  assert.equal(nb.subtitle, "دفتر · عدد الخلايا: 12");
  assert.equal(describeAttachment({ kind: "folder", title: "F" }).accent, "folder");
  assert.equal(describeAttachment({ kind: "youtube", itemType: "youtube_video", title: "V" }).accent, "youtube");
});

test("leaves of an attachment can be listed and attached on their own", () => {
  const att = buildPlatformCourseAttachment(categoryTree["Image Processing"], categoryTree);
  assert.deepEqual(collectLeafNodes([att], ["notebook"]).map((n) => n.id), ["nb-1", "nb-2"]);
  const nb = nodeToAttachment(findNodeInAttachments([att], "nb-2", ["notebook"]));
  assert.equal(nb.kind, "lesson");
  assert.equal(nb.itemType, "notebook");
  assert.equal(nodeToAttachment({ kind: "folder", id: "x" }), null);
  const yt = nodeToAttachment(findNodeInAttachments([att], "yt-1", ["youtube"]));
  assert.equal(yt.kind, "youtube");
  assert.equal(yt.payload.youtubeId, "dQw4w9WgXcQ");
});

test("a folder attached twice sends its tree once: older copies are compact", () => {
  const first = buildPlatformFolderAttachment(categoryTree["Image Processing/Lecture Codes"], categoryTree);
  const again = buildPlatformFolderAttachment(categoryTree["Image Processing/Lecture Codes"], categoryTree);
  const history = [{ role: "user", content: "a", attachments: [first] }, { role: "assistant", content: "ok" }, { role: "user", content: "b", attachments: [again] }];
  const superseded = findSupersededTreeAttachments(history);
  assert.ok(superseded.has(first) && !superseded.has(again));
  const deps = { expandPlatformAttachment, prependUndoNotes: (c) => c, compactAttachmentIds: superseded };
  const old = serializeWireMessage(history[0], deps).content;
  const latest = serializeWireMessage(history[2], deps).content;
  assert.ok(!old.includes("Lecture 4 - Cropping") && old.includes(String(first.id)));
  assert.ok(latest.includes("Lecture 4 - Cropping"));
  assert.equal(collectConversationAttachments(history).length, 2);
});
