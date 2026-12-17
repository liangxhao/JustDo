# Windows 电脑操控

「插件 → 扩展 → 系统内置」下「自动电脑操作」卡片的齿轮会打开该扩展的配置窗口。配置窗口、卡片上的快捷开关和「设置 → 自动电脑操作」共用同一设置，默认关闭，切换时自动保存。空闲时切换会重连主会话并关闭临时侧聊和终端。插件卡片同时显示当前会话是否已加载该能力。

主会话通过 DeepSeek Harness 官方 `@deepseek-ai/dsh-computer-use` 注册能力，由 `@deepseek-ai/dsh-cua` 和 `@deepseek-ai/dsh-cua-windows` 提供 `cua`。工具可选择应用窗口、读取无障碍树、截图、点击、滚动、输入文字和按键。无需工作目录。截图需使用支持图片输入的工具模型。Windows x64 安装包包含运行所需的官方程序。

启用电脑操控后，官方 `@deepseek-ai/dsh-cua-animations` 为目标窗口描边，并在指针操作时显示虚拟鼠标及点击反馈。提示层允许鼠标穿透。关闭系统动画时，指针和描边仍以静态样式显示。轮次结束时释放该轮的提示层。[官方动画组件说明](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua-animations/README.zh.md)

安装版随附原生动画程序。源码版可用 .NET 10 SDK 运行 `npm run setup:computer-animations`。脚本沿用官方构建和锁定还原，并将 `System.Text.Json` 固定在包含安全修复的版本。执行 `npm ci` 后需重新准备动画程序。准备前仍可操控电脑。[Microsoft 安全公告 CVE-2026-128145](https://github.com/advisories/GHSA-jhxf-6qff-p2jg) · [CVE-2026-136570](https://github.com/advisories/GHSA-mr7c-36pq-2g89)

## 操作流程

1. 在主对话中指定要操作的 Windows 应用及任务。助手可先列出应用，再使用官方组件返回的标识选择目标。每次工具调用前，核对方法和参数，再决定是否允许本次调用。已选定应用或观察过目标窗口时，审批也显示应用名和最近观察的窗口标题。
2. 官方组件首次选择目标应用时会另外显示应用授权卡片。「允许本会话」可让组件在需要时启动该应用，并使用其窗口观察、截图和操作。拒绝后，应用选择无法继续。后续调用仍需逐次确认。
3. 无障碍树和工具参数随会话保留。截图作为当前窗口的图片附件保存在 Harness 会话中，并发送给模型。发起操作前可先关闭敏感内容。
4. 需要中断时停止对话。已发出的输入仍可能在目标应用中完成。结果不确定时，先在应用里核对处理状态。

## 边界与验证

应用授权保留在当前 Host 的会话中，重连后需要重新授权。DeepDesk 将自身窗口排除在操控范围之外。应用只注册结构化工具，并关闭显式系统键鼠输入请求。官方 Windows 组件仍会在目标窗口中使用系统输入完成文字输入、粘贴和滚动。粘贴会更新系统剪贴板。组件通过窗口状态或截图建立坐标与元素引用，窗口变化后可能要求重新观察。受保护窗口及特定应用控件的可用性取决于 Windows 和目标应用。[官方 Windows 电脑操控文档](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/cua-windows/README.md)

桌面验收在隔离数据目录中检查工具启停、读取官方助手能力、拒绝工具调用和应用授权、自身窗口排除，以及停止时清除待审批请求。真实应用的窗口捕获、无障碍读取和输入效果需要在部署环境验证。
