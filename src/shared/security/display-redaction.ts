const sensitiveField = /password|passwd|passphrase|one[-_ ]?time|otp|verif(?:y|ication)[-_ ]?code|security[-_ ]?code|credential|authorization|(?:^|[^a-z])(?:pwd|pin|cvv|cvc|ssn|iban|cc[-_][a-z]+|token|secret|api[-_ ]?key|session[-_ ]?(?:id|key)|card[-_ ]?(?:number|holder|expiry))(?:$|[^a-z])|密码|口令|验证码|安全码|认证码|短信码|秘钥|密钥|令牌|银行卡|信用卡/i;
const credentialField = /^(?:setcookie|cookies?|auth|accesskey(?:id)?|privatekey|clientsecret|csrf(?:token)?|xsrf(?:token)?)$/i;
const recognizableSecrets = /\bBearer\s+[\w.~+/-]{6,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+\b|\b(?:sk-|ghp_|gho_|github_pat_)[\w-]{8,}|\b(?:\d[ -]?){13,19}\b/gi;
const secretAssignment = /\b(password|passwd|passphrase|pwd|otp|pin|token|secret|authorization|api[-_ ]?key|access[-_ ]?(?:token|key)|refresh[-_ ]?token|private[-_ ]?key|client[-_ ]?secret|session[-_ ]?id|card[-_ ]?number|cvc|cvv|set[-_ ]?cookie|cookie)(["']?)(\s*[:=]\s*)(?:"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|[^\s&#,;]+)/gi;

export function isSensitiveField(value: string): boolean {
  return sensitiveField.test(value.replace(/([a-z])([A-Z])/g, '$1 $2'));
}

export function isCredentialField(value: string): boolean {
  return isSensitiveField(value) || credentialField.test(value.replace(/[-_\s]/g, ''));
}

export function redactRecognizableSecrets(value: string): string {
  return value.replace(recognizableSecrets, '[redacted]');
}

export function redactCredentialText(value: string): string {
  return redactRecognizableSecrets(value)
    .replace(secretAssignment, (_, field: string, quote: string, separator: string) => quote
      ? `${field}${quote}${separator}${quote}[redacted]${quote}` : `${field}=[redacted]`);
}

function redactDisplayText(value: string, max: number): string {
  return redactCredentialText(value.slice(0, Math.max(max, 2048)).replace(/[\p{Cc}\p{Cf}]/gu, ' ')).slice(0, max);
}

type RedactText = (text: string, max: number) => string;

export function redactHttpAddress(value: string, sensitive: (key: string) => boolean, text: RedactText,
  queryText: RedactText | null = text): string {
  if (value.length > 8192) return '';
  const url = URL.parse(value);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return '';
  const rawPath = url.pathname.slice(0, 512);
  if (rawPath.length < url.pathname.length) return url.origin;
  let sensitiveSegment = false;
  const path = rawPath.split('/').map(segment => {
    let decoded: string;
    try { decoded = decodeURIComponent(segment); } catch { return '[redacted]'; }
    const filtered = sensitiveSegment ? '[redacted]' : text(decoded, 512);
    sensitiveSegment = sensitive(decoded);
    return filtered === decoded ? segment : encodeURIComponent(filtered);
  }).join('/');
  const address = url.origin + path;
  if (!queryText) return address;
  const query = new URLSearchParams();
  let count = 0;
  for (const [name, parameter] of url.searchParams) {
    if (count++ === 32) break;
    if (sensitive(name) || /^(?:code|state|signature|credential|key)$/i.test(name)) continue;
    query.append(text(name, 128), queryText(parameter, 160));
  }
  const search = query.toString();
  return address + (search && search.length <= 2048 ? '?' + search : '');
}

export function redactDisplayUrl(value: string): string {
  return redactHttpAddress(value, isCredentialField, redactDisplayText, (parameter, max) => {
    const sanitized = parameter.replace(/https?:\/\/[^\s<>"']+/gi, nested =>
      redactHttpAddress(nested, isCredentialField, redactDisplayText, null) || '[redacted]');
    return redactDisplayText(sanitized, max);
  });
}
