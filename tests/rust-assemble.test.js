import test from 'node:test';
import assert from 'node:assert/strict';
import { assembleRust, validFiles, splitRust, remapRust } from '../supabase/functions/cpp-run/rust.js';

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
