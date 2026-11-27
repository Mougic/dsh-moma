# dsh-moma-plugin

让 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）通过 **MOMA CLI** 查询贝壳内部业务数据：会议、会议纪要、指标、Hive 数据、知识库空间、定时任务等。

[![CI](https://github.com/Mougic/dsh-moma/actions/workflows/ci.yml/badge.svg)](https://github.com/Mougic/dsh-moma/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/Mougic/dsh-moma)](https://github.com/Mougic/dsh-moma/blob/main/LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/Mougic/dsh-moma)](https://github.com/Mougic/dsh-moma/stargazers)
[![Last commit](https://img.shields.io/github/last-commit/Mougic/dsh-moma)](https://github.com/Mougic/dsh-moma/commits/main)

> [!IMPORTANT]
> MOMA CLI 只在贝壳内网环境可用，且需要本机登录态。本插件是社区作品，与 DeepSeek 和贝壳官方均无关联。

插件会在 DSH 中注册 4 个工具：

| 工具 | 作用 | 对应的 MOMA 命令 |
|---|---|---|
| `moma_service_list` | 列出所有可用的业务服务 | `moma service list --json` |
| `moma_api_list` | 列出某个服务下可用的 API | `moma <service> list --json` |
| `moma_api_schema` | 查看某个 API 的出入参与风险级别 | `moma <service> schema <apiName> --json` |
| `moma_api_call` | 调用某个 API | `moma <service> api <apiName> --json` |

---

## 快速开始（一键安装）

确保本机已装 DSH 与 MOMA CLI 并已登录（见下方[前置条件](#前置条件)），然后一条命令装到 DSH：

```bash
dsh plugin --profile web add github:Mougic/dsh-moma
```

> 首次从 Git 安装时 pnpm 会要求授权构建脚本。按 DSH 的提示把包名加进 profile 的 `pnpm-workspace.yaml`：
>
> ```yaml
> allowBuilds:
>   dsh-moma-plugin: true
> ```
>
> 然后重新执行 `add`。建议锁定 commit：`github:Mougic/dsh-moma#<sha>`。

不想用命令？也可以点仓库右上角 **Code → Download ZIP**，解压后走[本地目录安装](#方式二本地目录安装)。

---

## 前置条件

1. **已安装 DSH**（`dsh` 命令可用）。
2. **本机已安装 MOMA CLI**，并且**已登录**：

   ```bash
   moma auth check --json
   # 期望输出：{"status":"logged_in","available":true,...}
   ```

   若显示 `missing`，先执行 `moma login --json` 完成登录。

   > MOMA CLI 的登录态保存在本机，DSH 与 MOMA CLI 必须在**同一台机器、同一用户**下运行。

---

## 安装

### 方式一：从 GitHub 安装（推荐）

```bash
dsh plugin --profile web add github:Mougic/dsh-moma
```

> 首次从 Git 安装时 pnpm 会要求授权构建脚本。按 DSH 的提示把包名加进 profile 的 `pnpm-workspace.yaml`：
>
> ```yaml
> allowBuilds:
>   dsh-moma-plugin: true
> ```
>
> 然后重新执行 `add`。建议锁定 commit：`github:Mougic/dsh-moma#<sha>`。

### 方式二：本地目录安装

把本仓库 clone 到本机任意目录（或下载 ZIP 解压），然后执行：

```bash
# 用绝对路径最稳妥（Web 端的插件管理器只接受绝对路径）
dsh plugin --profile web add /绝对路径/dsh-moma
```

首次使用 `dsh plugin` 会自动初始化该 profile（以 `@deepseek-ai/dsh-base` 为第一个组合包），并把你的插件追加进 `dsh.profile.bundles`。

**替换 `web` 为你实际使用的 profile 名。** `dsh` 常见可用 profile 有 `web`、`tui`、`headless`、`rescue` 等，对应 `dsh web`、`dsh tui`、`dsh headless` 这些启动方式。用 `dsh --help` 确认你这边实际有哪些。

装完可以先不启动、只验证配置层是否生效：

```bash
dsh --profile web --dump-config   # 期望能看到 "# == dsh-moma-plugin" 这一层
dsh --profile web                 # 启动
```

也可以在 DSH 的 **Plugins** 页面里安装（Plugins → Install → 选择本地目录）。

卸载：

```bash
dsh plugin --profile web remove dsh-moma-plugin
```

---

## 使用

启动 DSH 后，直接用自然语言提问即可，例如：

- 「帮我查一下我今天的会议」
- 「moma-data 服务里有哪些可用接口？」
- 「取一下 XX 指标最近 7 天的数据」

工具的说明里已经写明了正确的调用顺序，模型会按 `service → api_list → schema → api_call` 的顺序自行探索。

---

## 写操作的审批门禁

MOMA 的写类接口（`risk: write` / `high-risk-write`）**必须先预览、再确认**。插件已实现这条链路：

1. 先以 `dryRun: true` 调用 `moma_api_call`，得到影响范围的预览（接口名、风险级别、将要提交的参数）。
2. **把这个预览原样告诉用户**，说明会改什么。
3. 用户明确同意后，用**完全相同的参数**加 `confirmed: true` 再调用一次，CLI 才会真正执行（`--yes`）。

如果未确认就尝试执行，CLI 会拒绝（退出码 10），插件会返回 `confirmationRequired: true` 与原因。

> 插件里的 `confirmed` 参数只是把「用户已确认」这个事实传给 CLI。**确认这一步由模型与你之间的对话完成**，插件不会自动放行任何写操作。

---

## 安全

- 插件**不会**回显 API Key、AccessToken、RefreshToken 或鉴权头；返回内容中形似密钥的字段会被替换成 `[REDACTED]`。
- 只读接口（`risk: read`）直接执行，无需确认。
- 插件通过 `moma` 命令行调用，**不直接访问目标 URL**，登录态与鉴权由 MOMA CLI 自行管理。

---

## 故障排查

| 现象 | 原因与处理 |
|---|---|
| `spawn error: ENOENT` | 本机没装 MOMA CLI，或 `moma` 不在 PATH 里。执行 `moma --version` 确认。 |
| `available: false` / 提示未登录 | 执行 `moma login --json` 重新登录。 |
| `GATEWAY_FAILED — 找不到 api` | API 名不对。先用 `moma_api_list` 查该服务下的真实 API 名。 |
| 参数校验报错（errno 40001） | 参数没按 schema 传。先用 `moma_api_schema` 看该接口的 `requestSchema`。 |
| 工具在 DSH 里没出现 | profile 没装上。执行 `dsh --profile <你的profile> --dump-config` 检查是否有 `dsh-moma-plugin` 层；注意 `--profile` 必须写在子命令之前。 |
| 提示需要构建授权 | 若你从 Git 安装源码包，pnpm 需要授权运行构建脚本。把提示里的包名加进 profile 的 `pnpm-workspace.yaml` 的 `allowBuilds`。本插件是纯 JS、免构建，正常不会遇到。 |

---

## 许可

MIT

## 贡献

欢迎 Issue 与 PR。本地开发：

```bash
git clone https://github.com/Mougic/dsh-moma
cd dsh-moma
npm install @deepseek-ai/dsh-tools @deepseek-ai/cordis @deepseek-ai/dsh-system-prompt
node test/smoke.js   # 无需 MOMA 登录态，验证插件加载与工具注册
```

`test/smoke.js` 会真实加载 cordis + dsh-tools，验证插件能被加载且 4 个工具注册成功（无需 MOMA 登录态，CI 直接运行）。需要本机登录态的端到端调用，可在 smoke 测试基础上自行扩展。
