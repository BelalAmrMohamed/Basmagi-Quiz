import "./helpers/dom-stub.js";
import test from "node:test";
import assert from "node:assert/strict";
import {
  CHANGED_SINCE_ATTACH_HINT, CHANGED_SINCE_ATTACH_NOTE, HYDRATION, attachmentChangedSinceAttach, attachmentsFromPersisted,
  createAttachmentHydrator, hydrationNote, resolvePlatformRefFromManifest, toAttachmentRef, treeFingerprint,
} from "../public/src/components/ai-agent/core/attachment-refs.js";
import { toPersistedMessages, serializeWireMessage } from "../public/src/components/ai-agent/core/chat-messages.js";
import { expandPlatformAttachment } from "../public/src/components/ai-agent/core/chat-attachments.js";
import { buildPlatformFolderAttachment } from "../public/src/components/ai-agent/core/platform-attachment.js";
import { prependUndoNotes } from "../public/src/components/ai-agent/core/undo.js";

const makeTree = (extra = []) => ({
  F: { key: "F", name: "Physics", path: ["F"], subcategories: [], exams: [{ id: "EX1", title: "Midterm", questionCount: 5 }], lessons: [], youtube: [],
    notebooks: [{ id: "nb-1", title: "Lecture 1", runtime: "matlab", cellCount: 3 }, ...extra] },
});
const folderOf = (tree) => buildPlatformFolderAttachment(tree.F, tree);
const stored = (tree) => attachmentsFromPersisted(toPersistedMessages([{ role: "user", content: "x", attachments: [folderOf(tree)] }])[0])[0];
const hydrate = async (stub, tree) => {
  await createAttachmentHydrator({ resolvePlatform: (ref) => resolvePlatformRefFromManifest(ref, { categoryTree: tree, examList: [] }) }).hydrate(stub);
  return stub;
};

test("the fingerprint is 8 hex chars, stable, order-aware, and sees a rename that counts would miss", () => {
  const t = folderOf(makeTree()).payload.tree;
  assert.match(treeFingerprint(t), /^[0-9a-f]{8}$/);
  assert.equal(treeFingerprint(t), treeFingerprint(JSON.parse(JSON.stringify(t))));
  const renamed = JSON.parse(JSON.stringify(t));
  renamed[0].children[1].title = "Lecture 1 (new)";
  assert.notEqual(treeFingerprint(renamed), treeFingerprint(t));
  const swapped = JSON.parse(JSON.stringify(t));
  swapped[0].children.reverse();
  assert.notEqual(treeFingerprint(swapped), treeFingerprint(t));
  assert.equal(treeFingerprint([]), "");
  assert.equal(treeFingerprint(undefined), "");
});

test("a folder/course reference stores the fingerprint; other kinds and files do not", () => {
  const ref = toAttachmentRef(folderOf(makeTree()));
  assert.equal(ref.fp, treeFingerprint(folderOf(makeTree()).payload.tree));
  assert.equal(toAttachmentRef({ kind: "quiz", id: "EX1", title: "Q", source: "platform" }).fp, undefined);
  assert.equal(toAttachmentRef({ kind: "file", name: "a.txt" }).fp, undefined);
  assert.equal(toAttachmentRef({ kind: "folder", id: "F", title: "no tree" }).fp, undefined);
});

test("a stub keeps its stored fingerprint, so saving after a hydration cannot hide the change", async () => {
  const stub = stored(makeTree());
  const attachFp = stub.fp;
  await hydrate(stub, makeTree([{ id: "nb-2", title: "Lecture 2", runtime: "matlab", cellCount: 1 }]));
  assert.equal(stub.fp, attachFp);
  assert.equal(toAttachmentRef(stub).fp, attachFp);
});

test("same tree: not changed; different tree: changed (and in memory only)", async () => {
  const same = await hydrate(stored(makeTree()), makeTree());
  assert.equal(same.hydration, HYDRATION.READY);
  assert.equal(same.changedSinceAttach, undefined);
  assert.equal(hydrationNote(same), "");

  const changed = await hydrate(stored(makeTree()), makeTree([{ id: "nb-2", title: "Lecture 2", runtime: "matlab", cellCount: 1 }]));
  assert.equal(changed.changedSinceAttach, true);
  assert.equal(hydrationNote(changed), CHANGED_SINCE_ATTACH_NOTE);
  assert.equal("changedSinceAttach" in toAttachmentRef(changed), false);
});

test("a rename with the same counts is still detected through the fingerprint", async () => {
  const renamedTree = makeTree();
  renamedTree.F.notebooks[0].title = "Lecture 1 — revised";
  const att = await hydrate(stored(makeTree()), renamedTree);
  assert.equal(att.changedSinceAttach, true);
});

test("a chat saved before fingerprints existed falls back to the summary facts", () => {
  const current = folderOf(makeTree([{ id: "nb-2", title: "x", runtime: "matlab", cellCount: 1 }]));
  assert.equal(attachmentChangedSinceAttach({ kind: "folder", summary: folderOf(makeTree()).summary }, current), true);
  assert.equal(attachmentChangedSinceAttach({ kind: "folder", summary: current.summary }, current), false);
  assert.equal(attachmentChangedSinceAttach({ kind: "folder", summary: "  " + current.summary.replace(" — ", "  —  ") }, current), false);
  assert.equal(attachmentChangedSinceAttach({ kind: "folder" }, current), false); // nothing to compare
});

test("only folders and courses are compared", () => {
  assert.equal(attachmentChangedSinceAttach({ kind: "quiz", summary: "a" }, { kind: "quiz", summary: "b" }), false);
  assert.equal(attachmentChangedSinceAttach(null, null), false);
  assert.equal(attachmentChangedSinceAttach({ kind: "folder", fp: "deadbeef" }, { kind: "quiz" }), false);
});

test("the model is told the tree is the current one, only for a changed container", async () => {
  const wire = (att) => serializeWireMessage({ role: "user", content: "hi", attachments: [att] }, { expandPlatformAttachment, prependUndoNotes }).content;
  const changed = await hydrate(stored(makeTree()), makeTree([{ id: "nb-2", title: "Lecture 2", runtime: "matlab", cellCount: 1 }]));
  assert.ok(wire(changed).includes(CHANGED_SINCE_ATTACH_HINT));
  assert.ok(wire(changed).includes("nb-2")); // and it is the current tree
  const same = await hydrate(stored(makeTree()), makeTree());
  assert.ok(!wire(same).includes("changed after the user attached it"));
  assert.ok(!wire(folderOf(makeTree())).includes("changed after the user attached it")); // a fresh attachment
});
