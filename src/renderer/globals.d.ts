type Snapshot = import('../protocol.js').SessionView & { productName: string };

interface Window {
  harness: {
    windowControls?: {
      state(): Promise<import('../protocol.js').MainWindowState>;
      act(action: import('../protocol.js').WindowAction): Promise<void>;
      watch(listener: (state: import('../protocol.js').MainWindowState) => void): () => void;
    };
    speech: import('../speech.js').SpeechBridge;
    mcpUi: import('../mcp-ui.js').McpUiBridge;
    application: import('../application-settings.js').ApplicationBridge;
    worktrees: import('../worktrees.js').WorktreeBridge;
    computer(change?: { enabled: boolean; share: boolean }): Promise<{ enabled: boolean; share: boolean }>;
    commandSandbox(request?: import('../command-sandbox.js').CommandMode | 'refresh'): Promise<import('../command-sandbox.js').CommandSandboxSettings>;
    runtimeSettings(input?: import('../runtime-settings.js').RuntimeSettings): Promise<import('../runtime-settings.js').RuntimeSettings>;
    preferences(patch?: Partial<import('../preferences.js').Preferences>): Promise<import('../preferences.js').PreferenceState>;
    proxy(scope?: import('../proxy.js').ProxyScope, config?: import('../proxy.js').ProxyConfig): Promise<import('../proxy.js').ProxySettings>;
    outboundHeaders(update?: import('../outbound-headers.js').OutboundHeaderUpdate): Promise<import('../outbound-headers.js').OutboundHeaderSettings>;
    outboundHeaderPolicy(): Promise<import('../outbound-headers.js').OutboundHeaderPolicyView>;
    autoLaunch(enabled: boolean): Promise<import('../preferences.js').PreferenceState>;
    modelProbe(input: import('../model-probe.js').ProbeInput): Promise<import('../model-probe.js').ProbeResult>;
    watchPermission(listener: (action: import('../protocol.js').AppPermission | null) => void): () => void;
    decideApp(id: string, allow: boolean): Promise<void>;
    browser: import('../browser.js').BrowserBridge;
    files: import('../files.js').FilesBridge;
    terminal: import('../terminal.js').TerminalBridge;
    side(id: string, action: 'open' | 'close' | 'send' | 'stop', value?: string): Promise<boolean>;
    watchSide(listener: (id: string, state: Snapshot) => void): () => void;
    groups(sessionId: string, groups?: import('../protocol.js').ChatGroup[]): Promise<import('../protocol.js').ChatGroup[]>;
    extensions(): Promise<import('../protocol.js').ExtensionInfo[]>;
    openExtensionFolder(id: string): Promise<boolean>;
    probeMcp(id: string): Promise<import('../protocol.js').McpProbe>;
    install(change: import('../protocol.js').ExtensionChange): Promise<import('../protocol.js').ExtensionInfo[]>;
    manage(sessionId: string, targetId: string, action: import('../protocol.js').MessageHistoryAction): Promise<string>;
    manage(sessionId: string, targetId: string, action: import('../protocol.js').SessionAction): Promise<void>;
    search(sessionId: string, query: string): Promise<import('../protocol.js').SessionMatch[]>;
    sessionDiagnostics(sessionId: string, targetId: string): Promise<import('../protocol.js').SessionDiagnostics>;
    exportSession(sessionId: string, targetId: string, format?: import('../session-export.js').SessionExportFormat): Promise<boolean>;
    modelInfo(): Promise<import('../protocol.js').ModelInfo>;
    workspace(selection: import('../protocol.js').WorkspaceSelection): Promise<import('../protocol.js').ModelInfo>;
    permissionMode(sessionId: string, mode: import('../protocol.js').PermissionMode): Promise<void>;
    approve(runId: string, id: string, allow: boolean): Promise<void>;
    configure(input: import('../protocol.js').ModelChange): Promise<import('../protocol.js').ModelInfo>;
    select(sessionId: string, targetId: string): Promise<void>;
    answer(runId: string, questionId: string, answers: import('../protocol.js').AnswerItem[] | null): Promise<void>;
    drawio: import('../drawio/contracts.js').DrawioBridge;
    state(): Promise<Snapshot>;
    subscribe(listener: (snapshot: Snapshot) => void): () => void;
    attach(sessionId: string): Promise<import('../protocol.js').SelectedAttachment[]>;
    importAttachments(sessionId: string, files: import('../protocol.js').AttachmentInput[]): Promise<import('../protocol.js').SelectedAttachment[]>;
    detach(token: string): Promise<void>;
    preview(sessionId: string, messageId: string, index: number): Promise<import('../protocol.js').Upload>;
    send(text: string, sessionId: string, tokens?: string[], afterRunId?: string): Promise<import('../protocol.js').SendReceipt>;
    steer(text: string, sessionId: string, runId: string, tokens?: string[]): Promise<import('../protocol.js').SteerReceipt>;
    stop(runId: string): Promise<void>;
    newSession(sessionId: string): Promise<void>;
  };
}
