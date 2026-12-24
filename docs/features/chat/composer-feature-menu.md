# 输入框功能菜单

消息输入框下方的“+”菜单依次平铺文件和文件夹、命令、技能及已准入的插件列表，标题只标识分组。
两种桌面输入框布局共用入口。命令参数和插件子项在同一个浮层内浏览，返回恢复来源条目的焦点。
`/goal` 在命令分组只展示一行。点该行加入 Goal 标签，其右侧操作按钮进入参数列表。

| 入口 | 目录及点选行为 |
| --- | --- |
| 文件和文件夹 | 打开现有选择器，确认后把所选文件加入附件草稿 |
| 命令 | 从原生 `commands.list` 读取当前助手和会话的斜杠命令，沿用可见性过滤、分组和进阶项。点选可填入命令或进入参数页，支持快捷提交的操作提供明确的「执行」。用 `/tools` 输出简要或详细的原生工具清单 |
| 技能 | 从同一目录识别 `source: skill` 的可调用技能。菜单单行展示 `/技能名` 和原生说明。点选生成 `/技能名` 标签，发送使用对应的原生斜杠命令 |
| 插件 | Swarm Workflow 直接选择模式，Agent Team 展开群组讨论和任务协作。插件拥有选项、准入和提交准备 |

助手处理消息时由运行时选择工具并应用当前会话的权限。
命令与技能分组适用于支持原生斜杠命令的 OpenClaw 输入框。目录暂不可用时，命令分组保留内置候选并显示读取状态，技能分组等待原生目录。选用外部执行运行时时，斜杠文本按普通消息提交。
草稿为空时，从「+」点选 `/compact` 直接执行。普通运行期间，斜杠命令不进入消息队列，附件按自身条件开放。

悬停输入框下方的上下文圆环可预览用量。点击圆环可打开用量面板，并通过「压缩上下文」对当前会话执行 `/compact`。
该按钮保留草稿、附件、引用和已选模式。运行中仍可查看用量，压缩按钮暂不可用。压缩进度与结果由聊天区展示。

命令说明和已知参数提示跟随界面语言。命令名、技能说明和实际提交值使用原生字段。
中文界面省略第三方命令只提供的英文说明。目录搜索匹配原文、译文、参数提示和别名。技能也可按原生显示名搜索。

### 命令与技能标签

菜单添加的标签显示在首行，正文继续由原生文本框编辑。点 `/goal` 生成浅蓝色同名标签，正文作为目标，
发送时以 `/goal start <目标>` 走原生提交。空目标不可提交，查看和管理 Goal 走独立的参数入口。
手输或粘贴 `/goal` 仍是普通可编辑文字，发送遵守原有运行时命令解释规则。

在输入框首位键入 `/` 后，按继续输入的内容筛选同一个命令目录。焦点保留在输入框，默认没有高亮项。
`/fork` 和 `/followup` 隐藏于命令菜单及输入建议。显式键入时仍按 OpenClaw 原生斜杠命令路由。
点击结果或用方向键选中后按回车，才把对应搜索文本替换为标签。关闭建议或直接发送时保留手输文本。
键盘选择走草稿流程，立即执行入口保留在“+”菜单。

标签只能整体删除。点击移除按钮、正文开头退格或把焦点移到标签后删除时保留正文。
全选删除或替换处理整份草稿。菜单选择按草稿键和助手、会话上下文保存，与正文分开。
选择新的模式替换旧标签，保留待发送正文和附件。提交准备核对选中项与正文的原快照，
已接受发送只清理仍匹配的原草稿。命令目录迟到的结果不会用于其他会话。

```mermaid
flowchart LR
  Native[当前 Native 注册证明] --> Host[通用 Browser Registry]
  Package[插件 Browser 注册模式] --> Host
  Host --> Modes[当前 epoch 的模式贡献]
  Modes --> Composer[useAppComposer]
  Builtin[附件] --> Menu[通用功能菜单]
  Composer --> Menu
  Menu --> Selection[按聊天保存的模式选择]
  Selection --> Token[通用原子标签]
  Selection --> Prepare[插件准备提示]
  Prepare -->|promptOnly| Chat[普通聊天]
  Prepare -->|结构化提交| Participant[宿主提交参与者]
```

## 接入契约

插件通过 `AppBrowserHost.registerMode` 声明 `AppComposerMode`，包含稳定 ID、翻译键、
图标和 `prepare`。可选 `order`、`group` 描述排序、父级图标和返回文案；
`selectionLabelKey`、`removeLabelKey`、`selectionCaret` 描述标签及选择后的输入焦点。

名称、说明和操作文案保留中英文翻译，宿主不按业务 ID 选择图标或排序。
贡献只在当前插件精确 epoch 有效，未知、关闭或未准入的插件不显示入口。

`useAppComposer` 将模式转为通用 `ComposerFeatureItem`，再与附件入口组装。
无需在 `CoworkPromptInput` 增加插件业务 import。旧版业务适配器及独立启用快照已由
Browser Registry 替代，Native/Main/Browser 准入流程见[应用插件宿主](../../plugins/sdk/app-plugin-runtime.md)。

展示顺序保留原版：Swarm Workflow、Agent Team；Team 二级项为群组讨论、任务协作。
父级按任一子项选中而高亮，子菜单不重复显示“插件”分组标题，返回文案由插件提供。
「+」与 `/` 搜索共用主题浮层。条目采用 32 像素单行布局，内置和插件条目的图标均由菜单统一渲染为 16 像素。较长的说明在同一行省略。
加号菜单的搜索框固定在列表上方，各组在同一个区域滚动。浮层按加号或输入框定位，贴近窗口边缘时调整方向和尺寸。
键盘焦点仅滚动候选列表。列表滚动和浮层定位各自处理，悬停背景即时更新。宿主样式不受后加载插件的 Tailwind utility 覆盖。
方向键左右进入/返回二级菜单，Escape 返回触发按钮；菜单路径只保存稳定 ID，
每次渲染读取当前注册项和回调。

## 状态与交互

`FeatureTextarea` 接收标签名称、图标和删除文案，统一处理正文、输入法与可访问性。
Team 标签保留 `Agent Team · 子项`，再次选相同模式建立新的选择快照；通过删除按钮
或光标位于正文开头时的退格取消选择。选择后恢复输入焦点，Workflow 将光标置于开头，Team 保留位置。
标签不写入正文或原生历史。

Team 与 Workflow 选择互斥，按聊天保留草稿；关闭插件清理自己的旧选择，保留正文、
附件和引用，不清理其他插件。即使关闭和重开被 React 合并，旧 epoch 的选择也失效。
重新启用不自动弹出菜单、重建旧选择或重放发送。菜单项消失后按现有规则转移焦点；
全部入口消失时关闭菜单。

### 异步准备与过期选择

取消、替换标签、切换聊天或关闭插件后，异步准备完成的旧发送必须再次核对选择、
草稿及 epoch。失败不清理正文，已接受发送只清理对应快照，不能删除后来的新选择。
模型准备前捕获模式，实际发送前重查，不能因插件撤回而把原插件请求降为普通消息。
通用显示过滤不能代替 Main/Gateway 的执行权限校验。

Agent Team 的模式把组织提示附在普通消息后，支持原生消息排队。未结束的 Goal、斜杠命令和完成反馈沿用普通轮次限制。Swarm Workflow 使用宿主的结构化提交。

附件不依赖插件状态，运行中允许排队时仍可添加。插件模式继续遵守输入框的运行和排队条件，
默认参数和执行准备归插件。

群聊指令省略 `organizerParticipates` 时沿用用户设置；选择模式不覆盖它。
Team 与 Workflow 的目标和上下文明确时优先发起所选工具；存在实质歧义或缺失必要
上下文时先读取和分析，再回到发起。选择不增加执行权限，准备不等于创建成功，
正式执行、来源身份、停止与接纳回执按各插件契约核验。

## 回归验证

定向测试覆盖菜单顺序、子项、父级选择、标签和删除文案、两种输入框焦点、退格、
跨聊天快照及 epoch 失效；同时覆盖工作区入口归属、插件关闭和旧异步操作。

`node plugins/extensions/agent-team/scripts/test/verify-paired-ui-parity.mjs` 使用隔离 Chromium、真实 Core 菜单和
侧栏以及独立构建的两插件 Browser/CSS，对照固定的改造前菜单工厂，检查实际样式、
子菜单、标签、右侧 Team Tab、Portal 设置弹窗及关闭撤回。探针不启动 Gateway、
不读取用户数据，也不代表完整产品 UI 或真实模型业务验收。

## 实现核对入口

[菜单](../../../src/renderer/features/cowork/components/composer/ComposerFeatureMenu.tsx)、
[原生命令与技能目录](../../../src/renderer/features/cowork/components/composer/useComposerCatalogFeatures.tsx)、
[模式组装与选择](../../../src/renderer/features/plugins/app/useAppComposer.tsx)、
[输入框](../../../src/renderer/features/cowork/components/composer/CoworkPromptInput.tsx)、
[Team 模式](../../../plugins/extensions/agent-team/app/browser/index.tsx)、
[Workflow 模式](../../../plugins/extensions/swarm-workflow/app/browser/index.tsx)。
