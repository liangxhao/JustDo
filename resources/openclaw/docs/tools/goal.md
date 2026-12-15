# Goal mode in desktop conversations

## Quick start

Use the desktop composer in a built-in OpenClaw conversation. Let the user choose `/goal` from its command suggestions or type the appropriate action. A Goal persists in that native session. The availability of a Goal control in one conversation says nothing about an external runtime's controls.

## Command reference

Use `/goal` or `/goal status` to inspect. The desktop suggestions expose the applicable commands such as `start`, `pause`, `resume`, `complete`, and `clear`. Start a goal only on explicit user request, with a concrete deliverable and verifiable completion. If the environment rejects restart-safe admission, show the actual reason.

## Model tools

Use `get_goal`, `create_goal` or `update_goal` when the current tool schema offers the needed action. Verify the full objective before completing it, and use a brief note pointing to the result.

If an automatic follow-up confirms the finished result was already delivered, call `update_goal` first with a concise, nonempty completion note. After success, use the returned Goal ID to call `finish_goal_turn` with `reply: "none"` as a separate, direct tool call when the tool is offered and the result instructs it. Deliver any newly completed work that the user still needs. For a blocked Goal, explain the observed blocker and any needed user action.

## Automatic continuation

The desktop setting **Execution settings → Goal mode → Maximum continuation turns** (最大续跑轮数) applies separately from error retry and token budget. Automatic follow-ups are counted when the native runtime accepts them. Reconnects and manual continuation retain that count. When a send result is unknown or the previous run has not settled, check the same Goal and native run before continuing. See [Execution limits](../desktop/execution.md#run-limits-retries-and-goal).
