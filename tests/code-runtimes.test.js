import test from "node:test";
import assert from "node:assert/strict";
import { assemble, splitCell, splitSections, validRunRequest, truncateOutput, truncateSections } from "../supabase/functions/cpp-run/assemble.js";
import { assembleRust, validFiles, splitRust, remapRust } from "../supabase/functions/cpp-run/rust.js";
import { runWandbox, runPiston, runProviders, ProvidersFailed, summarize } from "../supabase/functions/cpp-run/providers.ts";
import { handle } from "../supabase/functions/cpp-run/handler.ts";

// ── cpp-assemble ──
{
test('splitCell ignores delimiters in quoted, char, comment and raw strings', () => { const parts = splitCell('std::string a="}; // ;"; char c=\';\'; auto r=R"xx(}; // ;)xx"; // ; }\nint x=1;'); assert.equal(parts.length, 4); });
test('assemble hoists class and const declarations before ordered statements, preserving source lines', () => { const code = assemble([{ src: 'class A { public: int f(){return 1;} };\nconst int n=2;\nint x=n;' }, { src: 'A a;\nstd::cout << a.f();' }], 'all'); assert.ok(code.indexOf('class A') < code.indexOf('int main()')); assert.match(code, /cell-2/); assert.match(code, /cell-1/); });
test('main is renamed and invoked at its original cell slot', () => { const code = assemble([{ src: 'int main(){ std::cout << "hi"; return 0; }' }]); assert.match(code, /__nb_main_1/); assert.match(code, /__nb_main_1\(\);/); });
test('each cell gets independent cin input when <iostream> is included', () => { const code = assemble([{ src: '#include <iostream>\nint x;std::cin>>x;', stdin: 'NBSTDIN1)' }]); assert.match(code, /NBSTDIN1X/); const bare = assemble([{ src: 'int x;std::cin>>x;', stdin: 'hello' }]); assert.doesNotMatch(bare, /NBSTDIN/); });
test('run of the first cell returns its own output (target 0)', () => { assert.deepEqual(splitSections('one\x1e@@NB:1@@\x1e', '', 1, 0), [{ stdout: 'one', stderr: '' }]); });
test('target assembles through the requested zero based cell index and markers split sections', () => { const code = assemble([{ src: 'int x=0;' }, { src: 'x++;' }], 0); assert.doesNotMatch(code, /cell-2/); assert.deepEqual(splitSections('first\x1e@@NB:1@@\x1e second\x1e@@NB:2@@\x1e', 'e1\x1e@@NB:1@@\x1e e2\x1e@@NB:2@@\x1e', 2, 1), [{ stdout: ' second', stderr: ' e2' }]); });
test('class with main, templates, constructor init list, lambda and global directive assemble at correct scope', () => { const code = assemble([{ src: 'template<class T> T twice(T x){return x*2;}\nstruct Box { int value; Box():value{3} {} };\n//@global\nint globalValue=4;\nint main(){Box b; std::cout << twice(b.value+globalValue); return 0;}' }]); assert.match(code, /template<class T>/); assert.match(code, /Box\(\):value\{3\} \{\}/); assert.match(code, /__nb_main_1\(\)/); assert.match(code, /int globalValue=4/); });
test('preprocessor continuation is kept together; statements, if/else and do/while remain in the cell', () => { const src = '#define TWICE(x) \\\n ((x) * 2)\nint n=TWICE(3);\nif(n>3){n++;} else {n--;}\ndo { n--; } while(n>4);\nauto fn=[](int x){return x+1;};'; const parts = splitCell(src); assert.ok(parts[0].text.includes('#define TWICE(x)')); assert.ok(parts[0].text.includes('((x) * 2)')); const code = assemble([{ src }]); assert.match(code, /if\(n>3\).*else/s); assert.match(code, /do \{ n--; \} while\(n>4\);/); assert.match(code, /auto fn=\[\]\(int x\)/); });
test('cell and line #line directives survive source assembly', () => { const code = assemble([{ src: 'int x=1;\nint y = unknown_name;' }]); assert.match(code, /#line 2 "cell-1"/); });

test('request size limits reject excessive cells, source, and stdin', () => { assert.equal(validRunRequest({ cells: [{ src: 'x', stdin: 'y' }] }), true); assert.equal(validRunRequest({ cells: Array.from({ length: 201 }, () => ({ src: '' })) }), false); assert.equal(validRunRequest({ cells: [{ src: 'x'.repeat(131073) }] }), false); assert.equal(validRunRequest({ cells: [{ src: '', stdin: 'x'.repeat(32769) }] }), false); });

test('output caps are measured in UTF-8 bytes', () => { const r = truncateOutput('é'.repeat(40000), 65536); assert.equal(r.truncated, true); assert.ok(new TextEncoder().encode(r.text).length <= 65536); });

test('section streams share one 64 KiB output budget', () => { const r = truncateSections([{ stdout: 'a'.repeat(50000), stderr: 'b'.repeat(40000) }, { stdout: 'c'.repeat(30000), stderr: 'd' }]); assert.equal(r.truncated, true); assert.ok(r.sections.reduce((n, s) => n + new TextEncoder().encode(s.stdout).length, 0) <= 65536); assert.ok(r.sections.reduce((n, s) => n + new TextEncoder().encode(s.stderr).length, 0) <= 65536); });
}

// ── rust-assemble ──
{
test('splits items and statements, keeping braces in strings and if/else together', () => {
  const parts = splitRust('#[derive(Debug)]\nstruct P { x: i32 }\nlet s = "};{";\nif true { } else { }\nlet p = P { x: 1 };');
  assert.equal(parts.length, 4);
});

test('items go outside main, a cell main() is renamed and called, lines are remapped', () => {
  const { code, map } = assembleRust([{ src: 'fn main() { println!("a"); }' }, { src: 'let x = 1;\nprintln!("{x}");' }]);
  assert.ok(code.indexOf('fn __nb_main_1') < code.indexOf('fn main() {'));
  assert.match(code, /__nb_main_1\(\);/);
  const n = code.split('\n').indexOf('println!("{x}");') + 1;
  assert.equal(remapRust(`--> prog.rs:${n}:1`, map), '--> cell-2:2:1');
});

test('files are written first, and unsafe names are rejected', () => {
  const { code } = assembleRust([{ src: 'let x = 1;' }], 'all', [{ name: 'a.csv', content: 'q"#,1\r\n2' }]);
  assert.match(code, /std::fs::write\(r#"a\.csv"#, r##"q"#,1\n2"##\)/);
  assert.equal(validFiles([{ name: '../x', content: '' }]), false);
});
}

// ── cpp-providers ──
{
const OK = { compiler_error: '', compiler_message: '', program_output: 'ok', program_error: '', status: '0' };
const res = (body, status = 200) => ({ ok: status < 200 || status >= 300 ? false : true, status, json: async () => body });
/** A fetch that never answers but honours abort, like a hung upstream. */
const hang = (signal) => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
async function withFetch(fn, body) {
  const old = globalThis.fetch;
  const calls = [];
  globalThis.fetch = (url, opts) => { calls.push(String(url)); return fn(String(url), opts); };
  try { return await body(calls); } finally { globalThis.fetch = old; }
}
const sig = () => new AbortController().signal;
const fast = { compiler: 'gcc-head', limits: { wandboxMs: 60, pistonMs: 60, totalMs: 400, retryDelayMs: 1, retryMinLeftMs: 0 } };

test('Wandbox request maps compiler and program output, with no list.json call when pinned', () =>
  withFetch(async () => res(OK), async (calls) => {
    const r = await runWandbox('int main(){}', '', sig(), { compiler: 'gcc-head' });
    assert.equal(r.provider, 'wandbox'); assert.equal(r.stdout, 'ok'); assert.equal(r.ok, true);
    assert.deepEqual(calls, ['https://wandbox.org/api/compile.json']);
  }));

test('a hung compiler list never delays or fails a compile (regression: shared 20 s abort)', () =>
  withFetch(async (url, o) => (url.endsWith('list.json') ? hang(o.signal) : res(OK)), async (calls) => {
    const t = Date.now();
    const r = await runWandbox('int main(){}', '', sig(), { limits: { listMs: 40 } });
    assert.equal(r.stdout, 'ok');
    assert.ok(Date.now() - t < 500, 'compile must not wait for list.json');
    assert.ok(calls.includes('https://wandbox.org/api/compile.json'));
  }));

test('Wandbox compile errors are a result (ok:false), not a provider failure', () =>
  withFetch(async () => res({ ...OK, compiler_error: "cell-1:1:1: error: bad", program_output: '' }), async () => {
    const r = await runProviders('x', '', sig(), '', fast);
    assert.equal(r.ok, false); assert.match(r.compile, /error: bad/);
  }));

test('Piston includes authorization and maps compile/run result', () =>
  withFetch(async () => res({ compile: { code: 0, stderr: '' }, run: { stdout: '42', stderr: '', code: 0 } }), async () => {
    let seen;
    const old = globalThis.fetch;
    globalThis.fetch = async (u, o) => { seen = o; return res({ compile: { code: 0, stderr: '' }, run: { stdout: '42', stderr: '', code: 0 } }); };
    try {
      const r = await runPiston('int main(){}', '', sig(), 'secret');
      assert.equal(seen.headers.authorization, 'Bearer secret'); assert.equal(r.stdout, '42');
    } finally { globalThis.fetch = old; }
  }));

test('transient Wandbox failure is retried once, then falls back to authorized Piston', () => {
  let wandbox = 0;
  return withFetch(async (url) => {
    if (url.includes('wandbox.org')) { wandbox++; return res({}, 503); }
    return res({ compile: { code: 0, stderr: '' }, run: { stdout: 'fallback', stderr: '', code: 0 } });
  }, async () => {
    const r = await runProviders('x', '', sig(), 'token', fast);
    assert.equal(r.provider, 'piston'); assert.equal(r.stdout, 'fallback'); assert.equal(wandbox, 2);
  });
});

test('a hung Wandbox times out on its own budget and Piston still gets its turn', () =>
  withFetch(async (url, o) => (url.includes('wandbox.org') ? hang(o.signal) : res({ compile: { code: 0 }, run: { stdout: 'p', code: 0 } })), async (calls) => {
    const r = await runProviders('x', '', sig(), 'token', fast);
    assert.equal(r.provider, 'piston');
    assert.equal(calls.filter((c) => c.includes('wandbox.org')).length, 1, 'timeouts are not retried');
  }));

test('timeout without Piston: classified as timeout, names the provider, mentions missing token', () =>
  withFetch(async (url, o) => hang(o.signal), async () => {
    await assert.rejects(runProviders('x', '', sig(), '', fast), (e) => {
      assert.ok(e instanceof ProvidersFailed);
      assert.equal(e.kind, 'timeout');
      assert.match(e.message, /Wandbox: timed out after 0\.\d s/);
      assert.match(e.message, /Piston: not configured/);
      assert.deepEqual(e.attempts.map((a) => [a.provider, a.kind]), [['wandbox', 'timeout'], ['piston', 'not_configured']]);
      return true;
    });
  }));

test('rate limit is reported as such after one retry', () => {
  let n = 0;
  return withFetch(async () => { n++; return res({}, 429); }, async () => {
    await assert.rejects(runProviders('x', '', sig(), '', fast), (e) => {
      assert.equal(e.kind, 'rate_limit'); assert.equal(n, 2);
      assert.match(e.message, /Wandbox: rate limited \(HTTP 429\) \(2 tries\)/);
      return true;
    });
  });
});

test('4xx other than 429 is not retried and shows the status', () => {
  let n = 0;
  return withFetch(async () => { n++; return res({}, 403); }, async () => {
    await assert.rejects(runProviders('x', '', sig(), 'bad', fast), (e) => {
      assert.equal(n, 2, 'one Wandbox try + one Piston try');
      assert.match(e.message, /Piston: HTTP 403 error \(authorization rejected\)/);
      return true;
    });
  });
});

test('network errors and unreadable bodies are classified', async () => {
  await withFetch(async () => { throw new TypeError('fetch failed'); }, async () => {
    await assert.rejects(runProviders('x', '', sig(), '', fast), (e) => e.kind === 'network' && /network error \(fetch failed\)/.test(e.message));
  });
  await withFetch(async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json'); } }), async () => {
    await assert.rejects(runProviders('x', '', sig(), '', fast), (e) => e.kind === 'bad_response');
  });
});

test('overall deadline: remaining providers are reported as skipped, not silently dropped', () =>
  withFetch(async (url, o) => hang(o.signal), async () => {
    const outer = AbortSignal.timeout(40);
    await assert.rejects(runProviders('x', '', outer, 'token', { compiler: 'gcc-head', limits: { wandboxMs: 5000, pistonMs: 5000, totalMs: 40 } }), (e) => {
      assert.deepEqual(e.attempts.map((a) => [a.provider, a.kind]), [['wandbox', 'timeout'], ['piston', 'skipped']]);
      return true;
    });
  }));

test('summarize collapses retries per provider', () => {
  assert.equal(summarize([{ provider: 'wandbox', kind: 'http', status: 503, ms: 1 }, { provider: 'wandbox', kind: 'http', status: 503, ms: 1 }]), 'Wandbox: HTTP 503 error (2 tries).');
});
}

// ── cpp-run-handler ──
{
const HELLO = '#include <iostream>\n\nusing namespace std;\n\nint main(){\n    cout << "Hello World";\n    return 0;\n}\n\n';
const post = (body, headers = {}) => new Request('https://f.test/cpp-run', { method: 'POST', headers: { origin: 'https://basmagi-quiz.vercel.app', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const deps = (over = {}) => ({ env: (k) => ({ IP_SALT: 's' })[k], hitQuota: async () => true, runProviders: async () => ({ ok: true, stdout: 'Hello World\x1e@@NB:1@@\x1e', stderr: '\x1e@@NB:1@@\x1e', compile: '', exit: 0, signal: null, provider: 'wandbox' }), ...over });
const hang = (signal) => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));

test('Hello World request returns output split per cell and the provider name', async () => {
  let program = '';
  const r = await handle(post({ cells: [{ src: HELLO, stdin: '' }], target: 'all' }), deps({ runProviders: async (code) => { program = code; return { ok: true, stdout: 'Hello World\x1e@@NB:1@@\x1e', stderr: '\x1e@@NB:1@@\x1e', compile: '', exit: 0, provider: 'wandbox' }; } }));
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.deepEqual(j.sections, [{ stdout: 'Hello World', stderr: '' }]);
  assert.equal(j.provider, 'wandbox');
  assert.match(program, /int __nb_main_1\(\)/);
  assert.match(program, /\n__nb_main_1\(\);/);
});

test('every provider failing returns 502 with a specific message and per-provider attempts', async () => {
  const attempts = [{ provider: 'wandbox', kind: 'rate_limit', status: 429, ms: 5 }, { provider: 'wandbox', kind: 'rate_limit', status: 429, ms: 5 }, { provider: 'piston', kind: 'not_configured', ms: 0 }];
  const r = await handle(post({ cells: [{ src: HELLO }], target: 'all' }), deps({ runProviders: async () => { throw new ProvidersFailed(attempts); } }));
  const j = await r.json();
  assert.equal(r.status, 502); assert.equal(j.kind, 'rate_limit');
  assert.match(j.error, /Wandbox: rate limited \(HTTP 429\) \(2 tries\)/);
  assert.equal(j.attempts.length, 3);
});

test('end to end: a hung Wandbox yields 504 naming Wandbox, within the budget (regression)', async () => {
  const old = globalThis.fetch;
  globalThis.fetch = (url, o) => hang(o.signal);
  try {
    const t = Date.now();
    const r = await handle(post({ cells: [{ src: HELLO }], target: 'all' }), deps({
      totalMs: 300,
      runProviders: (code, stdin, signal, token) => runProviders(code, stdin, signal, token, { compiler: 'gcc-head', limits: { wandboxMs: 80, totalMs: 300 } }),
    }));
    const j = await r.json();
    assert.equal(r.status, 504); assert.equal(j.kind, 'timeout');
    assert.match(j.error, /^Compiler unavailable\. Wandbox: timed out after 0\.\d s; Piston: not configured/);
    assert.ok(Date.now() - t < 1000);
  } finally { globalThis.fetch = old; }
});

test('our own quota: 429 says so and is not blamed on a compiler; quota outage is a distinct 503', async () => {
  let r = await handle(post({ cells: [{ src: HELLO }], target: 'all' }), deps({ hitQuota: async () => false }));
  assert.equal(r.status, 429); assert.equal(r.headers.get('retry-after'), '60'); assert.equal((await r.json()).kind, 'quota');
  r = await handle(post({ cells: [{ src: HELLO }], target: 'all' }), deps({ hitQuota: async () => { throw new Error('db'); } }));
  assert.equal(r.status, 503); const j = await r.json(); assert.equal(j.kind, 'quota_unavailable'); assert.match(j.error, /not a compiler problem/);
});

test('bad JSON, oversize, bad target and wrong method have precise errors', async () => {
  assert.equal((await handle(post('{nope'), deps())).status, 400);
  assert.equal((await handle(post({ cells: [{ src: 'x'.repeat(140000) }], target: 'all' }), deps())).status, 413);
  assert.equal((await handle(post({ cells: [{ src: 'int x;' }], target: 5 }), deps())).status, 400);
  assert.equal((await handle(new Request('https://f.test/', { method: 'GET' }), deps())).status, 405);
});

test('unexpected failures are internal errors, not "compiler unavailable"', async () => {
  const r = await handle(post({ cells: [{ src: HELLO }], target: 'all' }), deps({ runProviders: async () => { throw new TypeError('boom'); } }));
  const j = await r.json(); assert.equal(r.status, 500); assert.equal(j.kind, 'internal'); assert.match(j.error, /boom/);
});

test('CORS: allowed origin is echoed, OPTIONS preflight succeeds', async () => {
  const r = await handle(new Request('https://f.test/', { method: 'OPTIONS', headers: { origin: 'http://localhost:8080' } }), deps());
  assert.equal(r.headers.get('access-control-allow-origin'), 'http://localhost:8080');
});
}
