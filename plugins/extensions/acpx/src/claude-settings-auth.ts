/** Embedded in the bundled Claude launcher, never in the Gateway process. */
export const claudeSettingsAuthWrapper = String.raw`
async function readClaudeCliVersion() {
  const executable = env.CLAUDE_CODE_EXECUTABLE;
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const scriptExecutable = /\.[cm]?js$/i.test(executable);
  const version = await promisify(execFile)(
    scriptExecutable ? process.execPath : executable,
    [...(scriptExecutable ? [executable] : []), "--version"],
    { env, windowsHide: true, timeout: 10000, maxBuffer: 4096 },
  );
  return version.stdout.trim();
}

async function readClaudeSettingsAuth() {
  if (configuredArgs[0] === "--openclaw-run-configured" || !bundledAdapterAvailable) return;
  const credentials = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];
  const alternativeRoutes = [
    "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
  ];
  const deploymentSettings = ["ANTHROPIC_BASE_URL", ...credentials, ...alternativeRoutes];
  if (deploymentSettings.some(name => env[name]?.trim())) return;
  try {
    const manifest = JSON.parse(readFileSync(path.join(path.dirname(installedBinPath), "../package.json"), "utf8"));
    if (manifest.name !== "@agentclientprotocol/claude-agent-acp" ||
        manifest.version !== "0.85.1" ||
        manifest.bin?.["claude-agent-acp"] !== "dist/index.js" ||
        path.basename(installedBinPath) !== "index.js" ||
        path.basename(path.dirname(installedBinPath)) !== "dist") return;
    const configDir = env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), ".claude");
    if (!path.isAbsolute(configDir)) return;
    const file = path.join(configDir, "settings.json");
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) return;
    const userSettings = JSON.parse(readFileSync(file, "utf8"));
    const settings = userSettings?.env;
    if (userSettings?.apiKeyHelper || typeof settings?.ANTHROPIC_BASE_URL !== "string" ||
        settings.ANTHROPIC_BASE_URL.trim() !== settings.ANTHROPIC_BASE_URL ||
        /[\x00-\x20\x7f]/u.test(settings.ANTHROPIC_BASE_URL)) return;
    const endpoint = new URL(settings.ANTHROPIC_BASE_URL);
    if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username ||
        endpoint.password || endpoint.search || endpoint.hash ||
        alternativeRoutes.some(name => settings[name])) return;
    const entries = credentials
      .filter(name => settings[name] !== undefined && settings[name] !== "");
    if (entries.length !== 1) return;
    const name = entries[0];
    const credential = settings[name];
    if (typeof credential !== "string" || !/^[\x21-\x7e]{1,8192}$/u.test(credential)) return;
    // Only the CLI tested against this SDK's settings and MCP isolation flags
    // may receive a credential loaded from the user settings file.
    if (await readClaudeCliVersion() !== "2.1.259 (Claude Code)") return;
    const modelVariables = [
      "ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL",
      "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_FABLE_MODEL",
    ];
    const route = { ANTHROPIC_BASE_URL: settings.ANTHROPIC_BASE_URL, [name]: credential };
    for (const modelVariable of modelVariables) {
      const model = settings[modelVariable];
      if (!env[modelVariable]?.trim() && typeof model === "string" &&
          /^[\x21-\x7e]{1,256}$/u.test(model)) route[modelVariable] = model;
    }
    return route;
  } catch {
    // Native login or deployment environment remains the normal fallback.
    return;
  }
}

function isolateClaudeSettingsSession(line) {
  if (!line.trim()) return line;
  const request = JSON.parse(line);
  if (["session/new", "session/load", "session/resume", "session/fork"].includes(request.method)) {
    const params = request.params;
    if (!params || typeof params !== "object" || Array.isArray(params))
      throw new Error("Invalid Claude session request.");
    const meta = params._meta ?? {};
    const claudeCode = meta.claudeCode ?? {};
    const options = claudeCode.options ?? {};
    if (env.AGENT_RUNTIME_CLAUDE_POLICY_VERSION === "1") {
      // The managed shim supplies the exact tool policy. Validate its settings
      // isolation at the process that receives the imported credential as well.
      if (JSON.stringify(options.settingSources) !== "[]" || options.strictMcpConfig !== true ||
          Object.hasOwn(options, "env") || options.settings?.disableAllHooks !== true ||
          Object.hasOwn(options.settings, "env"))
        throw new Error("The managed Claude session must isolate its settings.");
      return line;
    }
    const allowedOptions = ["model", "allowedTools", "maxTurns", "settingSources"];
    if ([meta, claudeCode, options].some(value => typeof value !== "object" || Array.isArray(value)) ||
        Object.keys(options).some(key => !allowedOptions.includes(key)))
      throw new Error("Unsupported Claude session options.");
    // Never combine the user credential with settings or server commands
    // loaded implicitly from a workspace. Preserve ACPX's explicit tool servers.
    params._meta = {
      ...meta,
      claudeCode: { ...claudeCode, options: { ...options, settingSources: [], strictMcpConfig: true } },
    };
    return JSON.stringify(request);
  }
  return line;
}

function pipeClaudeSettingsInput(stream, onFailure) {
  const decoder = new StringDecoder("utf8");
  let remaining = "";
  function forward(chunk, flush) {
    remaining += chunk;
    const lines = remaining.split("\n");
    remaining = lines.pop();
    let result = lines.map(isolateClaudeSettingsSession).join("\n");
    if (lines.length) result += "\n";
    if (flush && remaining) result += isolateClaudeSettingsSession(remaining) + "\n";
    return result;
  }
  const input = new Transform({
    transform(chunk, _encoding, callback) {
      try { callback(null, forward(decoder.write(chunk), false)); }
      catch { callback(new Error("Invalid Claude session request.")); }
    },
    flush(callback) {
      try { callback(null, forward(decoder.end(), true)); }
      catch { callback(new Error("Invalid Claude session request.")); }
    },
  });
  pipeline(process.stdin, input, stream, error => {
    if (error) onFailure();
  });
}

const claudeSettingsAuth = await readClaudeSettingsAuth();
if (claudeSettingsAuth) {
  Object.assign(env, claudeSettingsAuth);
  // Prevent adapter debug files and nonessential networking from receiving
  // this launch's imported configuration.
  delete env.CLAUDE_AGENT_LOGS;
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
}
`;
