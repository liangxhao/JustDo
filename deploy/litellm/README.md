# LiteLLM 部署与运维

## 认证与授权

这套部署在同一个 LiteLLM 实例上提供模型推理和管理 API。先区分三种凭证。

| 凭证 | 谁使用 | 权限与有效期 |
| --- | --- | --- |
| `LITELLM_MASTER_KEY` | 服务端管理员及运维脚本 | LiteLLM 的管理员凭证，可以增删模型、调整 Team 与额度、签发或撤销 Virtual Key，也能以管理员身份调用模型。撤销旧值靠轮换。 |
| 短期 JWT | 应用客户端 | 登录服务签发。LiteLLM 验签后按账号和所属 Team 授权。JWT 默认有效期上限为 300 秒，可配置。 |
| Virtual Key | 需要 API Key 的独立调用方 | 管理员按需签发，配置可调用的模型、额度和有效期。 |

Docker Compose 和普通机器的启动脚本都要求填写 `LITELLM_MASTER_KEY`。管理页面也要求服务端配置 Master Key，管理员在 `/ui` 使用 `UI_USERNAME` 和 `UI_PASSWORD` 登录。Master Key 保存在服务端。客户端用登录服务签发的 JWT 认证。见 [LiteLLM 管理 API](https://docs.litellm.ai/docs/proxy/configuration/api)及[密钥配置](#密钥与模型配置)。

请求带有 `X-ACCESS-JWT` 或 JWT 形式的 Bearer 时，进入 JWT 校验。校验失败直接拒绝。普通 API Key、Master Key 和管理页面会话由 LiteLLM 原生鉴权处理。模型请求还须满足[请求头要求](#模型请求头)，并经过适用的模型权限、预算及 RPM/TPM 检查。JWT 也用于[活动上报](#用户活动记录)。

## 按需签发 Virtual Key

应用客户端使用 JWT。需要 API Key 的调用方可以由管理员在 `/ui` 的 **Virtual Keys → Create New Key** 创建独立凭证。选择 **AI APIs** 类型和所属 Team，设置允许访问的模型、限额和有效期。有效期按调用方需求设置，以该 Key 的 `expires` 为准。见 [LiteLLM 模型访问说明](https://docs.litellm.ai/docs/proxy/access_management/llm)。

调用方将 Virtual Key 作为 Bearer 发送，并携带[模型请求要求的请求头](#模型请求头)。需要撤权时，在该 Key 的操作菜单选 **Block Key**。授权缓存传播后，在模型入口验证新的请求被拒绝。见 [LiteLLM Virtual Key 禁用接口](https://docs.litellm.ai/docs/proxy/virtual_keys#enabledisable-virtual-keys)。

## 复制与首次启动

复制整个 `deploy/litellm`，保留目录层级。Docker 和普通机器部署都使用根目录下的 `start.py`、`register.py`、`logging.json`、`hooks/` 和依赖文件。`tests/` 用于开发与联调。

- [普通机器部署](native/README.md)需要 Python 3.11/3.12、PostgreSQL 和 Redis。数据库账号须有原生迁移所需权限。安装依赖使用组织软件源，离线环境需准备 Python 包及匹配平台的 Prisma 引擎。
- [Docker 部署](docker/README.md)由 Compose 启动 PostgreSQL、Redis 和 LiteLLM。
- [已有部署更新与重启](UPGRADE.md)保留原数据库、模型、用户和加密盐。原生表已就绪时，可用[增量更新脚本](UPGRADE.md#使用增量更新脚本)检查 User metadata 和默认组。

### 环境变量

首次部署在所选子目录由 `.env.example` 创建 `.env`。存量部署将缺少的配置合并到原 `.env`。

| 配置 | 填写要求 |
| --- | --- |
| `DATABASE_URL`、`LITELLM_ACTIVITY_DATABASE_URL` | 指向同一数据库，密码需 URL 编码。活动数据库地址采用 asyncpg 支持的参数。 |
| `LITELLM_MASTER_KEY`、`LITELLM_SALT_KEY` | 全新部署分别生成随机值。复用数据库时保留原加密盐。见[密钥与模型配置](#密钥与模型配置)。 |
| `UI_USERNAME`、`UI_PASSWORD` | 管理页面登录账号和密码。 |
| Redis 配置 | Docker 填写密码。普通机器还需填写地址和端口。 |
| `POSTGRES_PASSWORD` | Docker 中须与两个数据库 URL 使用的密码一致。 |
| `LITELLM_JWT_ISSUER`、`LITELLM_JWT_AUDIENCE`、`LITELLM_JWT_JWKS_URL` | 与真实签发服务配置一致，确保 LiteLLM 可访问 JWKS。 |
| `LITELLM_JWT_ALLOW_HTTP_JWKS` | 模板设为 `true` 以支持内网 HTTP JWKS。省略或设为 `false` 时允许 HTTPS 和回环 HTTP。 |
| `LITELLM_JWT_MAX_LIFETIME_SECONDS` | 默认 300 秒，范围 30–10800 秒，至少覆盖令牌签发时配置的有效期。 |
| `LITELLM_DEFAULT_TEAM_ID` | 模板默认 `standard`。设为空值关闭新用户自动入组。 |

### 初始化与验收

| 方式 | 执行目录 | 首次启动 |
| --- | --- | --- |
| Linux | `native/` | `bash start.sh up` |
| Windows | `native/` | `.venv\Scripts\python.exe start.py up` |
| Docker | `docker/` | `docker compose up -d --build` |

普通机器使用已有虚拟环境时，替换命令中的 Python 路径。Windows 命令见[普通机器部署](native/README.md#初始化和启动)。

1. 访问 `/health/liveliness` 检查服务，登录 `/ui` 添加模型及上游凭据，为默认 Team 选择允许的模型。
2. 按[客户端配置](../client/README.md)填写换证 URL、模型 URL 和出站请求头白名单。模型入口使用客户端可访问的地址，接入组织现有 HTTPS 服务。
3. 按[上线验证](#开发与验证)检查授权范围、限流和认证失败行为。需要模拟模型、测试 Virtual Key 或测试 JWT 签发服务时，使用独立的[本地认证联调](tests/integration/README.md)。

## JWT 签发与模型请求头

### 登录服务签发 JWT

签发端使用非对称算法并发布 JWKS，部署默认允许 `RS256`。客户端负责换证和续签，LiteLLM 的 JWT Hook 负责验签和身份校验。

| 位置 | 字段 | 检查 |
| --- | --- | --- |
| Header | `kid` | 本目录的 Hook 要求签名公钥 ID，并据此选取公钥。 |
| Payload | `iss` | 与 `LITELLM_JWT_ISSUER` 一致。 |
| Payload | `aud` | 与 `LITELLM_JWT_AUDIENCE` 一致，模板为 `justdo-litellm`。 |
| Payload | `sub` | LiteLLM 的 `user_id`，并与 `X-User-Account` 一致。 |
| Payload | `iat`、`exp` | 整数时间戳，生命周期不超过部署上限。 |
| Payload | `jti` | 每枚令牌的唯一 ID。 |

`LITELLM_JWT_ALLOW_HTTP_JWKS` 也接受 `1`、`yes`，忽略大小写和首尾空格。它只影响 LiteLLM 获取 JWKS 使用的协议。修改后让所有实例重新加载环境，Docker 需重建 LiteLLM 容器。

`LITELLM_JWT_CLOCK_SKEW_SECONDS` 默认 30 秒。`iat` 最大可为服务端时间加容差，`exp` 最大可为服务端时间加生命周期上限与容差，`exp - iat` 仍受生命周期上限约束。已到期及尚未达到 `nbf` 的令牌立即拒绝。客户端预检使用固定 30 秒容差，各端应同步时钟。令牌有效期也决定了泄露后的可重放时间。

### 模型请求头

强制 Hook `model_headers` 检查推理请求及实时 WebSocket 握手，包括使用 Virtual Key 或 Master Key 的模型请求。

| 请求头 | 格式 |
| --- | --- |
| `X-User-Account` | ASCII 字母开头，总长 9–12 个字符，其余为字母或数字，末尾 6 位为数字，例如 `h00658810`。 |
| `X-Cookie` | 非空，最大 16 KiB，采用 `name=value; name2=value2` 格式。按 RFC 6265 检查键和值，拒绝非 ASCII、控制字符及畸形键值对。 |

每个字段只能出现一次。缺失、重复或格式错误会返回 HTTP 400 或拒绝 WebSocket 握手。该 Hook 跳过管理接口、健康检查、模型列表及信息查询和 OPTIONS 预检。

Cookie 校验只检查格式。JWT 或普通 Key 提供身份凭证。该 Hook 不读取请求正文，也不记录或回显请求头的值。诊断按错误码和请求 ID 进行。见[统一错误码](hooks/ERRORS.md)和 [RFC 6265](https://www.rfc-editor.org/rfc/rfc6265.html#section-4.2.1)。

## Team 与用户分组

### 默认组与首次自动入组

首次初始化使用 `LITELLM_DEFAULT_TEAM_ID=standard` 时，服务创建名为 Default 的默认组。已有组及其预算、限额和模型由管理员维护，初始化会保留这些设置。新建默认组的模型列表为空，管理员在网页选好模型后才能开放调用。

通过 JWT 认证的新用户首次加入默认组，继承该组的成员策略。已有无组用户需要管理员手动处理。默认组 ID 为空时关闭自动入组。初始化不会预设成员或为用户发放 Virtual Key。

### 管理模型、成员和额度

在管理页面为 JWT 用户创建 Team 时，设置 metadata `{"jwt_managed": true}`。每位用户只能有一个符合条件的非 legacy Team。管理员手动开户时可关闭自动生成 Key。

- 在 **Models**、**Budget** 和 **Limits** 配置团队权限与额度。成员继承团队设置，个人预算及限额按需配置。
- 移组时先移除旧组，再加入新组。中间的无组请求会被拒绝。
- 撤权时保留 User 记录并移除成员关系，或将用户放入 blocked 组。删除 User 后，仍持有效组织身份的用户可能被识别为新用户并重新入组。

变更写入原生数据库，等 LiteLLM 授权缓存传播后核对新请求。运行中的模型请求可能继续完成。模型列表变更后，客户端可手动刷新。

## 服务配置

环境变量来自所选子目录的 `.env`，其余参数来自 `config.yaml`。两种部署使用相同的服务默认值。

### 密钥与模型配置

`LITELLM_SALT_KEY` 用于加解密数据库保存的上游模型凭据。新库使用独立随机盐，复用数据库保留原盐。旧服务未设置独立盐时，轮换 Master Key 前可把旧 Master Key 作为盐保留以维持解密。若该旧值曾分发给客户端，仍需另行安排存量凭据重加密。见 [LiteLLM 密钥轮换说明](https://docs.litellm.ai/docs/proxy/master_key_rotations)。

使用独立加密盐时，轮换 Master Key 只需更新服务端的 `LITELLM_MASTER_KEY`，保留加密盐并让所有实例重新加载。Docker 在原部署目录执行 `docker compose up -d --no-deps --force-recreate litellm`，普通机器重启 LiteLLM 服务。

通过 LiteLLM UI 添加模型及其上游凭据。`config.yaml` 加载 JWT Hook，`general_settings.custom_auth_run_common_checks: true` 负责在自定义鉴权成功后继续执行公共模型、预算与限流检查。

### 数据库与请求参数

| 参数 | 默认值 | 作用 |
| --- | --- | --- |
| `general_settings.database_connection_pool_limit` | 4 | 每个 worker 的 Prisma 连接池上限。 |
| `general_settings.database_connection_timeout` | 30 | 等待从 Prisma 池获得连接的秒数。 |
| `general_settings.proxy_batch_write_at` | 60 | 消费用量批量写入间隔，单位为秒。 |
| `litellm_settings.request_timeout` | 1800 | 模型调用的默认超时，单位为秒。 |
| `router_settings.timeout`、`stream_timeout` | 1800 | 普通和流式 Router 调用的默认超时，单位为秒。 |
| `router_settings.num_retries` | 2 | 最多重试次数，实际受错误类型和 Router 策略影响。 |
| `litellm_settings.drop_params` | true | 丢弃上游不支持的参数。 |
| `general_settings.always_include_stream_usage` | true | 尽量在流式响应中返回用量，取决于上游支持。 |

配置里的 `database_url` 必须为 `os.environ/DATABASE_URL`。启动时将 `connection_limit`、`pool_timeout` 覆盖写入进程内的模型数据库 URL，其余参数保留。`.env` 文件和 `LITELLM_ACTIVITY_DATABASE_URL` 不受该过程影响。4 个 worker 的原生池最多 16 个连接，活动池最多另用 16 个。数据库还需为初始化及其他服务预留连接。

超时的具体语义取决于上游适配器。默认值照顾首 token 较慢的模型，流式结束时间和含重试的总时长可能不同。检查网页和单模型、单请求配置是否覆盖这些值。多个 worker 经 Redis 共享用量与限流计数。上线前按目标并发验证 Redis 故障行为、数据库连接池、上游容量和流式请求表现。

### 正文存储与请求头转发

部署开启 `store_prompts_in_spend_logs`、`forward_client_headers_to_llm_api` 和 `litellm_settings.enable_preview_features`。消费明细可包含请求及响应正文。`MAX_STRING_LENGTH_PROMPT_IN_DB` 限制落库的正文字符串长度，示例为 100000。控制数据库访问范围及保留周期。

转发给上游的请求头可包含 `X-User-Account`、`X-Cookie`、`X-ACCESS-JWT`。上游须有权接收这些数据，并受日志访问控制。`user_header_mappings` 把账号映射为 Customer/EndUser，`user_header_name` 为旧式读取路径提供同一字段。JWT 用户身份由签名中的 `sub` 决定，Team 授权仍由 LiteLLM 执行。

## 日志与长期运行

### 程序日志

两种部署共用 `logging.json`。Uvicorn 的启动日志和 Hook 日志包含日期、时间、时区偏移、级别、日志名和进程号。时间采用运行环境的本地时区，Docker 容器通常为 UTC。

Uvicorn 默认记录每个请求的方法、路径和状态码。root 和 Hook 默认使用 INFO。LiteLLM 原生 `LiteLLM`、`LiteLLM Router`、`LiteLLM Proxy` 日志继承 root，启用 `litellm_settings.json_logs` 并关闭 `set_verbose`。小写 `litellm` 配置只管自定义 Hook。每个 worker 还会记录 Hook 与数据库池摘要，显式初始化会记录迁移与 Hook 初始化阶段。

| 运行方式 | 日志去向及轮转 |
| --- | --- |
| 直接运行 `python start.py` | 标准输出和标准错误，通常显示在终端。 |
| Linux `bash start.sh` | 前台和后台都[自动轮转](native/README.md#按大小轮转到文件)，默认每个新文件最多 100 MiB，共保留 5 个文件。 |
| systemd | `journalctl -u litellm` 查询，由 journal 管理轮转和容量。 |
| Docker Compose | 容器标准输出和标准错误，`json-file` 驱动单文件最多 10 MB，最多 3 个文件。已有容器重建后应用配置。 |

Python 启动方式更新部署文件后重启即可应用日志配置。见[原生日志说明](native/README.md#python-直接启动时的日志)。自定义诊断通过[错误码和请求 ID](hooks/ERRORS.md)定位，省略凭据、连接串和请求正文。

### 消费明细与失败记录

| `general_settings` 参数 | 默认值 | 作用 |
| --- | --- | --- |
| `disable_spend_logs` | false | 启用消费明细落库。 |
| `disable_error_logs` | false | 启用失败请求落库。 |
| `maximum_spend_logs_retention_period` | 30d | 消费记录保留期。 |
| `maximum_spend_logs_retention_interval` | 1d | 消费记录清理间隔。 |

清理覆盖 `LiteLLM_SpendLogs` 及关联工具索引。`LiteLLM_ErrorLogs` 需要独立的数据库维护任务。修改保留配置后重启服务，首次清理通常在启动约 24 小时后执行，积压可能需分多轮清理。PostgreSQL 可将释放的空间继续用于写入。

批量写入可能延迟消费明细和失败记录的显示，异常退出可能丢失未落库批次。请求头 Hook 在进入 LiteLLM 前拒绝的请求，按应用日志中的错误码及请求 ID 排查。

## 用户活动记录

新版客户端可用同一短期 JWT 调用 `POST /user/activity`。服务端先执行 JWT 和受管 Team 校验，正文 `user_id` 必须等于 JWT 的 `sub`。存储阶段锁定已有 `LiteLLM_UserTable` 行，事务内合并 `metadata.user_activity` 并保留其他 metadata。活动存储本身只更新已有用户，找不到记录返回 404。前置 JWT 认证仍执行已有的自动开户及默认入组逻辑。活动不改变模型权限。消费记录仍以原生 `end_user_id` 和 Customer 映射归属，管理页面可按 EndUser 筛选。

### 请求格式与存储

请求顶层包含四个字段 `event_id`（UUID）、`user_id`、`event_type`、`metadata`。`event_type` 接受 `[a-z][a-z0-9._-]{0,63}`。`usage.snapshot` 用于当前客户端的用量快照，既有 `startup`、`heartbeat`、`login` 仍可上报。`loginTime`、`clientTime` 由客户端声明，活动统计用数据库接收时间。

```json
{
  "event_id": "822f78cc-bd26-4e13-a42a-b45060a330da",
  "user_id": "h00658810",
  "event_type": "usage.snapshot",
  "metadata": {
    "userName": "Example User",
    "clientTime": "2026-11-05T10:00:00Z"
  }
}
```

请求正文上限为 8 KiB。`metadata` 是 JSON 对象，支持嵌套对象、数组、字符串、布尔、null 和有限数值。根深度为 0，最大 6 层、256 个节点、128 个对象键，单键最多 128 字符，单字符串最多 2048 字符。拒绝额外顶层字段、任意层级的明确凭据字段、畸形 Unicode、U+0000 及超界结构，返回受控 400/413。

`LITELLM_ACTIVITY_DATABASE_URL` 使用 asyncpg 的 PostgreSQL URI，指向模型数据库，省略 Prisma 专用的 `schema`、`connection_limit`、`pool_timeout`。默认 schema 为 public。运行账号需要对 User 表执行 SELECT 及 metadata UPDATE，活动存储无需额外列或 INSERT 权限。表结构或原生 metadata 类型异常时，先处理原生 schema。

```sql
SELECT user_id, user_alias, metadata->'user_activity' AS activity
FROM public."LiteLLM_UserTable";
```

服务端保存最近 256 个事件 ID 用于去重，并保留最近 90 个有活动的 UTC 接收日期。`latest_event_type` 保存最近事件类型。`startup`、`login` 按既有规则处理专属计数，接收次数不能当作设备真实启动次数。其他自定义事件及数值作为快照保存。

### 客户端采集与发送

应用启动就绪至少 15 分钟后择空闲采集。此时需要已有 Gateway 连接、没有已知活动运行，系统至少 60 秒无输入。每个客户端数据目录按北京时间每天最多 3 个窗口，间隔至少 6 小时。窗口在 Main KV 预留，准备失败、快照无变化或网络失败均消耗机会。应用重启和切换账号保留窗口状态。

每个窗口最多一次 `sessions.usage` 查询和一次 HTTP 请求。查询读取最近 7 个北京时间日期的本机活跃原生会话数及已记录输入、输出和总 Token，通过原生的 `costDaily` 和各 creator 的日期 cohort 取得聚合数据。统计覆盖所有模型并包含子任务等原生实例，按实例及日期去重，范围是当前数据目录。客户端只取有界数字。缺少统计时跳过，确认空统计时上报零。缓存可能在后台刷新，客户端无需轮询。

快照保存到 `UserTable.metadata.user_activity.metadata`。`usage` 示例中的 `daily` 最多 7 条。

```json
{
  "usage": {
    "timeZone": "Asia/Shanghai",
    "collectedAt": 1793836800000,
    "cacheStatus": "fresh",
    "updatedAt": 1793836799000,
    "daily": [
      {"date": "2026-11-05", "sessionCount": 3, "inputTokens": 400, "outputTokens": 200, "totalTokens": 600}
    ]
  }
}
```

发送前获取当前 JWT。新窗口生成新事件 ID 并采集新快照，同一个 ID 的正文固定。客户端禁止重定向，收到有界读取的 `{"ok":true}` 才保存成功指纹。相同快照 24 小时内跳过发送，动态时间不参与指纹计算。400/404/405/413/415/422/501 或未确认的成功响应至少冷却 24 小时，其他故障等待下一合格窗口。客户端只记录受控错误，退出时取消请求。

保存结果是最后一次客户端快照，供活动查看。原生消费由 LiteLLM 单独统计，内置模型可查 DailyUserSpend。客户端只上报已记录的 Token，缺失值不会被估算，也不会进入原生账单。

### 分批升级与失败隔离

活动上报是可选流程，登录、模型目录和聊天可继续运行。旧 `/customer/activity` 和旧共享活动令牌已退役。客户端可先升级，遇到旧服务不支持接口或字段时按冷却规则延后，待服务更新后在下一个合格窗口再探测。客户端不持久排队或跨重启补发旧快照，退出时无需等待网络。开发环境 API Key 模式只验证模型调用。

## 开发与验证

### Hook 开发

`register.py` 集中注册 `hooks/` 下的 Hook，`start.py` 负责启动和初始化。通过 `LITELLM_HOOKS` 启用可选 Hook，模板默认开启 `activity`。空值关闭可选 Hook，JWT 认证与模型请求头校验始终启用。开发与测试入口见 [Hook 指南](hooks/README.md)。

`hooks/jwt_auth/dispatch.py` 使用当前锁定 LiteLLM 版本的原生认证回调入口处理 JWT 和普通 Key。LiteLLM 版本升级前须重新验证回调与授权行为。

### 上线验证

在安装锁定依赖的 Python 环境中，从 `deploy/litellm` 执行 `python -m pytest -q tests`。真实 SQL 测试使用 `LITELLM_TEST_DATABASE_URL` 指向测试数据库，通过临时表验证，缺少该设置时跳过。生产登录、数据库升级及千级并发需要在预发布环境验证。

- 用 JWT 验证受管 Team 的模型列表、模型调用、跨组模型拒绝、blocked、预算及 RPM/TPM。
- 验证签名、issuer、audience、sub 或账号请求头错误被拒绝，带有无效 JWT 的请求不会回退到普通 Key。
- 如果签发了 [Virtual Key](#按需签发-virtual-key)，用它验证模型范围和额度，确认到期或封禁后新的推理请求被拒绝。
- 按请求 ID 关联认证失败，核对自定义诊断未记录 JWT、Cookie、Authorization 或 Master Key 明文。上游转发与正文落库范围见[正文存储与请求头转发](#正文存储与请求头转发)。
