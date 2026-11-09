# App Plugin SDK

`@app-plugin/sdk` defines public Native, Main, Browser and presentation contracts for trusted app companions.

Use Node 24 and install a compatible SDK, `@app-plugin/build` and the plugin's declared dependencies. Browser artifacts share the host's React/ReactDOM instance and must satisfy this package's peer dependencies.

Import public npm exports such as `@app-plugin/sdk/main`, `@app-plugin/sdk/browser` and `@app-plugin/sdk/contracts`. The export map and dependency ranges are declared in [package.json](package.json).

Native, Main and Browser entries are separate artifacts. A companion declares its capabilities, commands and slots in its manifest; the host validates them and withdraws stale callbacks when its lifetime ends. Do not import application source or create a transcript cache.

SDK 1.5 adds optional `displayText(source, context)` to message and pure history
presentation contracts. It formats visible user text after transport decoding;
`context.language` is the current host language (`zh` or `en`). Keep `text(source)`
for pre-normalization transport cleanup: it also participates in draft restoration,
so it must preserve length-delimited payloads and editable reference identities.
Display projections receive no application ports and never change send text or
native history. An installed, approved pure presentation remains available while
business features are disabled; uninstalling or replacing it restores raw text.

Main `onEnable(resources)` and Browser `host.resources` provide local resource scopes for listeners, timers and cooperative tasks. Dispose component child scopes during effect cleanup. These helpers manage local lifetimes; they do not grant native execution authority or prove task completion.

Installing the SDK does not install a plugin or provide Runtime Services. Managed execution requires a compatible, explicitly admitted runtime. Main and Browser modules run trusted code; the SDK is not a hostile-code sandbox.

## Fixed execution and bounded requests

SDK 1.5 adds bounded transport waits to Main `requestGateway` and
`requestConnectedGateway`: pass `{ timeoutMs }` as the third argument. Check the
optional `gatewayRequestTimeoutMaxMs` host capability before relying on this
argument; older hosts must fail closed rather than silently use their default
wait. The host accepts one integer from 1 through 300,000 milliseconds, clones
the option and rejects additional transport controls. Omitting it preserves the
ordinary request timeout. A longer wait does not extend a native owner lease,
execution permission or source admission, and an unknown timeout never permits
replay. Keep reads and cancellation on their normal short path.

`@app-plugin/sdk/agent-execution` defines pure runtime/model selections and fixed
session preparation metadata. Shape parsing does not grant runtime or tool
authority. Hosts may expose `AppSessionStore.createSessionWithExecution` to atomically
create a new product subject from a fixed intent, and `getSessionExecutionBinding`
for read-only metadata inspection. Plugins must feature-detect these optional
ports. `prepareSession` accepts a required use case; execution still requires native
runtime qualification. Its optional `modelRef` pins the caller's frozen initial
model through native preparation; it must not be used to reinterpret an existing
member from a newer profile default. Execution also requires
exact session identity and current-run authorization. An
unknown preparation cannot authorize replay, and native-only discussion sessions
must stay in their owning plugin rather than creating product placeholder sessions.

Hosts may expose the optional, read-only `AppSessionStore.listRuntimeAgents()`
port for enabled managed runtime candidates. `AppRuntimeAgent.runtimeTargetId`
identifies the external target separately from its protected product execution
identity. These are not editable assistant profiles, and `listAgents()` keeps
its existing profile-only meaning. Feature-detect this port; an older host has
no automatic runtime candidates. Each candidate starts with its runtime default,
which must resolve to an exact native model before native session creation or execution. The
candidate list is not a qualification receipt: the owning native runtime must
still verify the requested use case, permissions and current native identity.

For an owned external session that requires a native policy, set
`requirePolicyOwner: true` during atomic creation. The scoped host records the
actual plugin ID in immutable `requiredPolicyOwnerId` metadata; the caller cannot
select another owner. Before every product send the host requires an active
Runtime Services session-policy-owner receipt for that exact native key, SID and
revision. A bounded, read-only readiness barrier may await actual enrollment
after Gateway publication; it does not infer readiness from HELLO or retry input.
Missing, retired or mismatched ownership rejects the input without replaying it.
Preparing a native session is still allowed before enrollment;
the plugin must enroll its policy before exposing a ready member or sending any
native input. The receipt is a negative dispatch fence, not tool authorization.
