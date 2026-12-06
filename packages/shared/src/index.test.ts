import { describe, expect, it } from 'vitest';
import { isValidPin, isValidUsername } from './index.js';

describe('account rules', () => {
  it('accepts lowercase-only usernames of 3–30 letters', () => {
    expect(isValidUsername('abel')).toBe(true);
    expect(isValidUsername('Abel')).toBe(false);
    expect(isValidUsername('abel1')).toBe(false);
    expect(isValidUsername('ab')).toBe(false);
    expect(isValidUsername('a'.repeat(31))).toBe(false);
  });
  it('accepts exactly four digits as a PIN', () => {
    expect(isValidPin('0420')).toBe(true);
    expect(isValidPin('123')).toBe(false);
    expect(isValidPin('12345')).toBe(false);
    expect(isValidPin('12a4')).toBe(false);
  });
});
