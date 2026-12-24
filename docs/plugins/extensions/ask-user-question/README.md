# Ask User Question

`ask-user-question` 随应用交付，由宿主配置管理。插件注册 `ask_user_question`，持有问题、等待期限和实际响应。宿主在当前会话展示问答并通过原生 Gateway 提交回答。[插件清单](../../../../plugins/extensions/ask-user-question/openclaw.plugin.json)

## 工具与结果

一次调用可包含 1–8 道题，每题提供 2–4 个选项。只有答案必须一起提交时才使用多题。题目可允许多选，选项可要求补填内容，`allowOther` 默认允许填写其他答案。

默认启用超时，宿主将 Agent 运行参数中的等待分钟数投影到插件配置。`timeoutEnabled: false` 仅用于必须明确回答的情况。超时后，每题都配置了有效默认选项才统一采用默认值，否则返回未答结果。显式取消结束当前问答，运行状态继续由整轮执行回执决定。[运行参数](../../../features/execution/agent-runtime-settings.md#ask_user_question-的等待策略) · [工具实现与 schema](../../../../plugins/extensions/ask-user-question/index.ts)

`askUserQuestion.list` 提供原生待答列表，`askUserQuestion.resolve` 核对请求和精确问题来源后接收提交或取消。宿主从已认证的会话恢复待答界面。插件将题目快照与实际响应写入原生工具结果，历史可从原生保留的 JSON 内容恢复只读问答。[聊天历史投影](../../../architecture/15-chat-rendering.md) · [Chrome 侧栏回答](../../chrome-extensions/chrome-assistant/side-panel.md#原生结构化问答)

## 验证入口

宿主测试覆盖原生注册、题目校验、超时与来源检查。真实回答与恢复仍需在目标宿主、Gateway 和客户端中联测。[插件边界测试](../../../../src/main/plugins/extensions/askUserQuestionPlugin.test.ts)

[返回扩展索引](../README.md)
