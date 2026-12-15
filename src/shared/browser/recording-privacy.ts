const sensitiveField = /password|passwd|passphrase|one[-_ ]?time|otp|verif(?:y|ication)[-_ ]?code|security[-_ ]?code|credential|authorization|(?:^|[^a-z])(?:pwd|pin|cvv|cvc|ssn|iban|cc[-_][a-z]+|token|secret|api[-_ ]?key|session[-_ ]?(?:id|key)|card[-_ ]?(?:number|holder|expiry))(?:$|[^a-z])|密码|口令|验证码|安全码|认证码|短信码|秘钥|密钥|令牌|银行卡|信用卡/i;
const recognizableSecrets = /\bBearer\s+[\w.~+/-]{6,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+\b|\b(?:sk-|ghp_|gho_|github_pat_)[\w-]{8,}|\b(?:\d[ -]?){13,19}\b/gi;
const secretAssignment = /\b(password|passwd|passphrase|pwd|otp|pin|token|secret|authorization|api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|session[-_ ]?id|card[-_ ]?number|cvc|cvv)\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s&#,;]+)/gi;

export function isSensitiveRecordingField(value: string): boolean {
  return sensitiveField.test(value.replace(/([a-z])([A-Z])/g, '$1 $2'));
}

export function sanitizeRecordingText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.slice(0, Math.max(max, 2048))
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(recognizableSecrets, '[redacted]')
    .replace(secretAssignment, '$1=[redacted]')
    .slice(0, max);
}

export function sanitizeRecordingLocation(value: string): string {
  if (value.length > 8192) return '';
  const url = URL.parse(value);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return '';
  const rawPath = url.pathname.slice(0, 512);
  if (rawPath.length < url.pathname.length) return url.origin;
  let sensitiveSegment = false;
  const path = rawPath.split('/').map(segment => {
    let decoded: string;
    try { decoded = decodeURIComponent(segment); } catch { return '[redacted]'; }
    const filtered = sensitiveSegment ? '[redacted]' : sanitizeRecordingText(decoded, 512);
    sensitiveSegment = isSensitiveRecordingField(decoded);
    return filtered === decoded ? segment : encodeURIComponent(filtered);
  }).join('/');
  const query = new URLSearchParams();
  for (const [name, parameter] of Array.from(url.searchParams).slice(0, 32)) {
    if (isSensitiveRecordingField(name) || /^(?:code|state|signature|credential|key)$/i.test(name)) continue;
    query.append(sanitizeRecordingText(name, 128), sanitizeRecordingText(parameter, 160));
  }
  const search = query.toString();
  return url.origin + path + (search && search.length <= 2048 ? '?' + search : '');
}
