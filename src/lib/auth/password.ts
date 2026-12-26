// New credentials only: never apply a new policy to existing-password login.
export const PASSWORD_MIN_LENGTH = 15;
const symbols = "!@#$%^&*()_+-=[]{};':\\\"|<>?,./`~";
export function passwordChecks(password: string) {
  const min = PASSWORD_MIN_LENGTH;
  return [
    { label: `${min} characters or more`, met: [...password].length >= min },
    { label: 'Uppercase letter', met: /[A-Z]/.test(password) },
    { label: 'Lowercase letter', met: /[a-z]/.test(password) },
    { label: 'Number', met: /[0-9]/.test(password) },
    { label: 'Symbol (! ? @ # $ %)', met: [...password].some(char => symbols.includes(char)) },
  ];
}
// Supabase Auth uses bcrypt. Reject oversized UTF-8 input rather than truncate.
export const PASSWORD_MAX_BYTES = 72;
const COMMON_PASSWORDS = new Set([
  'passwordpassword', 'password123456789', '123456789012345',
  'qwertyuiopasdfgh', 'letmeinletmeinletmein', 'verdictgames123',
]);

export function getPasswordValidationError(password: string): string | null {
  const checks = passwordChecks(password);
  if (!checks[0].met) return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) return 'Use at most 72 UTF-8 bytes (72 plain English characters; fewer for emoji and some languages).';
  if (password.includes('\0')) return 'Passwords cannot contain a null character.';
  // Compare only the whole candidate. Never change the credential submitted
  // to Auth, and never send a password or its hash to a third party.
  const comparison = password.normalize('NFKC').toLowerCase().trim();
  const predictable = /^(?:p[a@]ssw[o0]rd|letmein|qwerty(?:uiop)?|verdict[ ._-]?games|welcome|iloveyou|admin|1234567890)[\d\p{P}\p{S}\s]*$/u;
  if (predictable.test(comparison) || COMMON_PASSWORDS.has(comparison) || /^(.)\1+$/u.test(password)) return 'This password is too common. Choose a unique password or passphrase.';
  if (checks.some(rule => !rule.met))
    return 'Include an uppercase letter, a lowercase letter, a number and a symbol.';
  return null;
}

// Specific guidance, without estimating entropy or scoring character classes.
export function passwordFeedback(password: string): string {
  if (!password) return 'Use a password manager or several unrelated words.';
  const length = [...password].length;
  if (length < PASSWORD_MIN_LENGTH) {
    const left = PASSWORD_MIN_LENGTH - length;
    return `Add ${left} more character${left === 1 ? '' : 's'}.`;
  }
  const issue = getPasswordValidationError(password);
  if (issue) return issue;
  return length < 20
    ? 'Minimum met. Another unrelated word can make your password harder to guess.'
    : 'Long enough. Use a unique password you don’t use anywhere else.';
}
