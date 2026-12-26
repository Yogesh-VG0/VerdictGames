import { describe, expect, it } from 'vitest';
import { getPasswordValidationError, passwordFeedback } from './password';

describe('password policy for new credentials', () => {
  it('accepts long passphrases with spaces and four character types', () => {
    expect(getPasswordValidationError('Velvet otters visit the moon 7!')).toBeNull();
    expect(getPasswordValidationError('A varied password with spaces 2! ')).toBeNull();
    expect(getPasswordValidationError('Lo4!'.repeat(16))).toBeNull();
  });
  it('requires fifteen Unicode code points and respects the bcrypt byte limit', () => {
    expect(getPasswordValidationError('short password')).toContain('15');
    expect(getPasswordValidationError('a'.repeat(73))).toContain('72');
    expect(getPasswordValidationError('🌙'.repeat(14))).toContain('15');
    expect(getPasswordValidationError('🌙'.repeat(19))).toContain('72');
    expect(getPasswordValidationError('明亮星光照耀寂静山谷中的河流')).toContain('15');
    expect(getPasswordValidationError('明亮星光照耀寂静山谷中的清澈河流Aa3!')).toBeNull();
  });
  it('rejects common whole passwords, repetition and null bytes', () => {
    expect(getPasswordValidationError('passwordpassword')).toBeTruthy();
    expect(getPasswordValidationError('a'.repeat(20))).toBeTruthy();
    expect(getPasswordValidationError('a long\0password here')).toBeTruthy();
  });
});

it('rejects predictable service names and common stems with cosmetic suffixes', () => {
  expect(getPasswordValidationError('Verdict.Games2026!')).toBeTruthy();
  expect(getPasswordValidationError('P@ssw0rd!1234567')).toBeTruthy();
  expect(getPasswordValidationError('Welcome to the glass lighthouse 5!')).toBeNull();
  expect(getPasswordValidationError('Drift9%maple!fern')).toBeNull();
});

it('gives consistent feedback for passphrases, emoji, common credentials and byte limits', () => {
  expect(passwordFeedback('🌙'.repeat(14))).toContain('1 more character.');
  expect(passwordFeedback('VerdictGames123!')).toContain('common');
  expect(passwordFeedback('🌙'.repeat(19))).toContain('72');
  expect(passwordFeedback('Pearl dust 99!lake')).toContain('Minimum met');
  expect(passwordFeedback('Pearl dust lakeside caribou 8$')).toContain('Long enough');
});

it('matches the provider character sets and never treats whitespace as a symbol', () => {
  for (const invalid of ['a123!abcdefghijk','A123!ABCDEFGHIJK','Mixed letters only!', 'Pine 23 green moss', 'Pine9!']) {
    expect(getPasswordValidationError(invalid)).toBeTruthy();
  }
  for (const symbol of '!?<>@#$%:') expect(getPasswordValidationError('Twilight frost4'+symbol)).toBeNull();
  expect(getPasswordValidationError('A4!'+ 'a'.repeat(69))).toBeNull();
});
