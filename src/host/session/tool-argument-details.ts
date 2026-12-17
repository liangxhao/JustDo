import { isCredentialField, redactCredentialText, redactDisplayUrl } from '../../shared/security/display-redaction.js';

const omitted = '…';
const redacted = '[redacted]';
const payloadFields = /^(?:headers?|env|environment|promptText|fn|script|code|sourceCode|command|xml)$/i;
const inputFields = /^(?:text|value|input|content)$/i;
const inputOperation = /^(?:type|typeText|enterText|insertText|fill|frameFill|setValue|paste)$/i;

function redactToolText(value: string) {
  return redactCredentialText(value.slice(0, 2048))
    .replace(/https?:\/\/[^\s<>"']+/gi, url => redactDisplayUrl(url) || redacted);
}

export function toolArgumentDetails(input: Record<string, unknown>) {
  // Count both the displayed data and its structural overhead across the whole call.
  let budget = 8192;
  function visit(value: unknown, depth: number, concealInput = false): unknown {
    budget -= 16;
    if (typeof value === 'string') {
      const text = redactToolText(value);
      const display = value.length > 2048 || text.length > 1024 ? text.slice(0, 1024) + omitted : text;
      const length = JSON.stringify(display).length;
      if (length > budget) {
        // A UTF-16 code unit can occupy up to six characters after JSON escaping.
        const prefix = display.slice(0, Math.max(0, Math.floor((budget - 3) / 6)));
        budget = 0;
        return prefix + omitted;
      }
      budget -= length;
      return display;
    }
    if (typeof value === 'number') budget -= String(value).length;
    if (!value || typeof value !== 'object') return value;
    if (depth === 5) return omitted;
    if (Array.isArray(value)) {
      const result = [];
      for (const entry of value.slice(0, 24)) {
        if (budget <= 32) break;
        result.push(visit(entry, depth + 1, concealInput));
      }
      if (result.length < value.length) result.push(omitted);
      return result;
    }
    const record = value as Record<string, unknown>;
    const privateInput = concealInput || [record.action, record.kind, record.method]
      .some(operation => typeof operation === 'string' && inputOperation.test(operation));
    const result: Record<string, unknown> = Object.create(null);
    let entries = 0;
    for (const key in record) {
      if (budget <= 32 || entries === 24) {
        result[omitted] = omitted;
        break;
      }
      const label = redactToolText(key).slice(0, 160);
      const cost = JSON.stringify(label).length;
      if (cost + 16 >= budget) {
        result[omitted] = omitted;
        break;
      }
      budget -= cost;
      entries++;
      if (payloadFields.test(key) || isCredentialField(key) || (privateInput && inputFields.test(key))) {
        budget -= 16;
        result[label] = redacted;
      } else {
        result[label] = visit(record[key], depth + 1, privateInput);
      }
    }
    return result;
  }
  return JSON.stringify(visit(input, 0));
}
