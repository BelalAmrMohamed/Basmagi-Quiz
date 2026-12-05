import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const exists = (p) => fs.existsSync(path.join(ROOT, p));
const DIR = "public/src/components/log-in";

test("the sign-in dialog lives in one folder: entry, logic, markup, styles", () => {
  for (const f of ["sign-in.js", "sign-in-dialog.js", "sign-in-markup.js", "sign-in.css"]) assert.ok(exists(`${DIR}/${f}`), f);
  assert.ok(!exists("public/src/features/home/sign-in.js"), "old logic file is gone");
  assert.ok(!exists("public/src/features/home/sign-in.css"), "old stylesheet is gone");
});

test("the entry point exposes the same API and points at the moved stylesheet", () => {
  const entry = read(`${DIR}/sign-in.js`);
  for (const name of ["openSignInDialog", "initSignInDialog", "ensureSignInDialog", "mountSignInDialog"]) assert.match(entry, new RegExp(`export (async )?function ${name}|export \\{[^}]*${name}`), name);
  assert.match(entry, /src\/components\/log-in\/sign-in\.css/);
});

test("nothing imports the removed path, and the build lists the moved stylesheet", () => {
  const walk = (d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]);
  const offenders = walk("public/src").filter((f) => f.endsWith(".js") && /features\/home\/sign-in(\.js|\.css)/.test(read(f)));
  assert.deepEqual(offenders, []);
  const build = read("scripts/build-web.mjs");
  assert.match(build, /src\/components\/log-in\/sign-in\.css/);
  assert.ok(!/features\/home\/sign-in\.css/.test(build));
});

test("only the entry point is imported from outside the folder", () => {
  const walk = (d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]);
  const bad = walk("public/src").filter((f) => !f.startsWith(DIR) && f.endsWith(".js") && /log-in\/sign-in-(dialog|markup)\.js/.test(read(f)));
  assert.deepEqual(bad, []);
});
