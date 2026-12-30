// The version is the same in package.json and the lock, and the README says what each version changes and what a page must
// not believe on an older store.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('..', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, root), 'utf8');

describe('the version and the README', () => {
  it('is 0.49.0 in package.json and the lock', () => {
    expect(JSON.parse(read('package.json')).version).toBe('0.49.0');
    const lock = JSON.parse(read('package-lock.json'));
    expect([lock.version, lock.packages[''].version]).toEqual(['0.49.0', '0.49.0']);
  });

  it('the README says what changes in 0.45.0, the older store, and what a store\'s own refusal means', () => {
    const readme = read('README.md').replace(/\s+/g, ' ');
    expect(readme).toContain('## What changes in 0.49.0');
    expect(readme).toContain('## What changes in 0.48.1');
    expect(readme).toContain('## What changes in 0.48.0');
    expect(readme).toContain('## What changes in 0.47.0');
    expect(readme).toContain('## What changes in 0.46.0');
    expect(readme).toContain('## What changes in 0.45.0');
    expect(readme).toContain('A page must not believe itself protected on an older store.');
    expect(readme).toContain('nothing was done under this sign-in; the browser is now signed in as someone else');
    expect(readme).toContain('ensureAnswerIsForSignIn(response, signIn, { write })');
  });
});
