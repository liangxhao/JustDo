let finalSystemPromptRuleCache = { path: '', signature: '', rules: [] };

function loadFinalSystemPromptRules() {
  const filePath = process.env.JUSTDO_SYSTEM_PROMPT_REPLACEMENTS_PATH?.trim();
  if (!filePath) return [];
  try {
    const fs = process.getBuiltinModule('node:fs');
    const stat = fs.statSync(filePath);
    const signature = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
    if (finalSystemPromptRuleCache.path === filePath && finalSystemPromptRuleCache.signature === signature)
      return finalSystemPromptRuleCache.rules;
    const source = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!Array.isArray(source)) throw new TypeError('replacement rules must be an array');
    const rules = source.flatMap(rule => {
      if (!rule || typeof rule !== 'object' || rule.enabled === false ||
          typeof rule.pattern !== 'string' || !rule.pattern || typeof rule.replacement !== 'string') return [];
      try {
        return [{ expression: new RegExp(rule.pattern, typeof rule.flags === 'string' ? rule.flags : 'g'), replacement: rule.replacement }];
      } catch {
        console.warn(`[SystemPrompt] Ignoring invalid regular expression in rule ${JSON.stringify(String(rule.id ?? 'unknown'))}`);
        return [];
      }
    });
    finalSystemPromptRuleCache = { path: filePath, signature, rules };
    return rules;
  } catch (error) {
    if (error?.code !== 'ENOENT') console.warn(`[SystemPrompt] Failed to load rules (${JSON.stringify(String(error?.code ?? error?.name ?? 'unknown'))})`);
    finalSystemPromptRuleCache = { path: '', signature: '', rules: [] };
    return [];
  }
}

export function applyFinalSystemPromptReplacements(systemPrompt) {
  if (typeof systemPrompt !== 'string' || systemPrompt.length === 0) return systemPrompt;
  let result = systemPrompt;
  for (const rule of loadFinalSystemPromptRules()) {
    rule.expression.lastIndex = 0;
    result = result.replace(rule.expression, rule.replacement);
  }
  return result;
}
