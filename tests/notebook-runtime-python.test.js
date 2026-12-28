import test from 'node:test';
import assert from 'node:assert/strict';
import { notebookFromFile } from '../public/src/shared/notebook-convert.js';
import { notebookToPyScript } from '../public/src/shared/notebook-export.js';
import { PY_PACKS, withRequired, withDependents } from '../public/src/shared/python-packs.js';

test('a Python notebook round-trips through .py', () => {
  const cells = [{ type: 'markdown', source: 'Intro' }, { type: 'code', source: 'x = 1\nprint(x)' }];
  const text = notebookToPyScript({ title: 'T', description: '', source: '', runtime: 'python', cells });
  const back = notebookFromFile('t.py', text);
  assert.equal(back.runtime, 'python');
  assert.deepEqual(back.content.cells.map((c) => [c.type, c.source]), cells.map((c) => [c.type, c.source]));
});

test('pack requirements and dependents', () => {
  assert.deepEqual(withRequired('ml'), ['basic', 'science', 'ml']);
  assert.deepEqual(withDependents('science'), ['science', 'ml']);
  assert.equal(withDependents('basic').length, Object.keys(PY_PACKS).length);
});
