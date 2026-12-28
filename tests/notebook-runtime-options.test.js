import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NOTEBOOK_RUNTIMES } from '../public/src/shared/content-rules.js';

test('the create page offers every notebook runtime', () => {
  const html = readFileSync('public/notebook.html', 'utf8');
  const select = html.slice(html.indexOf('id="cnbRuntime"'));
  const options = [...select.slice(0, select.indexOf('</select>')).matchAll(/value="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(options.sort(), [...NOTEBOOK_RUNTIMES].sort());
});
