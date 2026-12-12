# Runtime Services SDK

Versioned library contracts for optional native plugins. Install the compiled npm
package; importing this library does not install, start or authorize Runtime Services.

Pure entry points (`app-input`, `admission`, `custody`, `filesystem-contract`,
`permissions`, `session-key`) contain generic contracts and
parsers. They are safe for Browser and presentation graphs. Input markers and
decoded identities never authorize execution. Business modes, discussion schemas,
and workflow rules belong to their consumers.

`filesystem`, native clients and owner proof helpers are Node-only. Filesystem
admission must originate from the real native tool context and be revalidated
before effects. Generic custody stores opaque input only in hidden, non-executable
native sessions; its own ledger contains identities, hashes and lifecycle metadata.
Await `custody-client.writeExecutionReceipt(...)` before issuing any effect that
depends on the receipt. Runtime Services verifies the exact native subject
incarnations before persisting the update under the same live writer lease.
Metadata writers and the Runtime Services provider must use the same custody
bridge version. Version 2 requires an awaited write and rejects version 1 clients
before they can write. The provider serializes writes for one execution receipt
and tracks exact announced runs during native validation. An in-flight terminal
can settle that run only after its receipt is stored and the native incarnation
is verified again. Existing ledger files remain readable.
Business receipt stores are not part of this SDK.

The native capability client binds to an authenticated Runtime Services instance.
The capability protocol is version 2 and exposes only generic execution-lane
occupancy. The synchronous tool-factory projection reports clear only for an
empty or released lane. A lane with an unreleased receipt remains occupied;
the authenticated owner inspection awaits the native identity check before
reporting an exact held receipt. Missing or retired capabilities fail closed.
Read tokens do not grant
write access. Writers separately prove their actual native registration through a
single-use challenge on the original Gateway; leases retire with that registration
and cannot cross provider scopes. Managed operations retain the original calling
plugin's native executor.

Create native clients and providers during registration. They capture an ordinary
registration context before probing the original public background runner. A later
admitted cleanup callback cannot keep a quiescing registration's business handles
alive. Once retired, those handles and write leases remain invalid; recovery needs
a fresh native registration.
Unknown sends are never retried automatically. A supported runtime must supply exact
whole-run settlement and owned tool cleanup; pristine runtimes without that protocol
are unsupported for managed execution.

Authenticated backend maintenance can inspect, cancel, close or reconcile existing
exact resources after a writer retires. It cannot create resources, append input or
start execution. Cancellation, owner retirement, native whole-run settlement and
owned cleanup remain distinct facts. A retired run's fence does not become a tool
restriction on later ordinary chat turns. No legacy protocol or data migration
fallback is provided; existing data files are left in place without replay.

## Session policy ownership

`session-policy-owner-client` enrolls an existing exact native session key, SID and
lifecycle revision under the caller's proven native registration. The Required
service persists only identity, owner and a CAS generation. This is an additional
negative input and tool fence: an active owner does not authorize a tool, and the consumer
still owns every source restriction. Owner retirement, disable, provider restart,
unreadable metadata or a replaced native identity deny enrolled subjects, including
new ordinary turns, until the same plugin proves a fresh registration and rebinds
the original subject with the inspected generation. There is no unguarded-release
or replacement-SID adoption operation. Cancellation, history, receipts and native
deletion management remain available.

For a new native-only subject, call `reserve({sessionKey})` before invoking native
creation. Reservation requires the proven current owner, no existing enrollment
or reservation, an exact canonical agent session key from native routing, and a
latest public native read proving the key is absent. Noncanonical keys are
rejected rather than silently changing the target. Native routing preserves
provider-owned Signal and Matrix opaque identifier bytes. Aliases of a reserved
key can locate only its negative fence, never inherit an enrollment or grant.
Existing enrollment keys without a reservation retain their exact-key behavior. It
publishes a create-once, fsynced negative key fence with a random reservation ID
and owner reference, without a SID. Pending keys deny every tool. Only after the
reservation ACK may the consumer create its originally fixed native session,
validate the exact resulting identity and policy, and call `enroll` with
`expectedGeneration: 0` and `reservationId`. That first binding requires the
original reservation's live registration and provider scope. Already bound
subjects recover through the existing exact-subject generation CAS.

Reservations are never released, overwritten or adopted by a replacement
registration. A lost ACK does not authorize another reserve or create. If the
creator retires or the Gateway restarts before exact enrollment, the pending key
remains unknown and its tool calls are denied. A missing native row does not
authorize retry. A run observed while pending is permanently retired and cannot
gain authority when the subject is later enrolled. Consumers still own their
original creation intent; the Required service neither creates sessions nor
interprets runtime or source policy. Existing enrolled-subject consumers need
no reservation.

Consumers must enroll before exposing execution on an owned subject. On recovery,
revalidate their own durable source metadata before `inspect` and CAS `enroll`;
missing source metadata is not a new enrollment intent. The Required service
captures each exact run once from `before_prompt_build`, at the exported
`SESSION_POLICY_OWNER_CAPTURE_PRIORITY`. The public native runner executes those
hooks sequentially from higher to lower priority. Consumer reconciliation must
finish before this capture, either before dispatch or in an earlier hook. Rebinding
cannot replace an older run's capture. The first capture is a durable,
create-once record of the exact key, SID, run ID, lifecycle revision, generation
and owner reference; retirement writes a separate permanent marker. Neither a
same-ID native recovery nor a Gateway restart can recapture that old run under a
fresh owner's generation. Missing captures, corrupt or disappearing run metadata,
terminal runs and the bounded in-memory run registry fail closed. The current
registry retains at most 4,096 active or unresolved run observations per Required
registration. A durably retired run releases its observation and owner lease.
The registration retains only its exact deny-only digest in case both files
disappear. Persistent captures and tombstones survive restarts and are looked up
by exact run hash without directory scans. At capacity, a new managed run is
denied until a durable retirement frees a slot or the Gateway restarts.
Persisted subjects still require fresh owner reconciliation after that restart.
The fence does not interpret source policies, transcripts, tasks or any optional
plugin's data.

The fence checks the existing capture, exact native subject and current owner at
tool invocation. A missing, uncertain or mismatched capture denies tools and
permanently retires the exact run when its identity is available. Model input
follows native dispatch and the consumer's admission rules.

The authenticated backend may call `runtimeServices.sessionPolicyOwner` with
`operation: 'inspect'`, the exact subject and `waitForActive: true`, without an
owner token or provider scope. This read-only readiness barrier waits only for an
already persisted, exact retired subject. Actual successful enrollment publishes
the notification after durable persistence and live-owner registration. The
service then checks the native subject once and revalidates the owner and caller
before returning an active snapshot. Active subjects return immediately; unmanaged, unknown or
identity-mismatched subjects fail immediately. No polling, source writes, input
dispatch or replay occurs. Requests are cancelled by disconnect or service
retirement, have a ten-second deadline and share a 256-waiter capacity limit.
Default `inspect` and the owner client's `inspect` remain immediate; owners must
never wait for their own restore. A readiness result grants no execution rights
and does not capture or refresh any run's owner generation.

Consume the compiled package through its declared npm exports.

[返回 SDK 文档索引](README.md)
