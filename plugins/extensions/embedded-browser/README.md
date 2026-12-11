# Embedded Browser

本包注册 `browser` 工具及其技能，连接宿主提供的内置浏览器和 Chrome。工具和技能来源见包内 `openclaw.plugin.json`、`index.ts` 与 `skills/`。

桌面窗口、真实页面、profile、文件选择和用户授权由兼容宿主提供，本包不包含桌面浏览器实现。迁仓时必须提供原有公开运行时和受信调用上下文，不得从模型参数或页面 URL 推断目标权限。工具完成或页面关闭不替代整轮执行结算。
