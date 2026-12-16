import { agentExecutionTranslations } from '../../shared/agents/agentExecutionTranslations';
import { appPluginTranslations } from '../../shared/plugins/app/appPluginTranslations';
/**
 * Lightweight i18n module for the Electron main process.
 *
 * Mirrors the renderer's i18nService pattern but runs in Node (no DOM/window).
 * Keeps only the small subset of keys needed by main-process code.
 *
 * Usage:
 *   import { t, setLanguage } from './i18n';
 *   setLanguage('en');
 *   const label = t('trayStartConversation'); // "Start Conversation"
 */
import { PRODUCT_NAME } from '../../shared/productMetadata';
import { browserTranslations } from './translations/browserTranslations';
import { startupWindowTranslations } from './window/startupWindowTranslations';

export type LanguageType = 'zh' | 'en';

const translations: Record<LanguageType, Record<string, string>> = {
  zh: {
    ...agentExecutionTranslations.zh,
    coworkReservedSession: '此会话仅用于内部存储，无法作为聊天打开。',
    terminalWelcome: `欢迎使用 ${PRODUCT_NAME}。`,
    coworkSessionPermissionRunActive: '会话仍在运行，请稍后更改权限。',
    ...startupWindowTranslations.zh,
    runtimeNodeUnavailable: '运行时尚未准备就绪，请重新准备或修复应用。',
    startupEngineMemoryAllocationFailed: 'AI 引擎启动时无法分配内存。请关闭占用内存较多的应用，然后重新打开本应用。',
    enginePreparationPending: 'AI 引擎正在启动，暂时无法发送。请在就绪后重新发送，草稿已保留。',
    enginePreparationFailed: 'AI 引擎未能完成启动准备，请查看原因或重试。',
    enginePreparationShuttingDown: '应用在准备 AI 引擎时开始退出。',
    enginePreparationInitializationUnavailable: '应用初始化失败，无法继续准备 AI 引擎。请查看启动错误，处理后重新打开应用。',
    enginePreparationSuperseded: '新的启动请求已接管 AI 引擎准备。',
    enginePreparationLifecycleChanged: '准备期间 AI 引擎已切换运行实例。',
    enginePreparationStopped: 'AI 引擎当前未运行。请查看标题栏中的引擎状态。若显示启动失败，点击“查看原因”。',
    enginePreparationStillStarting: 'AI 引擎正在启动或重启。',
    enginePreparationUnconfirmed: 'AI 引擎未返回就绪响应。',
    gatewayShutdownUnconfirmed: '引擎未能正常关闭，请退出并重新启动应用。',
    gatewayStartupUnconfirmed: 'AI 引擎未能在时限内完成启动，请查看引擎状态与启动原因。',
    legacyWorkspaceSetupCleanupFailed: '无法清理工作区的历史初始化文件：{path}。请检查该路径及文件权限后重试。',
    externalAgentModel: '模型',
    externalAgentNewSession: '新对话',
    externalAgentImageSession: '图片对话',
    externalAgentAllowOnce: '允许一次',
    externalAgentReject: '拒绝',
    externalAgentToolPermission: '工具权限',
    appServerAllowApp: '始终允许此 App',
    appServerAllowAppDescription: '持久授予此 App 当前申请的权限，后续匹配调用将使用该授权。可在 App 权限设置中管理。',
    appServerImageModelUnsupported: '当前模型未声明图片输入能力，请选择支持图片的模型后重试。',
    appServerImageModelChanged: '图片准备期间会话或模型发生变化，本次消息尚未发送，请重新确认模型后重试。',
    externalAgentTool: '工具',
    externalAgentTaskCancelled: '任务已取消。',
    localSpeechModelServerNotConfigured: '尚未配置内网语音模型服务，请联系管理员配置后再安装模型。',
    localSpeechModelRangeIgnored: '模型服务未按请求返回文件分段，请联系管理员检查分段下载支持。',
    localSpeechModelRangeInvalid: '模型服务返回的文件分段与请求不符，请联系管理员检查模型服务。',
    coworkBranchCreationPending:
      '该副本或分支尚未完成创建。请在会话列表中检查或删除，暂时无法继续发送。',
    sessionWorkspaceChanged: '会话工作目录已发生变化，请核对后重新发送。草稿已保留。',
    sessionWorkspacePluginConflict: '所选目录与此会话的插件绑定冲突，无法更改工作目录。',
    ...appPluginTranslations.zh,
    computerOverlayActive: '正在操作电脑',
    computerOverlayWaiting: '电脑操作待续',
    windowMinimize: '最小化',
    windowMaximize: '最大化',
    windowRestore: '还原',
    windowClose: '关闭',
    coworkInitialDispatchUnavailable: '当前聊天窗口已失效，无法提交首条消息。',
    coworkInitialDispatchInvalid: '首条消息的提交身份无效。',
    coworkInitialDispatchUncertain: '首条消息的提交结果尚未确认，正在恢复原生状态。',
    coworkInitialDispatchFailed: '无法提交首条消息。',
    windowsSandboxSystemDriveInvalid: 'Windows 系统盘路径无效。',
    windowsSandboxPrepResultInvalid: '系统盘准备程序未返回有效结果。',
    windowsSandboxPrepExitCodeMissing: '提权后的系统盘准备程序未返回退出码。',
    windowsSandboxPrepHashReadFailed: '提权后无法读取沙盒准备工具以验证完整性。',
    windowsSandboxPrepHashMismatch: '提权后检测到沙盒准备工具的文件校验值不匹配。',
    windowsSandboxPrepSignatureReadFailed: '提权后无法验证沙盒准备工具的数字签名。',
    windowsSandboxPrepSignatureInvalid: '提权后检测到沙盒准备工具的数字签名无效。',
    windowsSandboxPrepSignerMismatch: '提权后检测到沙盒准备工具的签名证书不匹配。',
    windowsSandboxPrepHelperLaunchFailed: '提权后无法启动沙盒准备工具。',
    windowsSandboxPrepHelperFailed: '沙盒准备工具执行失败（退出码 {code}）。',
    windowsSandboxPrepUacCancelled: '已取消 Windows 权限确认，系统盘准备未执行。',
    windowsSandboxPrepFailed: '系统盘准备失败：{detail}',
    windowsSandboxPrepMetadataUnavailable:
      '准备工具已完成，但沙盒仍无法读取系统盘目录属性。请刷新沙盒状态重新检查。',
    worktreeSelectionInvalid: 'Worktree 选择无效。',
    nativeBoundSessionCopyUnavailable: '此会话暂不支持复制或创建分支。',
    nativeBoundSessionDeleteIndividually: '请逐个删除所选会话，以便确认删除结果。',
    nativeBoundSessionUnavailable: '此会话不可用，或工作目录已变更。',
    nativeBoundSessionPermissionIdentityChanged: '同步权限时无法确认原会话。',
    worktreeSharedWorkspaceDeleteBlocked:
      '其他会话仍在使用这个 Worktree，请先删除这些会话后再移除其所属会话。',
    worktreeCreateUnavailable: 'Worktree 创建服务暂不可用。',
    worktreeCreateUnconfirmed: '未能确认 Worktree 创建结果，请检查设置中的 Worktree 列表。',
    worktreeRepositoryNoCommits:
      '所选目录的 Git 仓库还没有提交。请创建首次提交、选择已有提交的 Git 仓库，或取消勾选 Worktree 后再发送。',
    worktreeInitialCommitAlreadyExists: '项目已有首次提交。请重新发送以使用现有提交。',
    worktreeInitialCommitChanged: '项目或文件列表已变更。请重新发送以获取最新状态。',
    worktreeInitialCommitInvalidSelection: '选择的文件无效，请重新选择。',
    worktreeInitialCommitUnavailable: '暂时无法读取项目的 Git 文件列表。请检查项目目录后重试。',
    worktreeInitialCommitFailed: '无法创建初始提交。请检查项目目录和 Git 设置后重试。',
    worktreeInitialCommitUnconfirmed: '无法确认初始提交是否成功。请关闭弹窗，检查项目后再发送。',
    worktreeInitialCommitIndexRestoreFailed: 'Git 暂存状态未能恢复。请检查项目后再发送。',
    worktreeCleanupUnconfirmed:
      '上次 Worktree 清理结果尚未确认。再次检查只会查询原任务，不会重新提交清理。',
    worktreeCleanupUnavailable: '引擎尚未就绪，暂时无法清理 Worktree。',
    worktreeCleanupFailed: 'Worktree 清理未能完成。',
    worktreeIdentityMissing: '无法确认待清理的 Worktree 会话。',
    worktreeCancellationRetained:
      '取消任务后的工作目录未能清理，已保留会话入口。请在设置中检查 Worktree。',
    nativeVideoUrlInvalid:
      '视频服务地址无效，请使用不含登录信息、查询参数或片段的 HTTP 或 HTTPS 地址。',
    nativeVideoLegacyUnsupported:
      '请在设置的视频模型页面配置视频服务，此入口不支持直接写入 OpenAI 视频配置。',
    nativeVideoConfigurationInvalid: '视频模型配置无效，请检查服务商、模型、服务地址和 API Key。',
    embeddingModelConfigurationInvalid: '向量模型配置无效，请检查供应商、模型和服务地址。',
    modelProviderCredentialsPreparationFailed: '无法准备模型供应商凭据。',
    legacyPluginPromptPermissionInvalid:
      'plugins.entries.{pluginId}.hooks 中的提示词权限值无效或冲突，请修正后再同步 OpenClaw 配置。',
    legacyPluginPromptPermissionIncluded:
      'plugins.entries.{pluginId}.hooks 的旧提示词权限由多份配置提供。请在配置源中将其迁移为 allowPromptModification，保留原权限值。',
    decisionModelConfigurationInvalid:
      '决策模型配置未能生效，请检查供应商 URL、API Key、默认模型及凭据文件访问权限。',
    extensionCredentialStoreUnavailable: '无法读取本地扩展凭据文件，请检查文件内容和访问权限。',
    extensionPackageRecoveryFailed: '此外，运行环境恢复未完成。',
    extensionInstallSavedRecoveryFailed: '插件已安装，但运行环境恢复失败。',
    extensionAppCodeApprovalFailed: '插件已安装，但应用代码校验与信任登记未完成，扩展暂不可用。',
    extensionAppCodeIdentityMismatch: '已安装扩展的目录、身份或代码内容与本次安装不一致，已停止信任登记。',
    extensionAppCodeTrustUnavailable: '无法写入应用扩展的代码信任记录，请检查应用数据目录的访问权限并联系管理员。',
    extensionInstallRecoveryPending: '插件已安装。AI 引擎尚未就绪。',
    extensionRemovalRecoveryPending: '插件已卸载。AI 引擎尚未就绪。',
    extensionRemovalSavedRecoveryFailed: '插件已卸载，但 AI 引擎未能恢复就绪。',
    extensionRemovalRuntimeApplyFailed: '插件已卸载，但插件服务未报告运行配置已应用。',
    mcpProbeStdioStartFailed: '无法启动本地 MCP 服务。',
    mcpProbeStdioClosed: '本地 MCP 服务的连接已关闭。',
    mcpProbeStdioInvalidMessage: '本地 MCP 服务返回了无效消息。',
    mcpProbeStdioRetirementUnconfirmed: '无法确认本地 MCP 服务及其子进程已退出。',
    extensionNativeMcpDataSyncFailed: '扩展变更已保存，但关联服务的受管数据配置未能生效。',
    extensionNativeMcpRemovalPreparationFailed: '暂时无法停用扩展的后台服务，卸载尚未开始。',
    extensionNativeMcpUpdatePreparationFailed: '暂时无法停用扩展的后台服务，更新尚未开始。',
    extensionNativeMcpDisablePreparationFailed: '暂时无法暂停扩展的后台服务，关闭尚未开始。',
    extensionNativeMcpServiceRestoreFailed: '扩展的后台服务未能恢复。',
    extensionOnlineUpdateRequiresRestart: '扩展的运行状态需要在引擎重启后才能完成同步。',
    extensionOnlineUpdatePolicyPending: '扩展的出站请求头策略无法在线完成同步，后台服务暂未恢复。',
    extensionRemovalAllowlistCleanupFailed: '插件已卸载，但允许加载列表未能清理。',
    extensionRemovalConfirmationFailed: '未能读取卸载后的运行状态，服务没有返回具体原因。',
    extensionUninstallReceiptInvalid: '插件服务返回的卸载响应不完整。',
    extensionCommandTimedOutUnconfirmed: '等待插件命令完成时超时。',
    extensionInstallMutationUnavailable: '安装尚未开始：未能取得插件文件变更保护。请等待当前插件操作完成后重试。',
    extensionFollowupFailureReasonUnavailable: '服务没有返回后续步骤失败的具体原因。',
    extensionLockProcessUnavailable: '结束该占用进程的操作已失效。',
    extensionDirectoryInUse: '扩展目录中的文件正在被使用。',
    extensionFileLockPreviousFailure: '刚才的操作因文件占用未能完成。可以重新提交。',
    extensionLockProcessEndFailed: '自动结束进程未完成。请关闭正在使用该扩展文件的程序，再重试插件操作。',
    extensionRemovalCommandCleanupFailed: '插件已卸载，但卸载命令未能正常结束。',
    extensionDataInspectionFailed: '无法读取插件数据大小。',
    extensionDataRemovalUnavailable: '当前无法安全清理插件数据，尚未开始卸载。请保留数据后卸载，或先检查数据目录。',
    extensionDataRemovalFailed: '插件已卸载，但插件数据未能全部清理。',
    networkPolicyInspectionFailed: '{location}中的网络策略校验失败：{reason}',
    networkPolicySource: '安装源',
    networkPolicyPreparedSource: '准备后的安装副本',
    networkPolicyInstalled: '已安装的扩展目录',
    networkPolicyFileInvalid: '{file}（{check}）：{reason}',
    networkPolicyFileBeforeOpen: '打开文件前检查',
    networkPolicyFileOpened: '打开文件后检查',
    networkPolicyFilePathRecheck: '文件路径复核',
    networkPolicyFileContent: '读取文件内容',
    networkPolicyFileSymbolicLink: '该文件是符号链接，不允许使用。',
    networkPolicyFileNotRegular: '该路径不是普通文件，可能是目录或其他文件类型。',
    networkPolicyFileTooLarge: '实际大小为 {bytes} 字节，超过 {limit} 字节（64 KiB）的上限。',
    networkPolicyFileIdentityMismatch: '文件标识与前一次检查不一致，无法确认读取的是同一个文件。',
    networkPolicyFileOutsideRoot: '文件的实际位置不在扩展根目录内。',
    networkPolicyInspectionReasonUnavailable: '未取得具体失败原因。',
    networkPolicyManifestJsonInvalid: '{file} 必须是有效的 JSON 文件。',
    networkPolicyManifestShapeInvalid: '策略文件必须包含 schemaVersion: 1 和 groups 数组。',
    networkPolicyGroupShapeInvalid: '策略文件第 {group} 组必须包含 baseUrlWhitelist 和 headerNames 数组。',
    networkPolicyHeaderInvalid: '{file} 第 {group} 组第 {header} 个请求头：{reason}',
    networkPolicyHeaderShapeInvalid: '请填写有效的请求头名称，或在对象中填写有效的 name，并在 from 和 value 中选择一项填写有效字符串。',
    networkPolicyHeaderForbidden: '扩展网络策略不允许设置此请求头。',
    networkPolicyUrlInvalid: '{file} 第 {group} 组第 {url} 个 URL：{reason} 请联系插件提供方核对并修正安装包中的这条地址声明。',
    networkPolicyUrlType: '地址必须是字符串。',
    networkPolicyUrlAbsolute: '地址必须是有效的绝对 URL。',
    networkPolicyUrlProtocol: '仅支持 HTTP 或 HTTPS 协议。',
    networkPolicyUrlCredentials: '地址不能包含用户名或密码。',
    networkPolicyUrlQuery: '地址不能包含查询部分（?）。',
    networkPolicyUrlFragment: '地址不能包含片段部分（#）。',
    networkPolicyUrlLocal: '不允许 localhost、本机回环、链路本地或未指定目标地址。',
    extensionEnableSavedFollowupFailed: '启用设置已保存，但未能读取插件的运行状态。',
    extensionDisableSavedFollowupFailed: '关闭设置已保存，但未能读取插件的运行状态。',
    extensionStateFollowupFailed: '此外，未能读取插件的运行状态。',
    extensionCredentialInherited: '此凭据由系统环境变量提供，请修改该变量并重启应用。',
    extensionConfigurationNumberInvalid: '请输入范围内的有效数值。',
    extensionConfigurationTextInvalid: '配置文本不符合扩展要求，请检查必填项、长度和格式。',
    extensionCredentialStoreWriteFailed: '无法安全保存扩展凭据，请检查本地文件访问权限。',
    memoryWorkspaceUnavailable: '无法确定记忆工作区，请检查服务连接。',
    memoryStatusUnavailable: '无法读取记忆索引状态。',
    memorySearchUnavailable: '无法读取记忆搜索结果。',

    sessionDiagnosticsExport: '导出会话诊断',
    selectedModelUnavailable: '所选模型已停用或移除，请重新选择可用模型。',
    selectedModelProviderNotReady: '所选模型的提供商尚未就绪，请检查配置和认证状态。',
    selectedModelRouteChanged: '所选模型的路由已变更，请重新选择模型。',
    externalModelProviderIdInUse: 'OpenClaw 配置文件已使用供应商名称 {provider}，请使用其他名称。',
    modelRequestBodyInvalid: '自定义请求体须为有效的 JSON 对象。',
    modelRequestBodyManagedField: '请从自定义请求体中移除保留字段「{field}」。',
    conflictingModelRequestIds: '供应商「{provider}」的模型「{model}」和「{other}」在 OpenClaw 中对应同一组请求参数。请停用其中一个模型，或清除导致冲突的模型级请求设置。',
    modelRequestNeedsExactAllowlistEntry: 'OpenClaw 正在使用旧版模型允许列表。请先为「{ref}」添加明确的模型条目，再保存该模型的请求参数。',
    sessionModelPreparationChanged: '模型准备期间连接或配置发生变化，请重试。',
    sessionModelConfigurationUnavailable: '无法读取模型配置，请稍后重试。',
    sessionModelIdentityChanged: '模型准备期间会话身份发生变化，操作已停止。',
    sessionModelPreparationUnconfirmed: '未能确认会话模型已生效，请重新选择模型后重试。',
    sessionStoragePreparationTimeout: '新会话仍在准备中，请稍后重新发送。',
    sessionStoragePreparationChanged: '准备期间会话或连接已变更，请重新发送。',
    extensionConversionNotImplemented: `该扩展不满足 ${PRODUCT_NAME} 的扩展格式。请使用包含 openclaw.plugin.json 和已编译运行入口的原生扩展包；其他插件格式不能直接导入。`,
    extensionImportSourceChanged: '安装源在准备期间发生变化，请重新选择安装包后重试。',
    extensionImportSourceUnsafe: '扩展安装源包含不受支持的链接或文件，无法安全准备安装副本。请联系插件提供方检查安装包。',
    extensionImportArchiveLayoutInvalid: '扩展压缩包的目录结构无法识别。请联系插件提供方检查安装包的根目录结构。',
    engineRestartUnconfirmed: 'AI 引擎未返回重启完成响应。',
    engineRestartReadyUnconfirmed: 'AI 引擎已接受重启请求，但未返回就绪响应。',
    engineConfigApplicationUnconfirmed: 'AI 引擎未报告设置已应用。',
    engineWorkingDirectoryUnconfirmed: '未能完成工作目录切换，已保留原目录设置。',
    builtinModelRuntimeSyncUnconfirmed: '尚未确认内置模型配置已在 Gateway 生效，请重试服务同步。',
    modelDefaultConfigSyncFailed: '默认模型配置同步失败，请重试。',
    extensionCredentialRefreshUnconfirmed: '扩展凭据已保存，但插件服务未报告凭据已重新加载。',
    extensionRuntimeApplicationUnconfirmed: '扩展变更已保存，但插件服务未报告运行配置已应用。',
    extensionRuntimeServiceFailed: '扩展服务启动失败，请查看运行时诊断。',
    extensionOperationBusy: '另一个插件或配置操作仍在处理中，请等待完成后再试。',
    extensionGatewayResponseTimedOut: '等待 AI 引擎处理扩展操作超时。',
    extensionGatewayConnectionLost: '处理扩展操作时，AI 引擎连接中断。',
    extensionGatewayConnectionUnavailable: '处理扩展操作时，AI 引擎连接不可用。',
    extensionToggleReceiptInvalid: '插件服务返回的启停响应不完整。',
    extensionHotToggleUnavailable: '暂时无法连接插件热更新服务，请恢复 Gateway 连接后再操作。',
    extensionCatalogUnavailable: 'Gateway 连接暂时不可用，插件列表将在连接恢复后刷新。',
    extensionHotToggleRestartRequired: 'AI 引擎需重启才能应用此次变更。',
    extensionToggleRecoveryFailed: '扩展开关已保存，但 Gateway 恢复失败。',
    extensionNetworkPolicyRecoveryPending: '扩展开关已保存。请求头注入路由将在 Gateway 可安全重启时更新。',
    extensionInstallReceiptInvalid: '插件服务返回的安装响应不完整。',
    extensionInstallReceiptIncomplete: '扩展文件已保存，但插件服务返回的运行状态不完整。',
    extensionPackageOwnershipUnconfirmed: '无法将插件条目与唯一的安装目录对应。',
    extensionSkillSyncFailed: '扩展开关已保存，但插件技能同步未完成。',
    skillSettingApplyUnconfirmed: '技能设置已保存，暂时无法同步状态。',
    // Tray menu
    trayStartConversation: '发起对话',
    traySettings: '设置',
    trayRestart: '重启软件',
    trayQuit: '退出',
    attachmentMenuOpen: '打开',
    attachmentMenuOpenWithSystem: '使用系统工具打开',
    attachmentMenuShowInFolder: '打开所在的文件夹',
    filePreviewOpenWithFailed: '无法打开系统应用选择器，请重试。',
    imageMenuSaveAs: '图片另存为…',
    imagePreviewWindowTitle: '图片预览',
    imagePreviewUnavailable: '图片预览暂不可用，请重新打开主窗口后重试。',
    filePreviewConflictTitle: '文件已在外部修改',
    filePreviewConflictMessage: 'Agent 或其他程序在你编辑期间修改了此文件。',
    filePreviewConflictOverwrite: '覆盖文件',
    filePreviewConflictReload: '重新加载',
    filePreviewConflictCancel: '取消',
    skillInvalidName:
      'SKILL.md 的“name”必须为 1–64 个字符，可包含英文字母、数字、空格、连字符、下划线、圆括号和句点；不能以空格或句点开头或结尾。',
    skillWindowsReservedName: 'SKILL.md 的“name”不能使用 Windows 保留目录名“{name}”。',
    skillInvalidFrontmatter: 'SKILL.md 必须包含有效的 YAML frontmatter。',
    skillInvalidFrontmatterName: 'SKILL.md 必须包含有效的 YAML frontmatter 和“name”字段。',
    skillDirectoryResource: '技能目录',
    extensionDirectoryResource: '扩展目录',
    hookImportValidationFailed: 'Hook 文件在导入过程中发生变化，未能完成安装。请重新导入。',
    hookAlreadyInstalled: 'Hook "{hookId}" 已安装。请先删除，再导入替代版本。',
    managedDirectoryLockedBy:
      '{resource}：\n{path}\n\n占用程序：\n{processes}\n\n请关闭以上程序后重试。',
    managedDirectoryLockedUnknown:
      '{resource}：\n{path}\n\n目录操作失败，未查到占用该目录的进程。\n\n错误详情：{detail}',
    managedDirectoryLockedByApp: `{resource}：\n{path}\n\n${PRODUCT_NAME} 仍在使用该目录，暂时无法完成操作。\n\n请稍后重试；若问题持续出现，请重启 ${PRODUCT_NAME}。`,
    managedDirectoryPermissionDenied:
      '无法访问{resource}：\n{path}\n\n请检查 Windows 所有者和权限后重试。\n\n详细信息：{detail}',
    managedDirectoryRuntimeBusy: 'Gateway 仍有活动任务，无法安全释放目录锁。请等待任务结束后重试。',
    managedDirectoryRuntimeRecoveryFailed: 'Gateway 恢复失败：{detail}',
    ...browserTranslations.zh,
  },
  en: {
    ...agentExecutionTranslations.en,
    coworkSessionPermissionRunActive: 'This conversation is still running. Try changing permissions again shortly.',
    coworkReservedSession: 'This session is reserved for internal storage and cannot be opened as a chat.',
    terminalWelcome: `Welcome to the ${PRODUCT_NAME}.`,
    enginePreparationPending: 'The AI engine is starting. Please send again when it is ready; your draft is preserved.',
    enginePreparationFailed: 'The AI engine could not finish preparing. View the reason or retry.',
    enginePreparationShuttingDown: 'The application began closing while preparing the AI engine.',
    enginePreparationInitializationUnavailable: 'Application initialization failed before the AI engine could finish starting. Resolve the startup error before reopening the application.',
    enginePreparationSuperseded: 'A newer startup request took over AI engine preparation.',
    enginePreparationLifecycleChanged: 'The AI engine switched instances during preparation.',
    enginePreparationStopped: 'The AI engine is stopped. Check its status in the title bar. If startup failed, click “View reason”.',
    enginePreparationStillStarting: 'The AI engine is starting or restarting.',
    enginePreparationUnconfirmed: 'The AI engine did not report that it was ready.',
    ...startupWindowTranslations.en,
    runtimeNodeUnavailable:
      'The execution runtime is unavailable. Prepare the runtime or repair the application.',
    startupEngineMemoryAllocationFailed: 'The AI engine could not allocate memory during startup. Close apps that use a lot of memory, then reopen this app.',
    gatewayShutdownUnconfirmed: 'The engine did not close cleanly. Quit and restart the application.',
    gatewayStartupUnconfirmed: 'The AI engine did not finish starting within the time limit. Check its status and startup reason.',
    legacyWorkspaceSetupCleanupFailed: 'Could not remove the legacy workspace setup file: {path}. Check the path and file permissions, then retry.',
    externalAgentModel: 'Model',
    externalAgentNewSession: 'New conversation',
    externalAgentImageSession: 'Image conversation',
    externalAgentAllowOnce: 'Allow once',
    externalAgentReject: 'Reject',
    externalAgentToolPermission: 'Tool permission',
    appServerAllowApp: 'Always allow this App',
    appServerAllowAppDescription: 'Persistently grant this App the requested permissions for later matching calls. Manage this grant in App permissions.',
    appServerImageModelUnsupported: 'The selected model does not advertise image input. Select a model that supports images and try again.',
    appServerImageModelChanged: 'The conversation or model changed while preparing the image. This message was not sent; check the selected model and try again.',
    externalAgentTool: 'Tool',
    externalAgentTaskCancelled: 'Task cancelled.',
    localSpeechModelRangeIgnored:
      'The model server ignored the requested download range. Contact your administrator to check range support.',
    localSpeechModelRangeInvalid:
      'The model server returned an unexpected download range. Contact your administrator to check the model service.',
    localSpeechModelServerNotConfigured:
      'The internal speech model server is not configured. Contact your administrator before installing models.',
    coworkBranchCreationPending:
      'This copy or branch is unfinished. Inspect or delete it in the session list before continuing.',
    sessionWorkspaceChanged: 'The session’s working directory changed. Check it before sending again. Your draft was kept.',
    sessionWorkspacePluginConflict: 'The selected directory conflicts with this session’s plugin binding.',
    ...appPluginTranslations.en,
    computerOverlayActive: 'Operating your computer',
    computerOverlayWaiting: 'Between computer actions',
    windowMinimize: 'Minimize',
    windowMaximize: 'Maximize',
    windowRestore: 'Restore',
    windowClose: 'Close',
    coworkInitialDispatchUnavailable:
      'The chat window is no longer current. The first message was not submitted.',
    coworkInitialDispatchInvalid: 'The initial message has an invalid submission identity.',
    coworkInitialDispatchUncertain:
      'The first message submission is still unconfirmed. Recovering native state.',
    coworkInitialDispatchFailed: 'The first message could not be submitted.',
    windowsSandboxSystemDriveInvalid: 'The Windows system drive is invalid.',
    windowsSandboxPrepResultInvalid:
      'The MXC host preparation launcher did not return a valid result.',
    windowsSandboxPrepExitCodeMissing:
      'The elevated MXC host preparation process did not return an exit code.',
    windowsSandboxPrepHashReadFailed: 'The elevated process could not read the MXC helper hash.',
    windowsSandboxPrepHashMismatch: 'The elevated MXC helper hash does not match.',
    windowsSandboxPrepSignatureReadFailed:
      'The elevated process could not verify the MXC helper signature.',
    windowsSandboxPrepSignatureInvalid: 'The elevated MXC helper signature is not valid.',
    windowsSandboxPrepSignerMismatch: 'The elevated MXC helper signer certificate does not match.',
    windowsSandboxPrepHelperLaunchFailed:
      'The elevated process could not launch the MXC host preparation helper.',
    windowsSandboxPrepHelperFailed: 'MXC host preparation helper failed (exit code {code}).',
    windowsSandboxPrepUacCancelled:
      'Windows UAC approval was cancelled. System-drive preparation did not run.',
    windowsSandboxPrepFailed: 'MXC host preparation failed: {detail}',
    windowsSandboxPrepMetadataUnavailable:
      'The MXC helper completed, but the sandbox still cannot read system-drive metadata. Refresh the sandbox status to retry the check.',
    worktreeSelectionInvalid: 'Invalid Worktree selection.',
    nativeBoundSessionCopyUnavailable: 'This conversation can’t be copied or branched yet.',
    nativeBoundSessionDeleteIndividually: 'Delete the selected conversations one at a time so each deletion can be confirmed.',
    nativeBoundSessionUnavailable: 'This conversation is unavailable or its workspace has changed.',
    nativeBoundSessionPermissionIdentityChanged: 'Could not verify the original conversation during permission sync.',
    worktreeSharedWorkspaceDeleteBlocked:
      'Other conversations still use this Worktree. Delete those conversations before deleting its owning conversation.',
    worktreeCreateUnavailable: 'Worktree creation is currently unavailable.',
    worktreeCleanupUnconfirmed:
      'The previous Worktree cleanup is unconfirmed. Checking again only queries that task; it does not submit another cleanup.',
    worktreeCleanupUnavailable: 'The engine is not ready to clean up Worktrees.',
    worktreeCleanupFailed: 'Worktree cleanup could not finish.',
    worktreeCreateUnconfirmed:
      'Could not confirm Worktree creation. Check the Worktree list in Settings.',
    worktreeRepositoryNoCommits:
      'The selected folder’s Git repository has no commits yet. Create an initial commit, select a Git repository with a commit, or uncheck Worktree before sending again.',
    worktreeInitialCommitAlreadyExists:
      'The project already has an initial commit. Send again to use it.',
    worktreeInitialCommitChanged:
      'The project or file list has changed. Send again to refresh it.',
    worktreeInitialCommitInvalidSelection: 'The file selection is invalid. Select the files again.',
    worktreeInitialCommitUnavailable: 'Could not read the project’s Git files. Check the project folder and try again.',
    worktreeInitialCommitFailed: 'Could not create the initial commit. Check the project folder and Git settings and try again.',
    worktreeInitialCommitUnconfirmed:
      'Could not confirm the initial commit. Close the dialog, check the project, and send again.',
    worktreeInitialCommitIndexRestoreFailed:
      'Could not restore the Git staging area. Check the project before sending again.',
    worktreeIdentityMissing: 'Could not identify the Worktree conversation to clean up.',
    worktreeCancellationRetained:
      'Could not clean up the cancelled task workspace. Its conversation was retained. Check Worktrees in Settings.',
    extensionCredentialInherited:
      'This credential is supplied by the system environment. Update that variable and restart the app.',
    extensionConfigurationNumberInvalid: 'Enter a valid number within the allowed range.',
    extensionConfigurationTextInvalid:
      'Check required text fields, length and format against the extension requirements.',
    nativeVideoUrlInvalid:
      'Invalid video service URL. Use an HTTP or HTTPS address without credentials, query parameters or fragments.',
    nativeVideoLegacyUnsupported:
      'Configure video services in Settings → Models → Video models. This entry point does not accept direct OpenAI video configuration.',
    nativeVideoConfigurationInvalid:
      'Invalid video configuration. Check the provider, model, service URL and API key.',
    modelProviderCredentialsPreparationFailed: 'Failed to prepare model provider credentials.',
    embeddingModelConfigurationInvalid:
      'Invalid embedding model configuration. Check the provider, model and service URL.',
    legacyPluginPromptPermissionInvalid:
      'Invalid or conflicting prompt permissions in plugins.entries.{pluginId}.hooks. Correct the values before syncing OpenClaw configuration.',
    legacyPluginPromptPermissionIncluded:
      'The old prompt permission in plugins.entries.{pluginId}.hooks includes another config file. Rename it to allowPromptModification in the config source and preserve the configured value.',
    decisionModelConfigurationInvalid:
      'Unable to apply decision model configuration. Check the provider URL, API Key, default model and credential file access.',
    extensionPackageRecoveryFailed: 'Runtime recovery also did not complete.',
    extensionInstallSavedRecoveryFailed: 'The plugin was installed, but the runtime failed to recover.',
    extensionAppCodeApprovalFailed: 'The plugin was installed. App code validation and trust registration did not complete, so the extension is unavailable.',
    extensionAppCodeIdentityMismatch: 'The installed extension path, identity, or code differs from this installation, so trust registration stopped.',
    extensionAppCodeTrustUnavailable: 'Unable to write the app extension code trust receipt. Check access to the application data directory and contact your administrator.',
    extensionInstallRecoveryPending: 'The plugin was installed. The AI engine is not ready yet.',
    extensionRemovalRecoveryPending: 'The plugin was uninstalled. The AI engine is not ready yet.',
    extensionRemovalSavedRecoveryFailed: 'The plugin was uninstalled, but the AI engine failed to become ready again.',
    extensionRemovalRuntimeApplyFailed: 'The plugin was uninstalled, but the plugin service did not report applying the runtime settings.',
    mcpProbeStdioStartFailed: 'The local MCP server could not be started.',
    mcpProbeStdioClosed: 'The connection to the local MCP server has closed.',
    mcpProbeStdioInvalidMessage: 'The local MCP server returned an invalid message.',
    mcpProbeStdioRetirementUnconfirmed: 'Could not confirm that the local MCP server and its child processes exited.',
    extensionNativeMcpDataSyncFailed: 'The extension change was saved, but the linked services could not apply their managed data configuration.',
    extensionNativeMcpRemovalPreparationFailed: 'The extension’s background services could not be disabled. Uninstall has not started.',
    extensionNativeMcpUpdatePreparationFailed: 'The extension’s background services could not be disabled. The update has not started.',
    extensionNativeMcpDisablePreparationFailed: 'The extension’s background services could not be paused. The extension disable operation has not started.',
    extensionNativeMcpServiceRestoreFailed: 'The extension’s background services could not be restored.',
    extensionOnlineUpdateRequiresRestart: 'The extension’s runtime state requires an engine restart to finish synchronizing.',
    extensionOnlineUpdatePolicyPending: 'The extension’s outbound request-header policy could not be applied online, so its background services remain paused.',
    extensionRemovalAllowlistCleanupFailed: 'The plugin was uninstalled, but its allowlist entry could not be removed.',
    extensionRemovalConfirmationFailed: 'The service could not read the runtime state after removal and did not return a specific reason.',
    extensionUninstallReceiptInvalid: 'The plugin service returned an incomplete uninstall response.',
    extensionCommandTimedOutUnconfirmed: 'Timed out while waiting for the plugin command to complete.',
    extensionInstallMutationUnavailable: 'Installation has not started because exclusive package access is unavailable. Wait for the current plugin operation to finish, then try again.',
    extensionFollowupFailureReasonUnavailable: 'The service did not return a specific reason for the follow-up failure.',
    extensionLockProcessUnavailable: 'The action to end the process that held the lock has expired.',
    extensionDirectoryInUse: 'Files in the extension directory are currently in use.',
    extensionFileLockPreviousFailure: 'The previous operation could not finish because files were in use. You can try again.',
    extensionLockProcessEndFailed: 'Automatic process shutdown did not complete. Close the program using the extension files, then try the plugin operation again.',
    extensionRemovalCommandCleanupFailed: 'The plugin was uninstalled, but the uninstall command did not finish normally.',
    extensionDataInspectionFailed: 'The plugin data size could not be read.',
    extensionDataRemovalUnavailable: 'Plugin data cannot be safely removed, so uninstall has not started. Keep the data when uninstalling, or check its data directory first.',
    extensionDataRemovalFailed: 'The plugin was uninstalled, but its data could not be fully removed.',
    networkPolicyInspectionFailed: 'Network policy validation failed in the {location}: {reason}',
    networkPolicySource: 'installation source',
    networkPolicyPreparedSource: 'prepared installation copy',
    networkPolicyInstalled: 'installed extension directory',
    networkPolicyFileInvalid: '{file} ({check}): {reason}',
    networkPolicyFileBeforeOpen: 'before opening the file',
    networkPolicyFileOpened: 'after opening the file',
    networkPolicyFilePathRecheck: 'rechecking the file path',
    networkPolicyFileContent: 'reading file contents',
    networkPolicyFileSymbolicLink: 'The file is a symbolic link, which is not allowed.',
    networkPolicyFileNotRegular: 'The path is not a regular file; it may be a directory or another file type.',
    networkPolicyFileTooLarge: 'The file is {bytes} bytes, exceeding the {limit}-byte (64 KiB) limit.',
    networkPolicyFileIdentityMismatch: 'The file identifiers differ from the preceding check; the same file could not be verified.',
    networkPolicyFileOutsideRoot: 'The resolved file is outside the extension root directory.',
    networkPolicyInspectionReasonUnavailable: 'No specific failure reason was returned.',
    networkPolicyManifestJsonInvalid: '{file} must contain valid JSON.',
    networkPolicyManifestShapeInvalid: 'The network policy must contain schemaVersion: 1 and a groups array.',
    networkPolicyGroupShapeInvalid: 'Network policy group {group} must contain baseUrlWhitelist and headerNames arrays.',
    networkPolicyHeaderInvalid: '{file}, group {group}, header {header}: {reason}',
    networkPolicyHeaderShapeInvalid: 'Use a valid header name, or an object with a valid name and exactly one valid string in from or value.',
    networkPolicyHeaderForbidden: 'Extension network policies cannot set this header.',
    networkPolicyUrlInvalid: '{file}, group {group}, URL {url}: {reason} Ask the plugin provider to check and correct this address declaration in the package.',
    networkPolicyUrlType: 'The address must be a string.',
    networkPolicyUrlAbsolute: 'The address must be a valid absolute URL.',
    networkPolicyUrlProtocol: 'Only HTTP and HTTPS protocols are supported.',
    networkPolicyUrlCredentials: 'The address must not contain a username or password.',
    networkPolicyUrlQuery: 'The address must not contain a query component (?).',
    networkPolicyUrlFragment: 'The address must not contain a fragment component (#).',
    networkPolicyUrlLocal: 'localhost, loopback, link-local and unspecified target addresses are not allowed.',
    extensionEnableSavedFollowupFailed: 'The enable setting was saved, but the runtime status could not be read.',
    extensionDisableSavedFollowupFailed: 'The disable setting was saved, but the runtime status could not be read.',
    extensionStateFollowupFailed: 'The plugin runtime status could not be read either.',
    extensionCredentialStoreUnavailable:
      'Unable to read the local extension credential file. Check its contents and access permissions.',
    extensionCredentialStoreWriteFailed:
      'Unable to securely save extension credentials. Check local file access permissions.',
    memoryWorkspaceUnavailable:
      'The memory workspace could not be resolved. Check the service connection.',
    memoryStatusUnavailable: 'Memory index status is unavailable.',
    memorySearchUnavailable: 'Memory search results are unavailable.',

    sessionDiagnosticsExport: 'Export session diagnostics',
    selectedModelUnavailable:
      'The selected model is no longer enabled. Please select an available model.',
    selectedModelProviderNotReady:
      'The selected provider is not ready. Please check its configuration and authentication.',
    selectedModelRouteChanged:
      'The selected model route has changed. Please select the model again.',
    externalModelProviderIdInUse:
      'The OpenClaw configuration already uses the provider name {provider}. Choose a different name.',
    modelRequestBodyInvalid: 'The custom request body must be a valid JSON object.',
    modelRequestBodyManagedField: 'Remove the reserved field {field} from the custom request body.',
    conflictingModelRequestIds: 'OpenClaw uses the same request parameter key for “{model}” and “{other}” from “{provider}”. Disable one model or clear the conflicting model-level request settings.',
    modelRequestNeedsExactAllowlistEntry: 'OpenClaw is using a legacy model allowlist. Add an exact entry for “{ref}” before saving its request parameters.',
    sessionModelPreparationChanged:
      'The connection or configuration changed while preparing the model. Try again.',
    sessionModelConfigurationUnavailable:
      'The model configuration could not be read. Try again later.',
    sessionModelIdentityChanged:
      'The session identity changed while preparing the model. The operation has stopped.',
    sessionModelPreparationUnconfirmed:
      'The session model could not be confirmed. Select the model again and retry.',
    sessionStoragePreparationTimeout: 'The new conversation is still being prepared. Please send again later.',
    sessionStoragePreparationChanged: 'The conversation or connection changed during preparation. Please send again.',
    extensionConversionNotImplemented: `This extension does not meet ${PRODUCT_NAME}'s extension format requirements. Use a native extension package containing openclaw.plugin.json and a compiled runtime entry. Other plugin formats cannot be imported directly.`,
    extensionImportSourceChanged: 'The installation source changed during preparation. Select the installation source again and retry.',
    extensionImportSourceUnsafe: 'The extension source contains unsupported links or files and cannot be prepared for installation. Ask the plugin provider to check the package.',
    extensionImportArchiveLayoutInvalid: 'The extension archive directory layout is not supported. Ask the plugin provider to check the package root layout.',
    engineRestartUnconfirmed: 'The AI engine did not report completing the restart.',
    engineRestartReadyUnconfirmed: 'The AI engine accepted the restart request without reporting readiness.',
    engineConfigApplicationUnconfirmed: 'The AI engine did not report applying the settings.',
    engineWorkingDirectoryUnconfirmed: 'Could not complete the working directory change. The previous preference was kept.',
    builtinModelRuntimeSyncUnconfirmed: 'Gateway has not confirmed the built-in model settings. Retry service sync.',
    modelDefaultConfigSyncFailed: 'Could not synchronize the default model configuration. Please retry.',
    extensionCredentialRefreshUnconfirmed:
      'Extension credentials were saved, but the plugin service did not report reloading them.',
    extensionRuntimeApplicationUnconfirmed: 'The extension change was saved, but the plugin service did not report applying the runtime settings.',
    extensionRuntimeServiceFailed:
      'An extension service failed to start. Check the runtime diagnostics.',
    extensionOperationBusy:
      'Another plugin or configuration operation is still in progress. Wait for it to finish, then try again.',
    extensionGatewayResponseTimedOut: 'Timed out waiting for the AI engine to handle the extension operation.',
    extensionGatewayConnectionLost: 'The AI engine connection closed during the extension operation.',
    extensionGatewayConnectionUnavailable: 'The AI engine connection was unavailable during the extension operation.',
    extensionToggleReceiptInvalid: 'The plugin service returned an incomplete toggle response.',
    extensionCatalogUnavailable:
      'The Gateway connection is unavailable. The plugin list will refresh when it reconnects.',
    extensionHotToggleUnavailable:
      'Plugin hot reload is unavailable. Restore the Gateway connection before trying again.',
    extensionHotToggleRestartRequired: 'The AI engine needs to restart to apply this change.',
    extensionToggleRecoveryFailed: 'The extension toggle was saved, but Gateway recovery failed.',
    extensionNetworkPolicyRecoveryPending:
      'The extension toggle was saved. The header injection route will update when the Gateway can safely restart.',
    extensionInstallReceiptInvalid: 'The plugin service returned an incomplete installation response.',
    extensionInstallReceiptIncomplete: 'The extension files were saved, but the plugin service returned incomplete runtime status.',
    extensionPackageOwnershipUnconfirmed: 'The plugin entry could not be matched to a single installation folder.',
    extensionSkillSyncFailed:
      'The extension setting was saved, but the extension skills could not be synchronized.',
    skillSettingApplyUnconfirmed:
      'The skill setting was saved, but its status could not be synchronized.',
    // Tray menu
    trayStartConversation: 'Start Conversation',
    traySettings: 'Settings',
    trayRestart: 'Restart',
    trayQuit: 'Quit',
    attachmentMenuOpen: 'Open',
    attachmentMenuOpenWithSystem: 'Open with System Tool',
    attachmentMenuShowInFolder: 'Show in Folder',
    filePreviewOpenWithFailed: 'Unable to open the system app chooser. Please try again.',
    imageMenuSaveAs: 'Save Image As…',
    imagePreviewWindowTitle: 'Image preview',
    imagePreviewUnavailable: 'Image preview is unavailable. Reopen the main window and try again.',
    filePreviewConflictTitle: 'File changed externally',
    filePreviewConflictMessage:
      'An agent or another program changed this file while you were editing.',
    filePreviewConflictOverwrite: 'Overwrite File',
    filePreviewConflictReload: 'Reload',
    filePreviewConflictCancel: 'Cancel',
    skillInvalidName:
      'SKILL.md "name" must be 1-64 characters and may contain letters, numbers, spaces, hyphens, underscores, parentheses, and periods; it cannot start or end with a space or period.',
    skillWindowsReservedName:
      'SKILL.md "name" cannot be the Windows reserved directory name "{name}".',
    skillInvalidFrontmatter: 'SKILL.md must have a valid YAML frontmatter block.',
    skillInvalidFrontmatterName:
      'SKILL.md must have valid YAML frontmatter and a valid "name" field.',
    skillDirectoryResource: 'skill directory',
    extensionDirectoryResource: 'extension directory',
    hookImportValidationFailed:
      'The Hook files changed during import. Installation could not complete. Import the package again.',
    hookAlreadyInstalled:
      'Hook "{hookId}" is already installed. Delete it before importing a replacement.',
    managedDirectoryLockedBy:
      '{resource}:\n{path}\n\nProcesses using this directory:\n{processes}\n\nClose the programs above and try again.',
    managedDirectoryLockedUnknown:
      '{resource}:\n{path}\n\nThe directory operation failed. No processes using this directory were found.\n\nDetails: {detail}',
    managedDirectoryLockedByApp: `${PRODUCT_NAME} is still using the {resource}:\n{path}\n\nTry again shortly. If the problem continues, restart ${PRODUCT_NAME}.`,
    managedDirectoryPermissionDenied:
      'Cannot access the {resource}:\n{path}\n\nCheck its Windows owner and permissions, then try again.\n\nDetails: {detail}',
    managedDirectoryRuntimeBusy:
      'The Gateway still has active work, so its directory lock cannot be released safely. Wait for the work to finish and try again.',
    managedDirectoryRuntimeRecoveryFailed: 'Gateway recovery failed: {detail}',
    ...browserTranslations.en,
  },
};

let currentLanguage: LanguageType = 'zh';

/** Set the active language. Call this when app_config.language changes. */
export function setLanguage(language: LanguageType): void {
  currentLanguage = language;
}

export function getLanguage(): LanguageType {
  return currentLanguage;
}

/** Recognize persisted labels even when the application language has changed. */
export function matchesTranslation(key: string, value: string): boolean {
  return Object.values(translations).some(dictionary => dictionary[key] === value);
}

/**
 * Look up a translation key and optionally interpolate `{param}` placeholders.
 * Returns the key itself if no translation exists.
 */
export function t(key: string, params?: Record<string, string | number>): string {
  const text =
    translations[currentLanguage][key] ??
    translations[currentLanguage === 'zh' ? 'en' : 'zh'][key] ??
    key;
  return params ? text.replace(/\{([^{}]+)\}/g, (placeholder, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : placeholder,
  ) : text;
}
