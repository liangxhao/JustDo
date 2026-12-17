# 网页搜索与获取

从「插件 → 扩展 → 系统内置」点击「网页搜索与获取」卡片上的齿轮，打开该扩展的配置窗口。首次使用时，扩展开关为开启，网页获取默认为「本机直接获取」，网页搜索默认为「停用」。两项独立设置。关闭扩展开关会同时停用两个网页工具，保留各自的提供方、服务地址和密钥。停用期间可直接保存配置，无需重连。重新开启后，工具按保存的提供方配置恢复。

## 本机直接获取

`web_fetch` 通过 DeepSeek Harness 官方 `dsh-web-fetch-http` 读取 HTTP(S) 的 HTML 和文本响应，无需逐次确认。匿名 GET 请求沿用应用代理设置，可在有限次数内跟随同源重定向。请求无需 API Key，也不会携带网页服务密钥、浏览器 Cookie 或出站自定义请求头。需要登录或 JavaScript 渲染的页面可由浏览器打开。[官方 HTTP 获取插件](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/web/web-fetch-http/README.zh.md)

## DeepSeek 兼容服务

搜索和获取均可选择「DeepSeek 兼容服务」。填入部署方提供的完整 HTTP(S) 操作端点，以及服务要求的 API Key。密钥经系统安全存储加密，并绑定对应操作与端点。设置页仅显示是否已保存密钥。留空保留同一端点的密钥，也可勾选移除。停用、切回本机获取或更改端点会清除该操作的旧密钥。配置搜索后提供 `web_search`，启用网页获取后提供 `web_fetch`。

| 操作 | 请求 | 响应 |
| --- | --- | --- |
| 搜索 | `POST`，JSON 包含 `query`、`count` 及 `need_content: false` | `results` 数组，条目包含 `url`、`title`、`snippet`，可选 `summary` 和 `date` |
| 获取 | `POST`，JSON 包含 `url` | `content` 字符串，表示页面正文 |

Host 复用 DeepSeek Harness 的 `dsh-web` 提供方注册表和 `dsh-tool-web`。兼容服务请求仅发往对应操作保存的端点，使用绑定的 Bearer 密钥及匹配的出站请求头。兼容服务的重定向会失败。兼容获取服务收到的网页地址不包含片段。停用的操作不会发布相应工具。

兼容服务可接入内网部署，由部署方决定服务能够访问哪些网页。

`node --test tests/plugins/host/web-search.mjs` 使用本机 HTTP 服务验证工具装配、官方获取、兼容服务的凭据作用域、重定向和响应上限。桌面验收覆盖在一次对话中完成无需密钥的本机获取、分别保存搜索与获取设置，以及通过卡片开关停用和恢复网页工具。
