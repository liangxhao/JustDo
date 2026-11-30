const toRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;

const hasOutput = (value: unknown): boolean =>
  typeof value === 'string' && value.length > 0;

export const isValidModelConnectionTestResponse = (data: unknown, stream: boolean): boolean => {
  const response = toRecord(data);
  if (!response || response.error || !Array.isArray(response.choices)) {
    return false;
  }

  return response.choices.some(choice => {
    const result = toRecord(choice);
    if (!result) return false;

    const part = toRecord(stream ? result.delta : result.message);
    return (part !== undefined && result.finish_reason === 'length') ||
      hasOutput(result.text) ||
      hasOutput(part?.content) ||
      hasOutput(part?.reasoning_content) ||
      (Array.isArray(part?.tool_calls) && part.tool_calls.length > 0) ||
      Boolean(toRecord(part?.function_call));
  });
};
