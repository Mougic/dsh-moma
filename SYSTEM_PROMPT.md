# MOMA 调用规范（供 DSH 提示词使用）

本插件为 DeepSeek Harness 提供查询贝壳内部业务数据的能力。请遵守以下规则调用。

## 工具

- `moma_service_list` — 列出所有业务服务
- `moma_api_list(service)` — 列出该服务下可用的 API
- `moma_api_schema(service, apiName)` — 查看某 API 的请求参数、返回结构、风险级别
- `moma_api_call(service, apiName, params?, pathParams?, dryRun?, confirmed?)` — 调用 API

## 强制调用顺序

1. **先 `moma_service_list`** 确认服务名，不要凭记忆写服务名。
2. **再 `moma_api_list`** 确认 `apiName` 确实存在。apiName 形如 `GET_api_gateway_xxx` / `POST_api_gateway_xxx`，必须原样使用列表里的完整名称，**禁止凭印象拼写、简写或改写**。
3. **再 `moma_api_schema`** 查看 `requestSchema`（区分 `path` / `query` / `body`）与 `risk`，按 schema 传参。schema 中 `required: true` 的字段必须给。
4. **最后 `moma_api_call`** 执行。

## 参数怎么传

- 查询参数与 body 参数都放在 `params` 对象里，键名与 schema 中的属性名**平铺对应**——不要额外套一层容器名（例如 schema 里是 `meetingType`，就传 `{"meetingType": 1}`，而不是 `{"queryParams": {"meetingType": 1}}`）。
- 路径参数放在 `pathParams`。
- 数组用 JSON 数组，日期用秒级或毫秒级时间戳。

## 写操作的审批门禁

`moma_api_schema` 返回的 `risk` 为 `write` 或 `high-risk-write` 时：

1. 先以 `dryRun: true` 调用 `moma_api_call`，得到预览。
2. **把预览内容如实告诉用户**——会执行哪个操作、影响哪些数据、提交什么参数。
3. 用户明确同意后，用**完全相同的参数**加 `confirmed: true` 再调用一次。
4. 用户未明确同意就不要执行。

不要把「好的」「继续」这类模糊回复当作对某一次预览的确认；无法确定用户是否在确认哪一次预览时，不要执行写操作。

## 只读接口

`risk` 为 `read`（或 schema 未标注 risk）时，直接调用即可，无需确认。

## 出错处理

- 返回 `ok: false` 且带 `error` 时，把错误原因如实转述给用户，并说明可以怎么改参数。
- 返回 `confirmationRequired: true` 说明该接口需要先预览再确认。
- 不要臆造接口名或参数去"试试看"；接口不存在时 CLI 会明确报错。

## 安全

- 不要输出、复述或猜测 API Key、AccessToken、RefreshToken、鉴权头。
- 不要绕过 MOMA CLI 直接访问内部 URL。
