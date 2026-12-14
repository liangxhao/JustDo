# 本地 OpenAI 完整替换复核

从 OpenClaw v2026.12.6 的来源记录对照 v2026.12.10
（`0f68edcaed4adacaf1ce2df4d887bf603949b664`）的 `extensions/openai` 与本地目录。
`plugins/extensions/openai/upstream-source.json` 按目标 tag 重新计算 40 个保留上游文件的
SHA-256，其中 12 个有变化。MIT 许可与第三方声明保持不变。独立锁仅保留
`ws@8.23.0`，继续排除上游 WebRTC、音频 worker 和 workspace 依赖。

| 领域 | 变更与决策 |
| --- | --- |
| 聊天、历史 | 跟随原生 replay policy 移除旧的运行上下文和历史系统更新开关，保留 Responses 合成工具结果、Completions 严格工具 ID。移除旧的服务端压缩开关。 |
| 服务等级 | 同步 provider policy 与流式请求对已声明等级的限制，保留显式服务等级优先。官方模型别名的限制不套用到自定义内网 URL。不启用账号发现。 |
| 注册与模型 | 保留内网 setup、manifest、空认证入口和 `video-openai` 注册。不引入上游账号修复、目录发现、GPT 专用 profile 和默认参数，模型级 API、地址仍优先。 |
| 图像与视频 | 上游移动了图像端点解析并调整订阅重试。本地保留独立 `image-openai` 配置映射与模型级地址解析，不引入聊天地址兜底或账号重试。视频协议未变。 |
| 语音与向量 | 上游新增指定型号使用官方 Responses 音频的分支，本地仍只提供显式 multipart 转录。合成已允许自定义模型和音色，不接入厂商指令路由。实时转录、实时语音和 embedding 保持原有独立配置。 |

## 完整替换后的裁剪

从五个预编译入口和原生调用的 `api.ts` 追踪本地引用。删除未使用的账号目录、设备码、令牌共享、用量查询和订阅图像响应模块，连同未被注册路径使用的令牌共享及订阅图像分支，移除独立依赖 `jose` 与 `zod`。图像请求复用已验证的模型级或提供商级地址。语音不接入账号认证、私有路由或音频 worker。

`api.ts` 仍导出登录和刷新函数，原生 `src/plugins/provider-openai-chatgpt-oauth.ts` 与本地 `realtime-voice-profile.native-probe.mjs` 依赖该公开接口。保留接口不改变本地注册和认证策略。

## 验证范围

- 对照目标 npm 包 `package.json`，本地 OpenAI 顶层 TypeScript 的 111 处 SDK 引用覆盖 44 个导出路径，均存在。新增 `wrapProviderPayloadHook` 已核对实际发布 JS 的命名导出。
- 在 Windows x64、Node 24.22.1 下用本 worktree 的 Vitest 运行
  `intranet-config.test.ts` 和 `native-extension-replacement.test.ts`，12 项通过。另用目标包的字符串 SDK 打包本地 policy，验证 Responses 和 Completions 回放策略、显式服务等级与自定义端点隔离。
- 将 `OPENCLAW_TEST_NATIVE_RUNTIME_DIR` 指向本次升级先前冻结的 Windows x64 运行时，运行当前源码的 `plugins/extensions/openai/tests`、`tests/openclaw/plugins/openai-native-composition.test.ts` 和 `tests/openclaw/runtime/native-extension-replacement.test.ts`，9 个文件 29 项通过，含本机 HTTP、WebSocket、语音对话及听写 profile。这轮检查未验证裁剪后重新冻结的文件、真实 Gateway 注册、实际内网服务、音频设备和企业代理。

## 相关原生传输接点

- 028 使用目标分区器的函数边界，避免正则表达式中的反引号破坏扫描。新版本的聊天快照继续保留原生准入条件和摘要模式，助手展示投影从当前事件取值。
- 029 从目标包重算生产端、候选模型、执行循环与终态函数的完整哈希，区分 019、028、031 共用函数的合法组合。模型来源取自本次候选的执行上下文。原生 `normalizeEmbeddedRunAttempt` 当前只返回 `complete` 或 `proceed`，删除原来处理该函数 `retry` 分支的接线。
- 053 保留受保护请求的释放、超时和新增的响应信号，检查点摘要分别标记原生冷请求和扩展请求。热摘要与空闲超时现在同属 attempt 模块，检查热摘要经原生 helper 传递的模型和请求锚点。
- 在独立内存副本串行应用 019、028、029、031、034、053，检查三个传输补丁的重叠目标并复验源文件，另对产出的 18 个 JS 文件执行 Node VM 语法检查。原生 provider 导出、导入图和异常路径的 9 项定向测试、分区器的 46 项测试以及元数据归属的 2 项测试通过。
- 补齐隔离目录中测试所需的 SDK 依赖后，使用目标原包和 `JUSTDO_EXECUTION_PRISTINE_DIR` 运行 `reasoning-completions-semantic.test.ts`，169 项通过。
- 将历史 `tool-call-recovery-transport.test.ts` 在临时目录对准目标 SDK 版本和本地策略路径，加载从目标原包应用 028、029 后的真实 SSE 传输，11 项通过。覆盖完整非法批次零派发、四次响应中三次纠错、终态证据缺失、合法工具调用及整数规整。
