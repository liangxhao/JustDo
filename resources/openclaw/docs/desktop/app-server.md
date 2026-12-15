# Product app-server

{{productName}} implements a supported subset of the Codex app-server protocol over CLI stdio and authenticated loopback WebSocket. Use **Settings → External Connections → App Access** (设置 → 外部连接 → 应用接入) and keep the desktop app running or in the tray.

- For stdio, copy the product CLI path and pass `app-server --listen stdio://`. Send one UTF-8 JSON object per line. Read responses and notifications from stdout and diagnostics from stderr.
- For WebSocket, copy the active URL and bearer configuration. Use a local client that can send the `Authorization` header without an `Origin` header. Use the current address from Settings, and keep the token out of prompts, logs, and output. Changes to port or token take effect on the next app launch; copy the active configuration again afterward.

## Start, resume, and verify

1. Request `initialize`, wait for the response, then send `initialized`. Call `model/list` to select from configured models if needed.
2. Call `thread/start` with the intended working directory or `thread/resume` with an external `threadId` returned by this app. Use a real project path and retain the returned ID. `thread/read` reads without subscribing. Use `thread/resume` with `excludeTurns: true` to attach without replay, and paginate with `thread/turns/list` and `thread/items/list` when needed.
3. Send `turn/start` and observe the standard turn and item notifications. The start response confirms local acceptance. Native execution can still be rejected, so wait for the terminal outcome before claiming success. To interrupt, use the sending connection and pass the exact `threadId` and `turnId` to `turn/interrupt`. Its acknowledgment is separate from settlement.
4. Answer approval requests only after the user decides and only on the peer that owns the turn. If a send or disconnect leaves the result unknown, correlate the thread and turn and inspect state before any replay.

Send each message separately. Wait for each request's response and substitute the `thread.id` returned by `thread/start`.

```jsonl
{"id":1,"method":"initialize","params":{"clientInfo":{"name":"example-client","version":"1.0.0"}}}
{"method":"initialized","params":{}}
{"id":2,"method":"model/list","params":{}}
{"id":3,"method":"thread/start","params":{"cwd":"<absolute project path>"}}
{"id":4,"method":"turn/start","params":{"threadId":"<thread.id>","input":[{"type":"text","text":"Summarize this project"}]}}
```

On transport close, the app requests cancellation of active or unknown runs owned by that connection. `EXECUTION_UNKNOWN` can appear in a failed `turn/completed` notification. Confirm the actual outcome before claiming the work stopped or succeeded.

External threads appear in **External**. Input supports text and approved image forms when the selected model has vision. Use the implemented methods and negotiated capabilities. Record explicit method or input errors; do not infer that Codex features such as client-defined MCP configuration, audio, or execution overrides are available here. The [Chrome extension](chrome-extension.md) has its own connection and browser-specific scope.
