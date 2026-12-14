type Snapshot = import('../protocol.js').SessionView & { productName: string };

interface Window {
  harness: {
    speech: import('../speech.js').SpeechBridge;
    mcpUi: import('../mcp-ui.js').McpUiBridge;
    application: import('../application-settings.js').ApplicationBridge;
    worktrees: import('../worktrees.js').WorktreeBridge;
    computer(change?: { enabled: boolean; share: boolean }): Promise<{ enabled: boolean; share: boolean }>;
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
    probeMcp(id: string): Promise<import('../protocol.js').McpProbe>;
    install(change: import('../protocol.js').ExtensionChange): Promise<import('../protocol.js').ExtensionInfo[]>;
    manage(sessionId: string, targetId: string, action: import('../protocol.js').MessageHistoryAction): Promise<string>;
    manage(sessionId: string, targetId: string, action: import('../protocol.js').SessionAction): Promise<void>;
    search(sessionId: string, query: string): Promise<import('../protocol.js').SessionMatch[]>;
    exportSession(sessionId: string, targetId: string): Promise<boolean>;
    modelInfo(): Promise<import('../protocol.js').ModelInfo>;
    workspace(enabled: boolean): Promise<import('../protocol.js').ModelInfo>;
    approve(runId: string, id: string, allow: boolean): Promise<void>;
    configure(input: import('../protocol.js').ModelChange): Promise<import('../protocol.js').ModelInfo>;
    select(sessionId: string, targetId: string): Promise<void>;
    answer(runId: string, questionId: string, answers: import('../protocol.js').AnswerItem[]): Promise<void>;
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
