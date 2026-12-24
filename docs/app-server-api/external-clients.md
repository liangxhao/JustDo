# 通用客户端：stdio 与本机 WebSocket

本文描述 CLI stdio 和本机 Bearer WebSocket 共用的 `ExternalAppServerBinding`。
两种传输使用相同的方法、数据模型与会话所有权。公共消息外形见[总览](README.md)。

## 连接

### CLI stdio

使用应用提供的命令路径启动：

```text
<cli> app-server --listen stdio://
```

命令路径含空格时按调用环境正确传参。客户端向 stdin 写入每行一条 UTF-8 JSON，
从 stdout 读取同样格式的响应与通知；诊断输出使用 stderr，不解析为协议消息。
此命令不启动 WebSocket listener。调用时桌面应用须已运行或驻留托盘。

stdin EOF 或连接断开会取消本连接拥有的活动／未知运行，并等待原生清理；
关闭进程不能作为执行已停止的证明。更多启动与安装约束见 [CLI 与 ACP](../features/external-clients/agent-cli.md)。

### 本机 WebSocket

在“设置 → 外部连接 → 应用接入”复制配置：

```json
{
  "url": "ws://127.0.0.1:<current-port>/app-server",
  "headers": { "Authorization": "Bearer <current-token>" }
}
```

桌面应用运行时提供此入口。首次生成连接配置时使用固定端口 `42960`，已有配置保留其端口模式。
设置页可选择自动分配（保存值为 `0`），或指定 `1..65535` 的固定端口。令牌自动生成并持久保存。
固定端口和令牌都未修改时，正常重启可继续使用相同 URL 和令牌。

保存端口和“重新生成”令牌仅在下次启动生效，当前连接与任务继续使用原配置。
复制按钮始终提供当前有效配置；设置待生效时，重启应用后再复制新配置。
自动端口模式下每次重启仍可能换地址。固定端口被占用或与 Gateway 配置端口相同时，
此 WebSocket 入口不可用，仍可使用 stdio。
不要猜测端口或将令牌写入日志。
HTTP Upgrade 必须携带正确的 `Authorization`，且不能带 `Origin`。
此入口面向可设置 Upgrade 请求头的本机客户端。

可直接运行的 [Python WebSocket 示例](examples/python/README.md)演示读取复制配置、
查询模型、创建／恢复会话、文本／图片发送、历史分页、独立观察和手动审批。

每个 WebSocket 文本消息只包含一条 JSON；入站消息上限为 8 MiB。二进制消息会关闭连接。
通用入口的出站单条 JSON 消息同样最多 8 MiB，待发输出缓冲总量为 16 MiB；
缓冲额度不是单条消息额度，超限会退役连接而不静默丢弃通知。
WebSocket 断开采用与 stdio EOF 相同的精确运行取消策略。
资源与背压上限由[统一 app-server](../features/external-clients/app-server.md)维护。

## 最小调用顺序

逐条发送下面的独立 JSON 消息，并等待每个请求的响应；后续请求使用服务端实际返回的 ID。
此处 `jsonl` 只表示一行一条示例，不是一次发送的数组或批量请求：

```jsonl
{ "id": 1, "method": "initialize", "params": { "clientInfo": { "name": "example-client", "version": "1.0.0" } } }
{ "method": "initialized", "params": {} }
{ "id": 2, "method": "model/list", "params": {} }
{ "id": 3, "method": "thread/start", "params": {} }
{ "id": 4, "method": "turn/start", "params": { "threadId": "<thread.id>", "input": [{ "type": "text", "text": "你好" }] } }
```

每连接仅初始化一次。`clientInfo.name` 和 `clientInfo.version` 必须为字符串，
可选 `title` 必须为字符串或 `null`；能力字段按声明类型校验。非法初始化不占用握手状态，
客户端可在同一连接修正后重试初始化。请求 ID 使用字符串或 JavaScript 安全整数；
超出安全整数范围的 ID 应改用字符串。
`name` 还须满足 HTTP 头值字符约束；不要放入换行或其他控制字符。
业务请求的 `params` 必须为对象或省略，不能为数组或 `null`；`initialized` 通知是允许 `null` 的例外。

`initialize` 返回 `{ userAgent, codexHome, platformFamily, platformOs }`，
其中 `codexHome` 是宿主的 `<userData>/app-server` 目录，不是客户端 `CODEX_HOME` 标记目录，
也不是原生历史或登录凭据目录。Windows 的平台值分别为 `windows`／`windows`，
macOS 为 `unix`／`macos`，Linux 为 `unix`／`linux`。
响应后必须发送 `initialized` 通知（其 `params` 可省略、为 `null` 或对象），再发送业务请求。
所有业务调用必须带 `id`，无 `id` 时会被忽略。
`turn/start` 响应后继续接收异步通知；长时间运行不会阻塞 `turn/interrupt` 请求。

需要实验插件确认或命令会话授权时，在首次握手中显式选择实验 API：

```json
{
  "id": 1,
  "method": "initialize",
  "params": {
    "clientInfo": { "name": "interactive-client", "version": "1.0.0" },
    "capabilities": { "experimentalApi": true }
  }
}
```

这替换前面的 `initialize`，不能在同一连接初始化两次。仍须等响应后发送 `initialized`。
`capabilities` 中的 `experimentalApi`、`requestAttestation`、`explicitGatewayOauth`、
`mcpServerOpenaiFormElicitation` 按布尔值校验；`optOutNotificationMethods` 是精确方法名字符串数组，
`extensions` 若提供须为对象。除已说明的实验审批与通知过滤外，声明本身不安装能力、路由或认证方式。
需要等待终态或撤销审批的客户端应保留 `turn/completed` 和 `serverRequest/resolved` 通知。

## 方法

### `model/list`

返回当前桌面配置中可用的模型，支持 `cursor`、`limit`（默认 50，上限 200，0 返回空页）
以及布尔 `includeHidden`。当前目录只包含已启用且可用的模型，没有额外隐藏目录。
不支持 reasoning effort 覆盖：

```ts
type ModelListResult = {
  data: {
    id: string;
    model: string;
    displayName: string;
    description: string;
    hidden: false;
    isDefault: boolean;
    supportedReasoningEfforts: [];
    defaultReasoningEffort: 'default';
    inputModalities: ('text' | 'image')[];
    supportsPersonality: false;
  }[];
  nextCursor: string | null;
};
```

`description` 当前固定为空字符串。`defaultReasoningEffort: 'default'` 表示沿用桌面管理的
原生默认值，不表示禁用推理；不能用此值请求逐轮覆盖。模型输出不包含凭据、服务地址或认证头。
输入模态来自真实模型目录；缺少模态信息时仅声明 text，不给所有模型补造视觉能力。

### `thread/start` / `thread/resume`

`thread/start` 接受可选的 `cwd`、`model` 字符串；`null` 按未提供处理。
`model` 使用 `model/list` 返回的 ID。工作目录的默认值由调用上下文和桌面配置确定。

`thread/resume` 额外要求 `threadId`，必须是同一应用 profile 下 CLI 来源、可恢复的
外部会话 ID，可来自普通 CLI、ACP 或 app-server。新建外部会话的 `thread.id` 与对应应用会话 ID 相同；
已有会话保留原来的外部 ID。仍须存在对应的 CLI 来源映射，不能用普通桌面或 Chrome 会话 ID、
OpenClaw 原生 `sessionId` 或 session key 跨入口恢复。省略 `cwd` 时保留该会话的目录；
显式提供时也必须与原目录一致，不能借恢复操作切换工作目录。
服务端仍会校验原生身份、所有权与尚未结算的运行，恢复不等于可以重发未知输入。
默认读取经身份校验的原生历史；`excludeTurns: true` 可跳过回放。历史读取失败时返回错误，
不会将读取失败解释为空历史，也不根据历史正文解除未知执行的占用。

两者返回：

```ts
type ThreadOpenResult = {
  thread: {
    id: string;
    sessionId: string;
    cwd: string;
    name: string | null;
    createdAt: number;
    updatedAt: number;
    modelProvider: string;
    source: 'cli';
    status: { type: 'notLoaded' | 'idle' | 'systemError' } | { type: 'active'; activeFlags: [] };
    turns: Turn[]; // start 或 excludeTurns:true 时为空。
    // 还包含官方 Thread 所需的 cliVersion、ephemeral、preview、projectId 等元数据。
  };
  model: string;
  modelProvider: string;
  cwd: string;
  approvalPolicy: 'on-request' | 'never';
  approvalsReviewer: 'user';
  sandbox: { type: 'externalSandbox'; networkAccess: 'enabled' };
  permissionMode: string; // 产品扩展：真实的会话权限模式。
};
```

时间戳按官方形状使用 Unix 秒。`sessionId` 使用同一外部不透明 ID，不暴露内部原生 SID、
session key 或执行回执。当前各外部入口共用 `source: 'cli'` 命名空间；不按当前连接类型重写历史来源。
`preview` 为空、`path` 为 `null`，元数据查询不会读取消息正文或披露原生文件路径。

配置投影描述 app-server 这一层的行为：有交互审批资源时为 `approvalPolicy: 'on-request'`，
未安装此能力时为 `never`；
`externalSandbox` 表示权限与隔离由原有宿主和原生运行时负责，`networkAccess: 'enabled'`
表示本协议层不另加网络沙箱。它们不授予网络、文件或工具权限；执行仍使用真实 `permissionMode`
与原有审批／权限校验，需审批而本客户端不能处理的操作仍可被拒绝。

同一连接最多绑定 32 个线程（含正在打开的线程），不同线程可并发执行。
同一线程仍受全局执行预留保护，多个客户端不能重复执行或接管彼此的 turn。
通过此协议创建的会话在桌面「外部会话 → App-Server」中显示。续接已有会话时保留其创建入口与列表归组。见[导航与会话列表](../features/app/navigation-and-session-list.md#自动来源组与手动组)。

桌面应用管理执行配置。以下非 `null` 覆盖项会被拒绝：
`chrome`、`serviceTier`、`approvalPolicy`、`sandbox`、`modelProvider`、`profile`、
`baseInstructions`、`developerInstructions`、`compactPrompt`、`includeApplyPatchTool`。
`config` 只允许省略、`null` 或空对象；未知字段不保证生效，不能据此假设能力已支持。
非 `null` 的 `serviceName`、`sessionStartSource`、`threadSource`、`dynamicTools`、`personality`、
`collaborationMode`、`approvalsReviewer` 也会明确拒绝；不支持临时线程和 `historyMode: 'paginated'`
的原生存储模式，已支持的历史分页接口仍使用 `legacy` Thread 载体。
这些非 `null` 覆盖项即使传空字符串、空数组或空对象也会被拒绝；`config: {}` 是上述明确允许的例外。

### `thread/list` / `thread/read` / `thread/loaded/list`

`thread/list` 返回 `{ data: Thread[], nextCursor, backwardsCursor: null }`。
只列同一 profile 的可用 CLI 来源映射，不纳入其他来源、旧客户端命名空间或已删除记录。
目录、助手或产品映射已失效的条目不会伪装成可恢复会话；数据库故障仍报错。

列表支持 `cursor`、`limit`、`sortKey`（`created_at`／`updated_at`／`recency_at`）、
`sortDirection`（`asc`／`desc`）、`searchTerm`、`modelProviders`、`sourceKinds`、
`cwd`（字符串或字符串数组）和最多 100 个 UUID 的 `excludedThreadIds`。
默认按创建时间倒序，`recency_at` 使用产品会话活动时间。游标绑定查询与排序条件；
改变条件后应从第一页重新查询。`archived: true` 返回空列表，因为本产品不维护该协议的归档分类；
非空 `originators`、具体 `sectionId` 和 `section_position` 排序不受支持。

`thread/read` 默认只读取元数据；`includeTurns: true` 读取完整原生历史。
历史查询要求 Gateway 已连接，不为读取启动运行时。查询不会绑定线程或取得执行、停止所有权。

`thread/loaded/list` 返回 `{ data: string[], nextCursor }`，只报告当前宿主管理的 app-server
连接实际已绑定且尚未退役的线程，支持 `cursor`、`limit`；不把数据库所有记录视为已加载。

### `thread/turns/list` / `thread/items/list`

两者均要求 `threadId`，支持 `cursor`、`limit`（默认 50、上限 200）和
`sortDirection: 'asc' | 'desc'`，返回 `{ data, nextCursor, backwardsCursor: null }`。
按选定顺序使用 nextCursor 前进翻页，不提供反向游标。
Turn 默认从新到旧，`itemsView` 可为 `notLoaded`、`summary`（默认）或 `full`；
Item 默认从旧到新，可用 `turnId` 限定某一轮。Item 页的数据为 `{ turnId, item, startedAtMs?, completedAtMs? }`。
Item 游标还可为 `{ type: 'item', itemId }`，此时必须提供非空 `turnId`，且锚点自身不重复返回。

游标绑定线程、原生 incarnation、查询参数和快照内容；历史变化后须从第一页重新查询。
完整历史和分页响应受字节容量限制，超限会明确报错，应减小分页范围。
完整 Turn 数组和单页内容的编码预算为 6 MiB；单个 Item／Turn 已超限时，仅降低 `limit` 无法解决，
需改用 `thread/items/list` 或更窄的 `itemsView`。一次投影最多处理 100000 条消息，
编码后的 Turn／Item 总投影最多 64 MiB；分页不会绕过这些总体上限。
历史通过认证 Gateway 读取，正文只在当前请求内投影，不新增 Main 正文缓存。
Turn 状态仅采用精确运行回执；无法归属的旧消息保留在只读 `history:` 段，
以 `EXECUTION_UNKNOWN:` 标明结果不可核实，不将最终正文当作成功证据。
用户消息也可按原生完整输入幂等标识归入对应轮次；这只建立显示关联，不提供执行授权。
内部恢复／计时记录不会自动成为空 Turn；只有外部映射明确指向的无消息执行可单独保留。

### `thread/unsubscribe`

接受 `{ threadId }`，只撤回当前连接对此线程的实时订阅，不取消任务或解除未知占用。
返回 `{ status: 'unsubscribed' | 'notSubscribed' | 'notLoaded' }`。
空闲且不持有执行的本地绑定可卸载；最后一个加载绑定移除后发送 `thread/closed`。
其他连接的订阅不受影响。
再次 `thread/resume` 可恢复订阅。退订与连接断开不同：断开仍取消本连接拥有的运行。

### `thread/name/set`

接受 `{ threadId, name }`，同样核验 profile、外部映射、助手与目录归属，
可更新已加载或持久化的有效外部会话。名称去除首尾空白后须为 1 到 500 字符，
成功持久保存产品标题、通知桌面列表，并返回 `{}`；响应之后发送
`thread/name/updated { threadId, threadName }`。只改元数据，不接触原生正文或客户端标记文件。

### `thread/goal/get` / `thread/goal/set` / `thread/goal/clear`

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `thread/goal/get` | `{ threadId }` | `{ goal: ThreadGoal \| null }` |
| `thread/goal/set` | `{ threadId, objective?, status?, tokenBudget?, origin? }` | `{ goal: ThreadGoal }` |
| `thread/goal/clear` | `{ threadId, origin? }` | `{ cleared: boolean }` |

目标属于外部线程映射的 OpenClaw 原生会话。`set` 要求当前连接已通过 `thread/start` 或
`thread/resume` 加载该线程，`get` 和 `clear` 也可直接使用当前 profile 下已保存的外部线程 ID。
线程没有 Goal 时，`get` 返回 `null`，`clear` 返回 `false`。未准备过原生会话的线程可直接创建 Goal。
对已有原生会话的读取复用认证 Gateway，不启动运行时。

```json
{"id": 5, "method": "thread/goal/set", "params": {"threadId": "thread-id", "objective": "整理测试报告", "status": "active"}}
```

`objective` 去除首尾空白后须为 1 到 4,000 字符。新建需要目标文本，替换目标会重置用量。
`status` 支持 `active`、`paused`、`blocked`、`usageLimited`、`budgetLimited`、`complete`。
`objective` 和 `status` 传 `null` 等同省略。`tokenBudget` 传正安全整数用于设置预算，省略保留现有预算，
传 `null` 清除预算。`origin` 接受 `user`、`automatic` 或 `null`，不改变宿主授权。

`ThreadGoal` 包含 `threadId`、`objective`、`status`、`tokenBudget`、`tokensUsed`、
`timeUsedSeconds`、`createdAt` 和 `updatedAt`。预算未设时为 `null`，时间戳使用 Unix 秒。
当前 OpenClaw 不提供 Goal 累计执行时间，`timeUsedSeconds` 返回 `0`。

对空闲线程创建或显式激活 Goal 后，服务端通过现有外部轮次链路发起执行，可用相同的审批与
`turn/interrupt` 接口。Goal 写入响应先于 `thread/goal/updated { threadId, turnId: null, goal }`，
随后才开始首轮。Goal 写入回执与模型执行结果独立，模型任务结果由轮次终态报告。已有运行时可以管理
现有 Goal 的状态、预算或清除它，须等该轮结算后才可创建或替换目标。自动后继由原生 Goal 生命周期
协调，外部订阅收到已核验的 Goal 状态变更。清除成功后发送 `thread/goal/cleared { threadId }`。
恢复线程后可用 `thread/goal/get` 读取当前快照，再使用通知跟踪变更。

`GOAL_OUTCOME_UNKNOWN` 表示写入回执未能核验，客户端可用 `thread/goal/get` 查询当前状态。
`turn/start.input` 仍接收普通提示词，包括以 `/goal` 开头的文本。

### `turn/start`

```ts
type TurnStartParams = {
  threadId: string;
  input: (
    | { type: 'text'; text: string; text_elements?: [] }
    | { type: 'image'; url: string; detail?: 'auto' | null }
    | { type: 'localImage'; path: string; detail?: 'auto' | null }
  )[];
  model?: string; // 必须来自当前 model/list。
};
```

支持文本、真实图片和纯图片输入，不生成占位 prompt。输入最多 128 项、5 张图片，
PNG／JPEG／GIF／WebP 原始图片合计最多 4 MiB，UTF-8 文本最多 2 MiB，
规范化后的 JSON content 最多 6 MiB；WebSocket 完整消息仍须满足 8 MiB 限制。
多项文本以换行拼接，图片相对顺序保留；原生模型输入归一化为文本和有序附件，
不承诺交错 text/image 在模型端保持逐项位置。标准实时 userMessage 和历史采用相同的原生归一化含义。
文字按换行拼接后计入字节限额；没有非空文字时，userMessage 不新增空白文字占位项。
所选模型必须在真实目录中声明 `image` 模态，不能靠客户端参数使文本模型获得视觉能力。

`image.url` 支持 base64 data URL；通用本机入口另支持 RFC1918 IPv4／ULA IPv6 字面地址的
HTTP(S) 图片，不带应用、模型凭据或 Cookie，不跟随重定向。当前不解析图片域名；
不允许 loopback、链路本地地址、URL 内用户名／密码或 fragment；每次读取上限 15 秒，
并使用宿主已有的代理设置。域名资源可由客户端取回后使用 data URL。
`localImage.path` 可为绝对路径或相对线程 cwd 的路径，必须真实位于已绑定 cwd 内，
检查符号链接／目录联接解析、打开句柄及读取期间身份，拒绝越界或变动。
图片只读取一次，转成真实原生附件。audio／localAudio、fileId、非 auto 的 detail、
非空 text_elements、`input_text` 别名和其他未适配输入明确拒绝。

例如，下面用一张有效的 1×1 PNG 演示纯图片请求；实际图片通常由客户端读取后编码，
可直接运行 [media.py](examples/python/media.py)：

```json
{
  "id": 4,
  "method": "turn/start",
  "params": {
    "threadId": "<thread-id>",
    "input": [
      {
        "type": "image",
        "url": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aLFsAAAAASUVORK5CYII="
      }
    ]
  }
}
```

带文本图片沿用原生 agent 的精确 SID／revision 准入；纯图片使用允许空正文的原生 chat.send，
显式绑定 SID／权限并在发送前后复核 key、SID、revision、连接代次及 ACK。
该媒体路径没有原生 revision CAS；任何身份变更或不匹配 ACK 均保留 unknown，不重发。
纯图片长回复只在已有精确原生终态后，从认证历史中的唯一、精确执行标记 `final_answer` 恢复，
并与原生截断摘要核对。无法恢复正文会报告输出错误，不改写已经确认的原生结算结果。
`threadId` 必须是当前连接拥有的会话；活动或结果未知的 turn 尚未解除前拒绝新输入。

以下非 `null` 的逐轮覆盖项会被拒绝：`chrome`、`effort`、`serviceTier`、`cwd`、
`approvalPolicy`、`sandboxPolicy`、`outputSchema`。模型也可逐轮选择，原生后端在准入前真实应用；
权限和其他执行配置沿用桌面应用设置，不提供客户端 MCP 配置 API。
非 `null` 的 `toolOutput`、`disabledPluginIds`、`serviceTierForTurn`、`summary`、`personality`、
`collaborationMode`、`approvalsReviewer`、`parentTurnId`、`rootTurnId`、`clientUserMessageId`
及 `turnTrigger` 同样明确拒绝，不会静默忽略调用方请求的语义。
这里的拒绝同样包含空字符串、空数组或空对象，不能用这些值试探启用能力。

立即返回由服务端生成的 turn ID：

```json
{
  "turn": {
    "id": "<turn-id>",
    "status": "inProgress",
    "items": [],
    "itemsView": "notLoaded",
    "error": null,
    "startedAt": 1793923200,
    "completedAt": null,
    "durationMs": null
  }
}
```

该响应与 `turn/started` 只确认本地任务准入，不证明原生执行已接纳或结算。
客户端使用响应中的服务端 turn ID 匹配后续通知和停止请求，不能自行生成替代 ID。

### `turn/interrupt`

```json
{
  "id": 5,
  "method": "turn/interrupt",
  "params": { "threadId": "<thread-id>", "turnId": "<turn-id>" }
}
```

两个 ID 必须匹配当前连接拥有的活动／未知 turn。成功返回 `{}`，只确认取消请求；
不得将 ACK、idle、最终正文或连接关闭当作原生停止证据。

## 服务端请求与审批

客户端同时处理 `{ id, method, params }` 服务端请求，并使用同一 `id` 回复 `{ id, result }`
或 `{ id, error }`。服务端请求 ID 是唯一字符串，与客户端自己的请求方向独立匹配。
未回复请求最多 64 个；到期、取消、断开、重复或迟到的回复都不能授予权限。
请求结束后可收到 `serverRequest/resolved { threadId, requestId }`。
客户端回复必须省略 `method`，且 `result` 与 `error` 恰好提供一个；两个请求方向的 ID 允许独立存在。
用户交互期间仍要读取所有通知和其他线程消息，不能让阻塞式输入占用接收循环。
客户端应只回答自己当前发送的精确 thread／turn 请求，观察者不能批准其他连接的运行。
期限受原生审批的到期时间约束，不能靠继续显示提示或重发回复来延长；Python 示例另有本地 60 秒上限。

以下为启用实验 API 后的一次命令审批。服务端发送：

```json
{
  "id": "server-request:<unique-id>",
  "method": "item/commandExecution/requestApproval",
  "params": {
    "threadId": "<thread-id>",
    "turnId": "<turn-id>",
    "itemId": "<tool-call-id>",
    "approvalId": "<approval-id>",
    "startedAtMs": 1793923200000,
    "kind": "command",
    "command": "Get-Location",
    "cwd": "E:\\workspace\\project",
    "reason": "读取当前工作目录。",
    "commandActions": null,
    "networkApprovalContext": null,
    "proposedExecpolicyAmendment": null,
    "proposedNetworkPolicyAmendments": null,
    "availableDecisions": ["accept", "acceptForSession", "decline", "cancel"]
  }
}
```

用户明确选择本次允许后，客户端仅向同一连接回复：

```json
{ "id": "server-request:<unique-id>", "result": { "decision": "accept" } }
```

未实现该交互的客户端可以返回 `decline`；完全未知的服务端方法可回复
`{ "id": "<request-id>", "error": { "code": -32601, "message": "Method not found." } }`。
服务端结束这次请求后发送：

```json
{
  "method": "serverRequest/resolved",
  "params": { "threadId": "<thread-id>", "requestId": "server-request:<unique-id>" }
}
```

该通知结束客户端交互，不代表原生许可已成功提交或执行已停止；客户端应立即撤下对应提示，丢弃迟到选择。

`item/commandExecution/requestApproval` 包含精确 `threadId`、`turnId`、`itemId`、
`startedAtMs`、命令、目录和原生警告。客户端将明确选择返回为
`{ decision: 'accept' | 'decline' | 'cancel' }`。`cancel` 拒绝本审批并请求停止精确所属 turn，
拒绝不等待 Stop ACK；执行结算仍须等待原生证据。
只有实验性握手且服务端在 `availableDecisions` 中明确提供时，才可选择 `acceptForSession`：
它仅复用当前连接、同一原生会话身份及精确命令／环境／执行计划指纹，
每次仍向原生发送 allow-once，首次成功后才记入有界内存授权；不写全局永久规则。
已结算的轮次不会自动清除该连接范围；通用入口的空闲 `thread/unsubscribe` 也不清除，
同连接恢复相同原生会话时仍可匹配。选择 `cancel`、关闭连接或身份／代次变化会撤回授权；
缓存最多保留 256 个原生会话、每会话 256 个命令指纹，
被回收的许可需再次明确审批。策略和网络修订仍明确不支持。
许可解决由原生路由复核运行身份、
incarnation、当前连接、到期和 allowedDecisions；客户端不能绕过桌面权限规则。

初始化时明确声明 `capabilities.experimentalApi: true` 才展示插件确认，使用
`item/tool/requestUserInput`。只有服务端给出的单个 `permission` 问题及明确选项，
以 `{ answers: { permission: { answers: ['<advertised-label>'] } } }` 回复才可请求允许；
自由文本、额外答案及其他形状均拒绝。仅当原生 bundle-mcp 请求同时明确提供 pluginId、
allowedDecisions 与 allow-always action 时，显示“始终允许此 App”并回传真实原生持久 App 授权；
该选择不是 acceptForSession，不适用于其他插件。不支持原生未提供的独立文件变更审批、
策略修订、通用 elicitation 或动态工具注册。
入门 Python 示例默认拒绝审批；[进阶审批示例](examples/python/approvals.py)
逐次展示请求并收集用户选择，其他进阶示例仍默认拒绝。

例如，当前语言为英文时，服务端可发送下面的一次插件确认；选项数量及标签以实际请求为准：

```json
{
  "id": "server-request:<plugin-request-id>",
  "method": "item/tool/requestUserInput",
  "params": {
    "threadId": "<thread-id>",
    "turnId": "<turn-id>",
    "itemId": "<tool-call-id>",
    "isBlocking": true,
    "questions": [
      {
        "id": "permission",
        "header": "Tool permission",
        "question": "允许此插件执行当前申请的操作吗？",
        "isOther": false,
        "isSecret": false,
        "options": [
          { "label": "Allow once", "description": "Allow once" },
          { "label": "Reject", "description": "Reject" }
        ]
      }
    ]
  }
}
```

用户选中服务端实际提供的 `Allow once` 后，客户端回传原标签：

```json
{
  "id": "server-request:<plugin-request-id>",
  "result": { "answers": { "permission": { "answers": ["Allow once"] } } }
}
```

拒绝时可回复 `{ "answers": {} }`。不要根据标签翻译、选项位置或提示正文推断授权，
也不要自行添加“始终允许”选项。此适配器不通过该请求冒充任意 ask_user_question 或凭据输入表单。

## 通知与 Item

下表 Turn／Item 执行通知的 `params` 均包含 `threadId` 和 `turnId`；线程通知使用各自字段，不能要求它们都有 `turnId`：

| 方法                       | 其余字段                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------ |
| `turn/started`             | `turn: { id, items: [], itemsView: 'notLoaded', status: 'inProgress', error: null }` |
| `item/started`             | `item, startedAtMs`                                                                  |
| `item/completed`           | `item, completedAtMs`                                                                |
| `item/agentMessage/delta`  | `itemId, delta`                                                                      |
| `item/reasoning/textDelta` | `itemId, contentIndex: 0, delta`                                                     |
| `turn/completed`           | `turn: { id, items: [], itemsView: 'notLoaded', status, error }`                     |

Turn 响应及开始／完成通知均含官方必需的 `items`；使用 `itemsView: 'notLoaded'` 明确说明
此载体未加载正文，不为完整 Turn 建立 Main transcript 缓存。Turn 时间为 Unix 秒，
`durationMs` 与 item 时间字段为毫秒。

成功创建线程后还会在响应之后发送 `thread/started { thread }`，恢复不冒充新建。
绑定线程的执行状态变化通过 `thread/status/changed { threadId, status }` 通知；
该通知不替代精确原生终态证据。

同一 `itemId` 的文本 delta 按接收顺序拼接。`item/completed` 提供完成后的内容，
不可在已拼接的文本后再追加一次。

| Item 类型      | 字段                                               |
| -------------- | -------------------------------------------------- |
| `userMessage`  | `id, content`，保留真实文本及 image／localImage 项 |
| `agentMessage` | `id, text, phase: 'commentary' \| 'final_answer'`  |
| `reasoning`    | `id, summary: [], content: string[]`               |
| `mcpToolCall`  | `id, server, tool, arguments, status, error?`      |

Reasoning 的开始 item 为 `content: []`，完成时包含投影后的文本。
userMessage.content 也保留真实 image／localImage。原生历史只有受管图片路径时返回
对应 localImage.path；这是该会话的图片引用，不是 transcript 路径，不会为投影读取文件或授予文件权限。
工具状态为 `inProgress`、`completed` 或 `failed`，错误可包含 `{ message }`。
`mcpToolCall` 只是原生工具进度的协议投影，不表示提供了客户端 MCP 管理能力。
工具投影保留开始时的名称／参数和真实输出，MCP `content`／`structuredContent` 按原值返回；
原生 `content`／`details` 结果将 `details` 投影为结构化内容。已明确隐藏的工具与
尚未通过原生 guard 提交的正文不会输出。工具元数据和去重 ID 均有容量上限，完成结果不另存历史缓存。

## 结果与断线

`turn/completed.turn.status` 可能为：

| 状态          | 含义                                               |
| ------------- | -------------------------------------------------- |
| `completed`   | 后端成功返回，本轮完成                             |
| `interrupted` | 后端确认取消；`error: null`                        |
| `failed`      | 执行、输出或结果核对发生错误；`error: { message }` |

未知结果也使用 `failed`，但 `error.message` 带 `EXECUTION_UNKNOWN: ` 前缀，
并保留未知运行的占用。不能把所有 `failed` 解释为原生执行已失败。
输出通道错误同样不证明原生已经停止。

新连接可查询历史，并通过 `thread/resume` 订阅后续事件；不会重放错过的实时通知。
稳定 URL 和令牌只简化连接参数管理；每条新连接仍需重新 `initialize` 并明确创建或恢复会话。
断线、超时或未知结果后不能自动重新提交原输入；恢复会话仍须通过服务端的身份和占用校验。
取消与回收依赖精确原生运行身份及终态证据，详见[执行生命周期](../features/external-clients/app-server.md)。

## 错误

未初始化、无效请求或重复初始化返回 `-32600`；明确的参数校验失败／不支持的参数为 `-32602`，
未实现方法为 `-32601`，其他业务错误为 `-32000`。WebSocket 非法 JSON 返回 `-32700`；stdio 非法 JSON 关闭连接。
未实现的方法包括 `turn/steer`、账户、配置和文件变更审批 API。
`turn/start.error.data.requestSent` 仅在存在明确布尔证据时返回，
缺省时不能据错误码推断原生是否接收。

权威实现为 `src/main/clients/appServer/client/externalAppServerBinding.ts`、
`codexAppServerProgress.ts` 与 `src/main/clients/appServer/appServerIntegrationService.ts`。
