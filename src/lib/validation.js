import { say } from './say.js';

/**
 * Password rules — single source of truth. Mirrors the server's validator
 * in server/routes/auth.js. Any change here should be reflected there too.
 *
 * Required:
 *   - 8+ characters
 *   - at least one lowercase
 *   - at least one uppercase
 *   - at least one digit
 *   - at least one special character
 */
export function validatePassword(pw) {
  if (!pw || pw.length < 8) return say('password_rules.length', 'Password must be at least 8 characters');
  if (!/[a-z]/.test(pw)) return say('password_rules.lowercase', 'Password must include a lowercase letter');
  if (!/[A-Z]/.test(pw)) return say('password_rules.uppercase', 'Password must include an uppercase letter');
  if (!/[0-9]/.test(pw)) return say('password_rules.number', 'Password must include a number');
  if (!/[^a-zA-Z0-9]/.test(pw)) return say('password_rules.special', 'Password must include a special character');
  return null;
}

/** Return a 0–4 strength score + label for UI indicators. */
export function passwordStrength(pw) {
  if (!pw) return { score: 0, label: '' };
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/[0-9]/.test(pw)) score++;
  if (/[^a-zA-Z0-9]/.test(pw)) score++;
  score = Math.min(4, score);
  const label = [
    () => say('password_strength.too_weak', 'Too weak'),
    () => say('password_strength.weak', 'Weak'),
    () => say('password_strength.fair', 'Fair'),
    () => say('password_strength.strong', 'Strong'),
    () => say('password_strength.very_strong', 'Very strong'),
  ][score]();
  return { score, label };
}
