import { describe, expect, test } from 'vitest';
import { parseHash, toHash } from './router.svelte';

describe('category route', () => {
  test('parses a month, all time, and ignores a malformed month', () => {
    expect(parseHash('#/category/cat_x/2026-08')).toEqual({ name: 'category', id: 'cat_x', month: '2026-08' });
    expect(parseHash('#/category/cat_x')).toEqual({ name: 'category', id: 'cat_x' });
    expect(parseHash('#/category/cat_x/nonsense')).toEqual({ name: 'category', id: 'cat_x' });
  });
  test('a malformed escape in the hash reads as typed instead of throwing', () => {
    expect(parseHash('#/category/%E0')).toEqual({ name: 'category', id: '%E0' });
    expect(parseHash('#/search/100%')).toEqual({ name: 'search', q: '100%' });
  });
  test('round-trips both forms', () => {
    expect(parseHash(toHash({ name: 'category', id: 'cat_x', month: '2026-08' }))).toEqual({ name: 'category', id: 'cat_x', month: '2026-08' });
    expect(parseHash(toHash({ name: 'category', id: 'cat_x' }))).toEqual({ name: 'category', id: 'cat_x' });
  });
});

describe('what-if route', () => {
  test('#/what-if is the What If mode', () => {
    expect(parseHash('#/what-if')).toEqual({ name: 'what-if' });
    expect(toHash({ name: 'what-if' })).toBe('#/what-if');
  });
});

describe('inbox route', () => {
  test('#/inbox is the receipt inbox', () => {
    expect(parseHash('#/inbox')).toEqual({ name: 'inbox' });
    expect(toHash({ name: 'inbox' })).toBe('#/inbox');
  });
});
