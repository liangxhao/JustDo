/** 活动上报配置；修改后重启开发进程或重新打包。 */
export const ACTIVITY_REPORTING_CONFIG: Readonly<{ enabled: boolean; endpointPath: string }> = Object.freeze({
  // false 禁用自动和手动的每日用量快照采集与上报。
  enabled: true,
  // 拼接到模型 URL 去掉末尾 /v1 后的地址；以 / 开头，保留部署路径前缀。
  endpointPath: '/user/activity',
});
