import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

test('api/ stays within the 12 functions of the Vercel Hobby plan', () => {
  const files = readdirSync('api', { recursive: true }).map((f) => f.replaceAll('\\', '/'))
    .filter((f) => /\.(js|ts)$/.test(f) && !f.split('/').some((part) => part.startsWith('_')))
    .filter((f) => !/runtime:\s*["']edge["']/.test(readFileSync(`api/${f}`, 'utf8'))); // Edge functions are not counted
  assert.ok(files.length <= 12, `${files.length}: ${files.join(', ')}`);
});
