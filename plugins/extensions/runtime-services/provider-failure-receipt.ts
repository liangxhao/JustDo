type ProviderFailureReceiptDetail = {
  runId: string;
  httpStatus: number;
  providerMessage: string;
};

const MAX_PROVIDER_ERROR_BODY_CHARS = 4096;
const MAX_PROVIDER_MESSAGE_CHARS = 500;
const HTTP_FAILURE_STATUS = /^(?:HTTP )?([45]\d{2})(?=$|[:\s])/u;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function readStructuredProviderMessage(body: unknown): string | undefined {
  if (typeof body !== 'string' || body.length > MAX_PROVIDER_ERROR_BODY_CHARS) return;
  try {
    const payload = asRecord(JSON.parse(body));
    const text = asRecord(payload?.error)?.message ?? payload?.message;
    if (typeof text === 'string' && text.trim()) return text;
  } catch {
    // Native redaction or truncation can make the diagnostic JSON unavailable.
  }
}

function readProviderMessage(body: unknown, errorText: string, redact: (text: string) => string): string | undefined {
  const structured = readStructuredProviderMessage(body);
  const text = structured ?? errorText.split(/[\r\n\u0085\u2028\u2029]/u, 1)[0].replace(/^:\s*/u, '').trim();
  if (!text || text.length > MAX_PROVIDER_ERROR_BODY_CHARS) return;
  // Credentials can be visible to the redactor before or after display normalization.
  const plain = redact(text)
    .replace(/[\t\r\n]/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (/^(?:\{|\[)/u.test(plain)) return;
  // The first-line fallback is for plain descriptions, not JSON or HTML bodies.
  if (!structured && /[\[{]|<(?!redacted>)/iu.test(plain)) return;
  return redact(plain)
    .slice(0, MAX_PROVIDER_MESSAGE_CHARS)
    .replace(/[\uD800-\uDBFF]$/u, '')
    .trimEnd() || undefined;
}

export function collectProviderFailureReceiptDetails(
  events: readonly unknown[],
  visibleMessages: readonly { entryId: string; message: unknown }[],
  receiptIds: ReadonlySet<string>,
  redact: (text: string) => string,
): Record<string, ProviderFailureReceiptDetail> {
  const details: Record<string, ProviderFailureReceiptDetail> = Object.create(null);
  const messages = new Map(visibleMessages.map(item => [item.entryId, item.message]));
  for (const value of events) {
    const receipt = asRecord(value);
    if (
      receipt?.type !== 'custom_message' || receipt.customType !== 'run-failed-before-reply' ||
      receipt.display !== true || typeof receipt.id !== 'string' || !receiptIds.has(receipt.id) ||
      typeof receipt.parentId !== 'string'
    ) continue;

    const report = asRecord(receipt.details);
    const cause = asRecord(report?.cause);
    const runId = report?.runId;
    const message = asRecord(messages.get(receipt.parentId));
    if (
      report?.errorKind !== undefined || cause?.code !== undefined ||
      typeof cause?.provider !== 'string' || !cause.provider.trim() ||
      typeof runId !== 'string' || !runId.trim() ||
      message?.role !== 'assistant' || message.stopReason !== 'error' || message.display === false ||
      asRecord(message.__openclaw)?.runId !== runId || message.provider !== cause.provider ||
      typeof message.errorMessage !== 'string'
    ) continue;

    // The native parent identifies the attempt that owns this receipt, even when
    // earlier retries of the same run also left failed assistant messages.
    const error = message.errorMessage.trimStart();
    const status = HTTP_FAILURE_STATUS.exec(error);
    if (!status) continue;
    const providerMessage = readProviderMessage(message.errorBody, error.slice(status[0].length), redact);
    if (providerMessage) details[receipt.id] = { runId, httpStatus: Number(status[1]), providerMessage };
  }
  return details;
}
