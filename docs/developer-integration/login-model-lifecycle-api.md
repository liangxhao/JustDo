# 登录模块接入：内置模型生命周期

登录 SDK 通过 `LoginService` 提交身份和凭据。Main 负责发布请求头值、换取模型凭据、刷新内置目录、
恢复默认模型、同步 Gateway 和通知 Renderer。

产品已提供 [登录 SDK 接入模板](../features/account/login-sdk-template.md)：首页账号入口、
`LoginService`、凭据文件写入和显式账号 IPC 均已实现。后续 SDK 应通过
`src/main/core/app/auth/loginSdkAdapter.ts` 接入，复用模板的提交顺序、重试和账号隔离。
默认 SDK 适配器不可用，手工导入登录文件的原有启动恢复流程仍可使用。
未登录点击头像直接调用 SDK 登录入口，不先展开产品账号菜单；失败后才显示单行提示。
登录成功后头像显示用户名首字符的圆形徽标，点击徽标打开账号菜单；真实 SDK 只需接入既有适配器。

## 1. 已有接口

下列 Main 内部入口供已完成凭据提交的可信调用方使用。实现位于 [application.ts](../../src/main/application.ts)。

```ts
export declare const refreshAfterLogin: () => Promise<void>;
export declare const refreshAfterLogout: () => Promise<void>;
```

| 接口                         | 调用时机                            | 内部处理                                                                                                         |
| ---------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `await refreshAfterLogin()`  | 登录凭据写入完成、Main 已确认登录后 | 刷新请求头缓存，恢复换证，读取登录文件并获取模型凭据，刷新内置目录并通知界面，等待 Gateway 同步，再启动活动上报 |
| `await refreshAfterLogout()` | Main 已清理本地登录凭据后           | 停止活动上报，刷新请求头缓存，中止旧换证并清除活动模型凭据，移除本地内置提供商并通知界面，等待 Gateway 清理受管认证配置 |

这是 **Main 内部函数接口**，不是 HTTP、Gateway RPC 或现有 Renderer IPC。接口不接收 token，
不返回模型列表。现有登录 UI 使用 `window.electron.auth` 的 `login()`、`logout()`、`retrySync()`、
`getState()` 和 `onStateChanged()`，对应 `src/shared/app/auth.ts` 中的 `AuthApi`。
SDK 使用 `LoginService` 的现有流程，Renderer 通过账号 IPC 获取结果。

`application.ts` 的 `getLoginService()` 装配登录服务。SDK 接入只需实现 `createLoginSdkAdapter()` 所用的认证提供方，
沿用现有持久化和调用顺序。以下节选与凭据发布、模型同步有关的回调。

```ts
new LoginService({
  store: new LoginUserInfoStore(resolveOutboundHeaderUserInfoPath()),
  adapter: createLoginSdkAdapter({ getParentWindow: () => mainWindow }),
  onLoginCommitted: finishLoginSync,
  onLogoutCommitted: refreshAfterLogout,
  waitForLogoutCatalog: () => getBuiltinModelAuth().lifecycle.waitForLogoutCatalog(),
  publishCommittedHeaders: (values, options) =>
    publishOutboundHeaderUserInfoCache(values, undefined, options),
  // 其余回调见 getLoginService()。
  onStateChanged: notifyAccountView,
});
```

上例 `notifyAccountView` 指 `AuthIpc.StateChanged` 通知。`LoginService` 原子提交已验证的凭据，再用提交结果发布请求头值并等待 `finishLoginSync()`。
退出先清文件，撤销动作立即开始，Gateway 同步另由 `syncStatus` 跟踪。
SDK 返回经验证的身份和凭据，由上述服务完成持久化和回调。

不要直接调用底层 `BuiltinModelLifecycle.refreshAfterLogin()` 或只修改 `builtin_models.enabled`：
这会绕过换证、退出挂起保护和请求头缓存更新。无需额外调用 `updateOutboundHeaderUserInfoCache()`。

## 2. 登录模块必须准备的数据与配置

登录文件使用 `resolveOutboundHeaderUserInfoPath()`（来自
`src/main/core/network/outboundHeaderPolicyConfig.ts`）解析路径，格式为
`<app.getPath('appData')>/<productName>/<directoryName>/<userInfoFileName>`。
目录名与文件名由 `src/config/loginStorage.ts` 分别配置，实际名称以构建配置为准；
不要硬编码子目录、文件名、产品名或 Windows 用户目录。
隔离开发 userData 不改变此登录文件路径。

模型认证必需字段如下，示例均为占位值：

```json
{
  "mtoken": "<login-service-issued-mtoken>",
  "X-User-Account": "<authenticated-account-id>"
}
```

`mtoken` 与账号必须来自同一次可信登录。其他工具需要的 Cookie 字段仍由登录模块写入同一文件。
只写 Cookie 不足以启用内置模型；不需要把模型 JWT 写回该文件。Main 会自行换取、校验及续期 JWT。
不要将登录文件、接口请求体或凭据对象写入日志。

接入前配置：

- `src/config/builtinModelAuth.ts`：填写完整 `tokenExchangeUrl`，并设置与签发服务一致的
  `maxJwtLifetimeSeconds`。仓库换证地址留空，生命周期上限为 10800 秒；未填写换证地址时，即使调用登录入口也不会启用内置模型。
- `src/config/builtinModels.ts`：确认 `enabled` 和模型服务 `baseUrl`。
- 正式登录验证使用 JWT 模式。未打包开发的 API key 模式是独立调试通道，不能据此验证“未登录列表为空”。

换证请求为 `POST` JSON `{ mtoken, deviceId }`；`deviceId` 只使用当前有效网卡 MAC（去冒号、转大写）。Main 公共模块 [`src/main/core/network/macAddress.ts`](../../src/main/core/network/macAddress.ts) 导出 `getMacAddress(): string`，登录模块与模型换证应共同调用，不能在 Renderer 或 `src/shared` 中直接读取系统网卡。无有效 MAC 或查询失败时函数抛错，调用方应处理失败；不回退 UUID，不保存设备 ID 文件。
响应包含 `access_token`、`token_type: "Bearer"`、整数 `expires_in`，可选 `uid` 必须匹配登录账号。
JWT 的 `aud` 必须为字符串 `justdo-litellm`，kid 可选。模型请求使用真实 JWT Bearer；换证日志提供脱敏的失败阶段、原因和 HTTP 状态。
JWT claims、期限和部署约定见[认证设计](../features/account/authentication-builtin-model-lifecycle.md)
及[客户端部署](../../deploy/client/README.md)。修改编入 Main 的配置后需要重启开发进程或重新打包。

## 3. 调用顺序与账号切换

```text
登录 → 校验并原子提交凭据 → 发布已提交的请求头值 → finishLoginSync()
运行中退出/会话过期 → 清理凭据 → refreshAfterLogout() → SDK 会话清理
切换账号 → 撤销旧账号并确认目录清理 → 提交新账号 → 发布请求头值并同步模型
```

显式退出不能仅清 Redux、关闭登录窗口或通知界面。必须清理文件，否则重启后仍可能重新读取旧登录状态。
账号切换必须先完成退出清理，以免把上一账号的缓存目录带到新账号。文件持久化失败时不调用登录入口。

`LoginService` 串行提交账号变更，并用代次和取消信号丢弃迟到的 SDK 结果。模型凭据协调器独立处理换证代次。
调用 Main 内部生命周期入口的其他可信模块应在自行保证文件提交顺序后 `await` 对应入口。

登录凭据可提供 `mtokenExpiresAt`。`LoginService` 按该期限或身份服务确认的 SDK 失效结果清理当前会话，
并提示重新登录。模型换证失败独立报告，单次网络错误或模型服务拒绝不能作为 SDK 会话已过期的依据。
启动时发现已到期的凭据会先清理文件，后续服务从清理后的状态初始化。
见 [mtoken 到期时间](../features/account/login-sdk-template.md#mtoken-到期时间)和[账号租约提交](outbound-header-user-info-refresh-api.md#sdk-续期应使用现有账号租约)。

## 4. 刷新与模型回退规则

- 未登录或无有效模型凭据：内置模型列表为空；自定义提供商配置保留。
- 已登录启动：Main 自动尝试换证和目录刷新；登录模块不需重复启动另一个模型轮询器。
- 登录成功：入口强制刷新目录；设置页手动刷新走现有 `window.electron.builtinModels.refresh()`，
  该接口不能代替登录；内置提供商已被移除时直接返回，不创建登录授权。
- 登录文件变化及凭据续期：现有监控器处理，凭据变化时可能重新同步目录。
- 运行中的长任务由 Runtime Services 在每次模型请求前重新解析本次登录绑定的 exec SecretRef，
  同步替换 Bearer 与 JWT 请求头。正常换证不重放任务；退出或重新登录撤销旧绑定，旧任务不会借用新账号或同账号的新登录凭据。
- 成功刷新发现原内置默认模型下架或禁用：选取配置列表中第一个已启用且具备请求配置的模型，
  保存默认值，并修复失效的会话选择；仍有效的用户选择保留。
- 目录网络请求失败而凭据仍有效：保留最近成功目录，不把请求失败视为下架。
  没有缓存时列表可以为空；成功返回空目录则按真实空目录处理。
- 没有任何可用替代模型：不制造虚假选择，界面显示无可用模型提示。
- 退出登录：内置模型入口和凭据被清理；不承诺强制终止已经发出的远端推理请求。

Cookie 单独续期且模型登录身份未变化时，可只调用
[受账号租约保护的凭据提交入口](outbound-header-user-info-refresh-api.md#sdk-续期应使用现有账号租约)，无需触发完整登录流程。
`LoginService.updateCredentials()` 会按是否改变 mtoken 选择模型认证刷新或仅刷新请求头；
底层缓存刷新函数不负责验证账号、写文件或安排续期。

## 5. 返回、失败与重试

两个接口都是 `Promise<void>`，**resolve 不等于认证成功、目录非空或 Gateway 已健康**：

| 情况                                      | 当前行为                                             | 登录模块的处理                                                 |
| ----------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------- |
| 登录文件缺字段、换证地址为空              | 按无模型凭据处理，清理内置入口；可能正常 resolve     | 检查接入前置条件；不可据此显示“模型连接成功”                   |
| 换证失败                                  | 需要用户处理的换证错误会 reject；其它失败安排后台重试，无可用凭据时清理内置入口 | 保留身份服务实际登录结果，单独展示模型认证状态 |
| 目录请求失败                              | 内部记录错误并保留缓存，仍执行配置同步；可能 resolve | 允许已登录状态，使用既有手动刷新重试                           |
| Gateway 配置写入/同步失败                 | 登录刷新安排后台重试，退出清理失败可 reject；已提交的凭据或配置修改保留 | 按同步状态提示并重试对应流程 |
| 配置已写入，但 Gateway 健康检查或重启失败 | 内部记录告警，可能 resolve                           | 根据运行时状态展示不可用，不能只看本函数返回                   |

身份登录成功与模型服务就绪是两个状态。退出入口报错也不能把产品登录状态恢复为已登录；
应保留退出结果、报告模型运行时清理未完成，并重试清理。重复调用当前身份对应的入口是允许的，
但登录入口会重新刷新目录，不应高频调用。

## 6. 接入验收

使用合成凭据和测试账号，至少验证：

1. 无登录文件启动：内置列表为空，自定义模型仍在。
2. 登录写入后调用一次入口：内置目录落盘后即显示。Gateway 应用配置后，聊天模型菜单重新读取模型可用性和能力。
3. 已登录重启：恢复目录；旧模型下架时默认值、按钮和实际会话一致回退。
4. 手动刷新时服务暂时断网：保留原目录与有效选择；恢复后刷新正常。
5. 退出：本地目录清理后即移除内置模型，即使 Gateway 同步仍在进行。后台请求迟到和软件重启均不恢复旧账号。
6. A 退出后登录 B：A 的迟到响应和缓存不会成为 B 的目录。
7. 换证拒绝、空目录、Gateway 不健康：登录状态与模型就绪状态分开展示。
8. 登录会话确认失效：匹配当前租约时清理凭据并显示重新登录入口；旧租约失效事件不能清理新登录。

相关自动测试位于 `src/main/providers/` 的 `builtinModelAuthCoordinator.test.ts`、
`builtinModelTokenExchange.test.ts`、`builtinModelCredentialMonitor.test.ts`、
`builtinModelLifecycle.test.ts`、`builtinModelProvider.test.ts`。

这两个生命周期接口自身不实现登录页、身份服务登录/注销、凭据持久化或远端 token 撤销。
产品模板负责持久化、本地账号流程和 Cookie 续期调度。真实 SDK 适配器提供弹窗、身份验证、远端会话与续期请求。
