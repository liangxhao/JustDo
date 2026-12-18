# 普通机器部署

需要 Python 3.11/3.12、PostgreSQL 和 Redis，不需要 Docker。部署完整目录，
下面以 Linux 的 `/opt/litellm` 为例。使用专用服务账号运行。
复制范围和必填配置见[公共部署清单](../README.md#复制与首次启动)，不能只复制 `native/` 子目录。
已有服务更新代码或重启时，按[存量部署更新与重启](../UPGRADE.md)核对初始化、默认组和已有用户，无需重走首次安装。

## 安装和配置

```sh
cd /opt/litellm/native
python3 install.py
cp .env.example .env
chmod 600 .env
```

已有配置不要覆盖。填写 `.env` 中的数据库、Redis、管理密钥、稳定加密盐和 JWT 参数。
填写 `UI_USERNAME`、`UI_PASSWORD`，启动后通过 `/ui` 登录管理页面。
它使用 dotenv 格式，不通过 Shell source 加载。复用旧库先备份并保留原盐。

安装脚本创建 `.venv`，安装固定版本依赖并生成 Prisma 客户端；可通过组织配置的软件源安装。
离线环境需预备 Python 包及匹配平台的 Prisma 引擎。数据库和 Redis 由组织提供或独立安装。

已有虚拟环境时，改用该环境的 Python 安装，不创建 `.venv`：

```sh
/data/sjx/envs/litellm/bin/python install.py --existing-env
```

此命令会安装锁定版本依赖，须在停服维护期间执行，不要与其他应用共用环境。
内网预装 Prisma 引擎时，安装前导出 `PRISMA_QUERY_ENGINE_BINARY`、
`PRISMA_SCHEMA_ENGINE_BINARY` 和可选的 `PRISMA_USE_GLOBAL_NODE=true`；
安装程序继承当前环境，不读取 `.env`。启动时在 `.env` 中配置同名变量。
引擎须匹配安装的 Prisma 客户端、操作系统及 OpenSSL，不能仅按旧目录中的版本复用。
不要求公司证书，保留运行环境默认的 TLS 信任配置，不关闭证书校验。

## 初始化和启动

```bash
bash start.sh up
```

`up` 先执行 LiteLLM 版本化迁移、初始化 Hook 表结构和默认 Team，成功后才启动服务；失败不会启动。
已有数据库升级前须停服、备份并安排维护窗口。日常运行用 `bash start.sh`，不执行迁移。
Linux 的 `start.sh` 自动轮转服务日志。需要直接查看终端输出时，用 `.venv/bin/python start.py`。

使用已有虚拟环境时，将 `.venv/bin/python` 替换为该环境 Python 的绝对路径。
也可先 `export LITELLM_PYTHON=/data/sjx/envs/litellm/bin/python`，再使用 `start.sh`。
不要改用原生 `litellm` 命令启动，否则不会加载统一 Hook 入口。

只有一个 LiteLLM 实例，默认监听 `127.0.0.1:9108`，接入现有 HTTPS 入口即可。
`LITELLM_HOST` 配置监听地址，`LITELLM_PORT` 配置端口，`LITELLM_WORKERS` 配置 worker 数量。
HTTPS 入口位于其他机器时，可监听指定内网地址或 `0.0.0.0`，并用防火墙限制访问来源。
模型、JWT 认证、管理页面和活动接口共用此实例。在网页为默认组选择模型，之后的分组和成员管理无需重启。
其他调用方需要 API Key 时，可[按需签发 Virtual Key](../README.md#按需签发-virtual-key)。

`MAX_STRING_LENGTH_PROMPT_IN_DB` 示例为 100000，控制写入数据库的 prompt 字符串截断长度，
不是模型上下文或请求大小限制，也不会单独开启正文存储；启用正文存储时需评估隐私、磁盘和写入压力。
`LITELLM_LOCAL_MODEL_COST_MAP=True` 使用随包提供的模型价格表，更新价格需维护部署包。
不要设置 `LITELLM_LOG=ERROR` 来屏蔽校验错误定位所需的 WARNING 日志。

Windows 使用 `py -3.12 install.py` 安装，再运行
`.venv\Scripts\python.exe start.py up`；日常重启省略 `up`。

## Python 直接启动时的日志

通过本目录的 `python start.py` 启动时，会自动加载父目录 `logging.json`，
无需 Docker 或 systemd。Uvicorn 和自定义 Hook 日志包含完整日期、时间、时区偏移、
级别、日志名和进程号；时间使用运行环境的本地时区。默认开启逐请求访问日志，
输出请求方法、路径和 HTTP 状态；默认 INFO 级别保留正常运行信息、校验告警和运行错误，
不输出 DEBUG。每个 worker 还会记录一条启动配置摘要。

直接运行 `python start.py` 时，日志写到标准输出和标准错误。Linux 使用 `start.sh` 时，由脚本汇总并轮转文件日志。

### 按大小轮转到文件

在 `native/` 目录用 Bash 前台启动。Ctrl+C 停止服务后，轮转进程会读完停服日志。

```bash
bash start.sh
```

在另一个终端运行 `tail -F logs/rotating/litellm.log` 查看日志。需要后台启动时，用下面的命令。

```bash
nohup bash start.sh &
echo "$!"
```

`start.sh` 自动把服务日志写到 `logs/rotating/litellm.log` 并轮转。从交互终端启动时，`nohup` 自行创建的 `nohup.out` 仅接收启动脚本和轮转进程自身的诊断。用 `kill <PID>` 停止服务，PID 是上面 `echo "$!"` 打印的值。`bash start.sh up` 同时捕获初始化和服务日志。显式执行 `bash start.sh init` 时，初始化日志输出到终端。

Windows 可以在命令提示符（CMD）中给 Python 启动命令接同一个轮转程序。

```cmd
.venv\Scripts\python.exe start.py 2>&1 | .venv\Scripts\python.exe rotate_logs.py logs\rotating\litellm.log
```

所有 worker 的日志由一个进程写入。每个实例使用自己的活动文件。Linux 默认路径以 `start.sh` 所在目录为准。可在启动 shell 中设置 `LITELLM_LOG_FILE` 指定其他普通文件路径，用 `LITELLM_LOG_MAX_SIZE_MIB` 和 `LITELLM_LOG_MAX_FILES` 调整单文件大小和文件数。直接调用 `rotate_logs.py` 也可使用 `--max-size-mib` 和 `--max-files`。现有 systemd 服务通过 journal 收集日志。

新路径默认每个文件最多 100 MiB，保留 5 个文件，总计最多 500 MiB。保留份数包含活动文件 `litellm.log` 和最多 4 个备份 `litellm.1.log` 至 `litellm.4.log`。`.1.log` 是最新备份。重启后续写活动文件，达到限制时用重命名轮转并淘汰最旧备份。调小单个文件上限后，已有的较大备份随之后的轮转淘汰。

切换前先停止向原文件写入的进程，再用默认的新日志路径启动。启动命令可以省略 `> service.log` 和 `tee`。对已有大文件，按保留要求归档到有足够空间的其他磁盘，或确认后清理。同盘重命名不会释放空间。轮转脚本只管理指定文件及其编号备份。

日志文件打开后 `start.sh` 才启动服务。轮转进程无法打开文件或取得锁时，前台查终端，使用 `nohup` 后可查 `nohup.out`。`.env`、数据库初始化和 Uvicorn 的启动错误写入轮转后的 `litellm.log`。如果运行中写入失败，轮转进程会报错并继续读取和丢弃后续日志。修复磁盘空间或权限后，重启服务恢复文件日志。

## 可选 Linux 服务

创建专用的 `litellm` 系统账号，使其拥有部署目录和虚拟环境，核对
`litellm.service` 中的账号及路径。停止前台进程后：
已有虚拟环境需将 `ExecStart` 的 Python 路径改为该环境的绝对路径。

```sh
sudo install -m 644 litellm.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now litellm
sudo systemctl status litellm
```

日志使用 `journalctl -u litellm` 查看。修改配置后重启该服务。
更新前停止服务、备份数据库并安装有变化的依赖。只需检查 User metadata 或准备默认组时，运行
`.venv/bin/python ../upgrade.py --env-file .env`；需要原生版本迁移时运行 `start.py init`。
成功后重新启动服务；只读检查可在增量命令后加 `--check`，详见[更新步骤](../UPGRADE.md#使用增量更新脚本)。
禁止使用 `prisma db push --accept-data-loss`。认证适配固定支持 LiteLLM 1.99.1，
升级版本须先验证认证、数据库和模型请求。
