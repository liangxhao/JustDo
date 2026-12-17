import { isSensitiveField, redactHttpAddress, redactRecognizableSecrets } from '../security/display-redaction.js';

export { isSensitiveField as isSensitiveRecordingField };

const secretAssignment = /\b(password|passwd|passphrase|pwd|otp|pin|token|secret|authorization|api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|session[-_ ]?id|card[-_ ]?number|cvc|cvv)\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s&#,;]+)/gi;

export function sanitizeRecordingText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return redactRecognizableSecrets(value.slice(0, Math.max(max, 2048)).replace(/[\p{Cc}\p{Cf}]/gu, ' '))
    .replace(secretAssignment, '$1=[redacted]').slice(0, max);
}

export function sanitizeRecordingLocation(value: string): string {
  return redactHttpAddress(value, isSensitiveField, sanitizeRecordingText);
}
