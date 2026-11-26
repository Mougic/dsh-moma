# Changelog

## 0.1.0 (2026-11-25)

首个发布版本。

- 注册 4 个工具：`moma_service_list`、`moma_api_list`、`moma_api_schema`、`moma_api_call`
- 写操作审批门禁：`dryRun` 预览 → 用户确认 → `confirmed` 执行（对应 CLI 的 `--dry-run` / `--yes`）
- 输出内容自动脱敏（API Key / token / 鉴权头等形似密钥的字段替换为 `[REDACTED]`）
- 业务错误（errno≠0）与 CLI 层错误（stderr）统一归入 `error` 字段返回
- GET 接口查询参数平铺传递，POST 接口走 body
