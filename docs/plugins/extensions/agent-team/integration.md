# Agent Team 宿主与 SDK 集成

本包分别提供 Native、桌面 Main、Browser 和纯历史展示入口。它们通过已安装的公开 SDK 接入宿主，不导入宿主源码或相邻业务插件。包根的 [package.json](../../../../plugins/extensions/agent-team/package.json)、[app.plugin.json](../../../../plugins/extensions/agent-team/app.plugin.json) 与 [openclaw.plugin.json](../../../../plugins/extensions/agent-team/openclaw.plugin.json) 是依赖、入口、能力和默认启用状态的声明；用户流程见[业务说明](guide.md)，表与恢复账本见[持久化](persistence.md)。

## 依赖、构建与代码信任

`@app-plugin/sdk` 提供 Main／Browser、规划状态解析及 Native 绑定端口。`@runtime-services/sdk` 提供通用执行准入回执维护、inert custody 和精确收据核对。Team 模式提示、讨论输入和业务账本由本包维护。

独立依赖安装后由 `@app-plugin/build` 检查和构建，命令与测试条件见[验证说明](validation.md#独立包检查)。运行时装配消费完整的 Native/Main/Browser 配套产物，不读取宿主源码或在线安装依赖。公开 SDK 的安装、版本兼容与所选 OpenClaw 运行时须由使用方提供，构建成功不证明宿主已接纳代码。

Native RPC 仍要求 OpenClaw 的可信安装准入；桌面 Main/UI 的产物 hash 审核不授予原生信任。只读握手和写租约须绑定当前注册、真实 Gateway、原生客户端与代次。调用声明、插件 ID、目录存在及旧 proof 都不能替代当前权限。宿主按清单加载已批准的不可变产物；未知包变更和失效绑定撤回业务，不重放请求。

## Main 注册与运行所有权

[Main 入口](../../../../plugins/extensions/agent-team/host/app.ts) 注册插件 schema、命令、配置贡献、停止观察、删除参与者及维护任务。业务 store、coordinator 和队列使用 SDK 的实时窄端口读取实际 store/router。

桌面宿主继续拥有 SQLite 连接、产品会话、助手档案、权限准备、原生聊天控制器、Gateway、窗口和通用资源账本。Team 拥有房间、来源参与、FIFO、投递和独立验收。同库创建成员产品会话及房间元数据维持同步原子事务，原生请求在事务外执行。

用户停止来源时沿用宿主的原生停止流程，插件观察停止事件并协调已关联的 Team 执行。Main `maintenance` 通过已连接的 Gateway 核对已经登记的整轮终态、已有发起登记、摘要停止、holding 取消及持久清理任务。插件关闭期间的维护限于精确回执与资源清理。热关开复用同一协调器。

### 全队停止与成员单执行停止

协作标题栏通过插件命令 `collaboration.stop` 停止全队，来源自身已空闲时仍保留入口。同一房间并发全队停止复用同一组成员取消请求，先同步冻结协作轮次，再等待全部成员请求返回并报告失败；来源关联讨论同时进入自己的停止流程。一次成员取消失败不能让其余请求提前结束等待，也不能将部分成功显示为整队已结算。

成员实时工作详情通过公开 SDK invoke 调用 `collaboration.stop-member`，参数为 `sourceSessionId`、`roomId`、`targetSessionKey`、`nativeSessionId` 和 `runId`，不接受以助手名称或历史投递推导目标。插件 Main 命令绑定到 [协作协调器](../../../../plugins/extensions/agent-team/host/collaboration/collaborationCoordinator.ts) 的 `stopMember`，重新核对来源确为房间锚点、成员关系未删除及产品助手身份，再通过 `sessions.describe` 核对精确 native SID 与当前活动 run。

原生未提供完整 `activeRunIds` 时，只在已确认仍有活动运行的前提下读取有界 `chat.history` 快照，要求其 session、key 与 `inFlightRun.runId` 同时匹配；返回消息不保留为正文缓存。异步读取后再次验证成员归属，最后只调用 `sessions.abort({key,runId})`。旧 SID、旧 run 或成员替换均不能扩大为会话级停止或取消替换后的执行。

此路径不调用产品会话停止，不触发全队级联、不清空未来输入，也不关闭协作轮次；后续合法协作消息仍可启动该成员。响应须原生确认成功且状态为 `aborted` 或 `no-active-run`；`aborted` 还须携带相同 `abortedRunId`。`no-active-run` 也仅是该次停止请求的响应。停止 ACK 与精确 whole-run 终态、托管工具清理继续分别核对，失败保留原运行观察与错误提示。

## 子执行的显示来源

`resolveExecutionSession` 由 Team 查询自己的成员、房间和精确原生运行关系。成员详情中的独立用户运行归成员自己的产品聊天；只有精确匹配该 Native run 的未停止、未结算 incoming delivery 才把协作交互映射到组织者。房间成员关系、历史批次和缺少 run 回执的投递不能代替证明。尚未关联精确 ACK 时返回 pending，回执或停止意图改变后发布来源元数据通知；不重放调用。独立群聊没有产品来源时只返回成员标签，不拿房间 ID 冒充产品会话。

## Browser 草稿与准备恢复

[Browser 入口](../../../../plugins/extensions/agent-team/app/browser/index.tsx) 注册模式、工作区、设置、历史、摘要、应用页与详情贡献。Team 的两种模式通过 `promptOnly` 把准备好的提示交给宿主普通聊天流程，原生队列和专用输入路由沿用宿主规则。纯展示入口独立于业务启用状态，使用宿主提供的历史投影。

SDK `uiState.get/set` 保存当前插件 ID/hash 隔离的有界 plain-data 草稿。正文、附件路径和未知请求定位可在关闭、断线或可恢复围栏间保留；真正卸载或更换 hash 后清除。草稿不保存 ChatController、回调、原生授权或 transcript，重新启用不自动发送或重开旧对话框。

Team 恢复准备时，保存的 attempt 锁必须仍匹配当前草稿。只有读取同一 `draftId` 房间明确为 `ready/prepare_failed`，且没有冻结的待发送请求，才解除准备锁；原生 metadata 不保存 UI attempt ID。缺失、断线、身份改变和发送结果未知均保持冻结。实现见[讨论草稿](../../../../plugins/extensions/agent-team/browser/discussion/teamDiscussionDraft.ts)，不得按超时自行生成新请求重试。

## Tab、主内容页与窗口焦点

来源会话的摘要、历史及首次创建 Team 通过 `workspace.tab` 进入右侧工作区。每次明确打开增加 `selectionRevision`，清除上次成员／子视图选择；普通 Tab 切换保留面板和草稿。无有效来源的历史 Team 记录使用 `application.page`，通过当前 epoch 的 `page.setVisible` 显示，不改成大弹窗。

设置页临时遮住主内容但保留页面草稿；普通导航撤回页面及旧异步读取。群聊仅在视图可见时持有该房间焦点，切换或关闭只释放本视图自己的 focus token，不能清除后来打开的另一房间。隐藏面板不参与“当前可见群聊”问题判断，重新显示恢复焦点与原草稿。

设置和历史弹窗使用 SDK `OwnerDocumentProvider` 跟随实际点击窗口，不能把 Portal 固定到主文档。窗口关闭、导航变更、插件停用或 epoch 变化撤销旧请求。

## 摘要、详情和纯历史投影

讨论／协作引用的类型、定位校验、规范序列化和去重规则由本包
`app/contracts/messageQuote.ts` 拥有。Browser 适配在转换为 SDK 通用引用前核对来源
草稿与协作来源一致，向宿主只提交 `NativeMessageQuote` 或 `ExtensionMessageQuote`。
宿主不再识别 Team 专属草稿类型或定位字段。

历史协作引用的精确格式识别归 `app/history/quotePresentation.ts`，由纯展示入口的
`displayText` 在正文解码后调用，保留代码围栏、普通 JSON 和非规范定位的原样展示。
它使用调用时语言和本包字典，不捕获 Browser host；原有 `text` 只清理传输指令，
不将定位器改成显示标签。已安装且获批的插件停用后仍使用纯展示租约；真正卸载、
替换或身份未知时撤回投影，宿主显示原始历史内容，不保留 Team 解析副本。

Team 的常驻 `application.page` observer 按需读取协作和讨论元数据，通过 `session.presentation.summaryAvailable` 报告摘要存在。发现不依赖摘要是否已展开；宿主只根据通用提示执行一次摘要展开。当前会话第一次出现新的协作或讨论时，插件可打开 Team Tab；已有基线、后台会话和用户关闭后的旧记录不重复触发。

完整会话目录只有轻量身份元数据，标题通过有界 `ensureSummaries` 按需取得。分页标题列表不能证明来源或锚点不存在。只有真实协作锚点替换普通详情；成员详情请宿主重新读取实际产品会话，保留原生身份、统计和返回动作，不导航到主聊天，也不把失效贡献的旧读取继续提交。

成员消息发送使用绑定当前挂载会话的受控发送端口，保留权限准备、原生身份、重连、计时及未知回执。Team 仍负责房间身份、全队活动和停止代次核验。旧挂载、错误成员或旧 epoch 不能使用该端口。

公开镜像归属的判断来自本包纯消息展示贡献。精确 `replyMirror` 定位只用于筛选已知 channel-final 镜像，不比较正文，不改写原生消息，也不建立执行结论。业务关闭时宿主可保留当前已批准产物的纯展示租约；包真正卸载、替换或身份未知时必须撤回。仅为历史清理保留的旧 owner 不发布新的展示。

## 完整活动快照与迟到结果

[会话投影](../../../../plugins/extensions/agent-team/app/browser/sessionPresentation.tsx) 只有在协作列表和群聊列表都完整读取成功后，才调用 `publishSessionActivity` 替换活动 ID 集合。新 epoch 的初始空数组、读取中或查询失败不能清除宿主保留的最后正证据；不同插件的集合互不覆盖。

活动投影组合真实成员运行和关联群聊状态。未结算的历史投递、pending 计数或房间 open/closing 本身不能证明成员仍在执行；取得完整当前空闲快照后才收起旋转提示，同时保留未确认回执。此提示不授予发送、不建立执行终态，也不是正文缓存。

Main 的瞬时事件由通用桥绑定插件 ID、产物 hash 与业务 epoch；Browser 只接纳当前实例的事件，重连后重新读取权威元数据。准备、保存、停止和导航的所有迟到续体仍需复核来源、原生 incarnation、请求 token 和当前权限。

## 部署与验收边界

独立构建与包内测试不证明桌面已经开放任意插件安装，也不证明真实 UI、多窗口、模型协作或权限竞争已验收。显式宿主集成和 Native 探针仍需要相符的宿主环境及准备好的原生产物；它们不会回退搜索兄弟仓库。可重复入口和未完成项统一见[验证边界](validation.md)。

## 成员运行时的固定与恢复

宿主通过可选的 `listRuntimeAgents` 提供已启用的外部 Agent 身份。Team 将它们与已启用助手档案一起与原生运行时清单核对，按来源的权限和用途投影候选。`task_assistants` 返回稳定 `agentId`，以及外部成员支持的 Team 用途。`members.candidates` 供界面按指定用途和权限读取成员名称及简介。发现候选只读清单，不启动外部 CLI；真正准备成员仍要验证选中模型及当前原生运行时资格。

通过 native 工具准备协作成员或创建群聊时，精确成员 ID 优先。全部目标都能以 ID 或唯一显示名称确认为内置助手时，直接使用助手档案。完整显示名称和外部 Agent 目标名只在规范化后唯一匹配时解析。群聊拒绝解析到同一成员的重复输入，已有房间继续使用已保存的成员标识和执行选择。

组织提示经普通聊天提交。来源助手实际调用工具准备协作成员时，按精确来源会话和运行校验归属，在异步准备前读取目标助手的当前执行选择。首次准备产品 peer 时，使用 SDK 原子创建端口固定其选择，再要求 `collaboration` 准备资格。之后编辑档案不改变该成员会话的绑定。

外部成员在首次创建产品会话和入队前实时核对选中的精确模型。初次协作邀请和群聊模型准备直接向所属运行时解析选中的模型，并使用返回的用途与权限资格。模型解析可使用来源工具剩余的准备时间，受宿主 SDK 的 RPC 等待上限约束。解析失败时保留重新邀请的入口。解析成功后，首次原子绑定保存精确模型；产品准备继续核对当前用途资格和原生模型目录，资格需要重查时核对已固定的模型。

已有成员只读取其固定绑定和原生身份，不依据当前档案默认重建。恢复须核对 key、SID、revision、运行时、模型、工程与权限，以及适配器当前的成员资格。协作准备时向所属运行时核对固定模型，后端仅复用在当前设置下已验证的同一模型。preparing/unknown 不授权再创建。每次投递也检查目标，不能跳过 ensure 直接向资格撤销或身份不一致的成员发送。外部来源的组织操作还需要本轮 harness 的精确运行证明及 `organizer` 资格，历史 `agentHarnessId` 不是当前执行证明。

工作区经目录联接选择时，宿主确认所选路径解析到同一个原生目录，再用 Gateway 返回的精确目录登记成员。

首批异构任务协作仅接受本机、完全权限的 OpenClaw 来源。来源会话若有额外工具覆盖或继承限制、执行 host/node/cwd 覆盖、提权、隔离沙箱或单独 runtime consent，当前实现拒绝外部成员；来源助手的非 full 工具 profile、工具 allow/deny、模型策略与其他未验证配置同样拒绝。共享的全局 allow/deny 仍由原生工具链执行。来源安全回执绑定精确 SID/revision 和当前配置摘要，准备前后、派发与成员工具执行均重新核对；变化会撤销该成员运行，不能通过重新放宽配置恢复旧授权。成员保留自己的角色、skills、模型与认证，不将来源档案复制到成员。

手工 `collaboration.create` 入口只接受 OpenClaw 来源及成员，在异步准备前冻结成员选择。异构成员由来源助手通过 `task_assistants` 准备，校验当前运行和适配器用途。

受管 ACPX 成员使用 Gateway 原生文件工具执行 `tools.fs.workspaceOnly`。该配置与本机会话的完全访问模式同时生效，文件读写仍以已确认的会话工作目录为界。协作和群聊都使用同一受管工具入口。

新建群聊在插件自己的 `team_discussion_runtime_selections` 中冻结全体 owned 成员的选择、来源版本和 origin，不建立产品占位会话。外部 Agent 默认成员可使用适配器发布的群聊默认模型，该模型仍要经过原生资格校验；助手档案沿用自己的执行选择。创建前先固定模型，并将整批可能创建标为 unknown。`sessions.create` 按运行时获取并校验该成员的精确模型，Team 再核对创建回执与读回身份。失败恢复只查原 key，不能根据新的档案默认重建。借用来源不建立 owned 行或改 runtime，holding 保持 inert-custody，汇总仍发送给固定来源。已有无新绑定的群聊保留原继承路径。

群聊后续发送沿用已固定的成员模型。Gateway 准备和开始时请求所属运行时核对固定模型，后端可复用同一设置下已验证的精确讨论模型，缺少匹配时主动解析原模型。实际派发保持只读复核精确目录、会话身份和策略，由受管适配器在提交输入前核对实际原生运行和选中模型。来源工具的截止时间同时约束宿主准备和原生接纳，已接纳的运行继续按原有终态与回执规则处理。

Gateway 将与助手默认模型相同的创建选择保存为默认状态时，Team 使用本次创建回执中的解析模型、会话 ID 和代次固定内置成员的模型。仅对仍处于该默认状态且与回执相符的会话提交条件更新。之后的准备、派发和恢复继续核对已保存的固定模型。

全体冻结选择均为 OpenClaw 的新房间继续采用原生来源安全策略继承路径，同时显式固定 OpenClaw 与原模型。它们不注册异构群聊的 managed marker，也不要求异构成员的入站和 producer 证明；只读分类须确认原生身份及 Required 中确实未受管，不能将保护文件缺失解释为旧式群聊。后续档案切换外部默认也不能改变这条分支。

异构群聊保留成员的角色、skills、模型、运行时与认证选择；来源与成员安全策略通过原生 canonical matcher 逐层取交集，deny 和 false 限制保留。未知组合拒绝，不能近似合并 wildcard/group allowlist。原生 trusted tool policy 绑定精确 group key、SID、revision 与 run，包含 CodeMode 内层调用；旧群聊有自己的合法执行策略，不因为新 guard 注册而丢失工具。每个适配器仍须报告 `discussion` 资格，源码接线和结构测试不自动开放。

### 异构群聊的准备、执行与恢复

混合房间的所有 owned 成员（包括 OpenClaw）使用相同的受管策略边界。创建前核对 key 已是原生 canonical 形式，再由 Required 服务预留固定 key；原生创建回执的 key、SID 必须与读回身份一致。Team 在保留数据目录原子保存不可变成员与来源锚点，再登记精确策略 owner。不静默转换大小写后继续创建。borrowed source 和 inert holding 保持各自原有所有权。准备中关闭插件、创建响应丢失或首次登记未完成时保留负围栏，不重建缺失成员或自动重放输入。

外部成员的 CLI 与模型目录准备可能超过普通 RPC 的默认等待。异构准备使用 SDK 1.5 的有界 transport 选项，并核对宿主声明的等待能力；原生工具发起也有独立的总准备期限。群聊首次固定模型使用原生 `ResolveExecution` 返回的用途资格，后续请求仍重新校验原模型。执行前仍由实际 factory 和每次工具的精确 producer 证明校验。读取与 Stop 沿用短等待，超时结果保持 unknown，不通过自动重试获得第二次创建或派发。

Main 对混合房间的模型解析、成员准备和开始请求使用同一等待预算，60 秒加每名外部成员 30 秒，最多 240 秒。旧宿主未声明足够的 `gatewayRequestTimeoutMaxMs` 时，在房间元数据或原生效果前拒绝。原生组织工具的群聊创建/发送准备分别使用 240 秒宿主期限与 255 秒 Gateway 等待；这些 transport 等待不延长来源权限或策略 owner 寿命。

```mermaid
sequenceDiagram
  participant M as Main / Team 房间元数据
  participant T as Team 原生服务
  participant R as Required 策略围栏
  participant G as OpenClaw 会话
  M->>T: 固定 roster、runtime/model 与创建意图
  T->>R: 预留尚不存在的 native key
  R-->>T: 持久负围栏引用
  T->>G: 原子创建固定 runtime/model 会话
  G-->>T: 精确 SID / lifecycle revision
  T->>T: 首次发布不可变成员与来源锚点
  T->>R: 以原注册和预留引用绑定精确身份
  T-->>M: 成员准备确认
```

每个实际 participant 取得独立 epoch 和并发 permit。真实群聊上下文中的 `before_prompt_build` 捕获入站身份，原生 `onAgentRunStart` 单独登记执行；二者可按任意顺序到达，只有精确 key/SID/revision/run/epoch 合流后才能调用工具。外部 harness 在真实提交边界发布原生 execution phase，不在 prompt hook 中伪造开始或终态。钩子和工具政策通过已发布 RPC 访问实际服务 owner，不能依赖另一个 materialized 注册的闭包状态。

借用来源作为 participant 时也显式使用原生 `ChatType: group`，使当前入站及 canonical
bootstrap 采用群聊规则、排除私有 `MEMORY.md`。来源的 key/SID/revision、webchat 传输、
工具权限和精确执行绑定保持不变，不改写会话历史，也不自行铸造 memory
audience／owner 身份。讨论完成后的固定来源汇总仍是独立的私聊执行。

成员模型输入沿用原生运行时的准入。Team 和 Required 在工具执行处核对群聊入站、live participant 和当前策略 owner。直接向裸成员会话发送的输入可能进入模型，工具仍需通过这些检查。

工具执行重新核对来源身份、当前来源限制、成员固定模型与安全策略、live participant、精确 producer 及用途资格。准备后来源收紧 MCP、skills 或 webSearch 时，成员尚未应用相应限制则拒绝开始和 owner 恢复，须重新准备；不能只比较 `permissionMode`。用途资格绑定适配器实际执行策略和选中模型。

每个成员、每轮执行分别匹配 whole-run `executionSettled:true`，不会把同一助手上一轮或最新一轮的终态用于另一 run。公开回复只从原生交付路径产生，内部工具输出不会直接成为公开发言。Stop 先关闭 permit 与工具入口，再等待实际 dispatcher、CLI 和在途工具收束；迟到开始但缺少精确终态仍为 unknown。停止期间不得发来源汇总，也不以 ACK、idle 或最终文字补造完成。

受管 dispatch 已调用但尚未得到可定位的原生开始身份时，公开 SDK 不能证明该输入根本未准入。此时停止或失败保存 unknown，不发布已完成清理回执；模型尚未发出、dispatcher 已退出也不能替代该证据。只在根本未调用 dispatch 的准备拒绝中保留明确的未执行结论。

重新启用或 Gateway 重启只由当前已证明 owner 重验同一成员锚点、来源及已应用安全限制，以 generation CAS 恢复已经完成的精确绑定；这项元数据恢复不启动 CLI、不查询模型目录或发送模型输入。OwnerReady 仅表示业务守卫已就绪，不表示 RuntimeReady 或获得运行资格；裸群成员 key 仍缺少 live participant 和真实 producer，不能调用工具。显式准备与开始仍重新核对固定模型及 CLI 的用途资格。只有后续新的明确讨论请求取得新 epoch；旧 run 的持久退休记录不能重新领取权限。Team 的入站合流表每个注册最多保留 4096 个精确运行（含退休记录），满后拒绝新授权，不淘汰旧墓碑；Required 自身的运行围栏另有独立容量。
