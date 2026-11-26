/**
 * dsh-moma-plugin — 让 DeepSeek Harness 通过 MOMA CLI 查询贝壳内部业务数据。
 *
 * 注册四个工具：
 *   moma_service_list  列出 MOMA 支持的服务
 *   moma_api_list      列出某个服务下可用的 API
 *   moma_api_schema    查看某个 API 的出入参与风险级别
 *   moma_api_call      调用某个 API
 *
 * 设计约束（与 MOMA Skills 的调用规范一致）：
 *   - 调用业务 API 前必须先 list + schema 确认，禁止臆造 API 名与参数
 *   - 写操作（risk=write / high-risk-write）必须先 dry-run 预览并经用户确认
 *   - 绝不回显 token / API Key / 鉴权头
 */
import { spawn } from 'node:child_process'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'dsh-moma-plugin'

/** 声明依赖：cordis 会等工具注册表就绪后再加载本插件。 */
export const inject = ['tools']

/** MOMA CLI 可执行文件名。 */
const MOMA_BIN = 'moma'

/** 命令超时（毫秒）。取数类接口可能较慢，给足时间。 */
const DEFAULT_TIMEOUT_MS = 120000

/** stdout/stderr 采集上限。 */
const MAX_STDOUT_BYTES = 4 * 1024 * 1024
const MAX_STDERR_BYTES = 1024 * 1024

/** 视图中需要脱敏的敏感字段。 */
const SECRET_KEY_PATTERN = /(api[-_]?key|access[-_]?token|refresh[-_]?token|authorization|moma[-_]?token|moma[-_]?auth|password|secret)/i

/**
 * 脱敏：把 JSON 里形似密钥的字段替换掉，防止经由工具结果泄露到对话或日志。
 */
function redactSecrets(value) {
  if (Array.isArray(value)) return value.map(redactSecrets)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY_PATTERN.test(k) ? '[REDACTED]' : redactSecrets(v)
    }
    return out
  }
  return value
}

/** 尝试把 stdout 解析成 JSON，失败则返回原始文本。 */
function parseJson(text) {
  const trimmed = text.trim()
  if (!trimmed) return null
  if (!/^[[{"]/.test(trimmed)) return trimmed
  try {
    return redactSecrets(JSON.parse(trimmed))
  } catch {
    return trimmed
  }
}

/**
 * 以顶层进程执行 moma 命令。
 *
 * 刻意不用 DSH 的 ctx.subprocess 服务，而是直接 spawn：
 * ctx.subprocess 会把父进程环境里的凭据类变量和所有 DSH_* 变量剥掉，
 * 而 MOMA CLI 的登录态依赖本机的凭据存储/环境变量，剥掉后反而无法认证。
 * 直接 spawn 保留用户本机环境，MOMA CLI 自行按其规则管理登录态。
 */
function runMoma(args, cwd, timeoutMs, signal) {
  return new Promise((resolve) => {
    const child = spawn(MOMA_BIN, args, {
      cwd,
      env: process.env,
      shell: false,
      windowsHide: true,
    })

    let stdout = ''
    let stderr = ''
    let stdoutBytes = 0
    let stderrBytes = 0
    let timedOut = false
    let settled = false

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
    }, timeoutMs)

    const onAbort = () => {
      child.kill('SIGTERM')
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true })

    const finish = (exitCode) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      resolve({ exitCode, stdout, stderr, timedOut })
    }

    if (child.stdout) {
      child.stdout.on('data', (chunk) => {
        if (stdoutBytes >= MAX_STDOUT_BYTES) return
        stdoutBytes += chunk.length
        stdout += chunk.toString('utf8')
      })
    }
    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        if (stderrBytes >= MAX_STDERR_BYTES) return
        stderrBytes += chunk.length
        stderr += chunk.toString('utf8')
      })
    }

    child.on('error', (err) => {
      stderr += `\n[spawn error] ${err.message}`
      finish(-1)
    })
    child.on('close', (code) => finish(code === null ? -1 : code))
  })
}

/**
 * 把参数对象转成 MOMA CLI 的查询串格式（key1=v1&key2=v2）。
 *
 * MOMA 网关的查询参数是平铺的：schema 里 requestSchema.query[].schema 的
 * 属性直接对应查询串的键，不额外套一层容器名。所以这里递归展开嵌套对象；
 * 数组则序列化为 JSON 字符串，因为网关按字符串接收。
 */
function toQueryString(params, prefix) {
  const parts = []
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue
    const name = prefix ? `${prefix}.${key}` : key
    if (Array.isArray(value)) {
      parts.push(`${encodeURIComponent(name)}=${encodeURIComponent(JSON.stringify(value))}`)
    } else if (typeof value === 'object') {
      parts.push(toQueryString(value, name))
    } else {
      parts.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`)
    }
  }
  return parts.filter(Boolean).join('&')
}

/** 从 stdout/stderr 的结构化内容里识别 MOMA 的错误。 */
function extractError(payload) {
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    if ('error' in payload) {
      const err = payload.error
      if (err && typeof err === 'object') {
        const parts = [err.type, err.message, err.hint].filter(Boolean)
        if (parts.length) return parts.join(' — ')
      }
    }
    if (payload.status === 'error' || payload.code) {
      const parts = [payload.code, payload.message, payload.hint].filter(Boolean)
      if (parts.length) return parts.join(' — ')
    }
    // 业务层错误：网关正常响应，但业务返回了错误码。
    if (typeof payload.errno === 'number' && payload.errno !== 0) {
      const parts = [payload.errmsg, payload.hint].filter(Boolean)
      return `errno ${payload.errno}${parts.length ? ' — ' + parts.join(' — ') : ''}`
    }
  }
  return undefined
}

/**
 * CLI 层错误通常打在 stderr 上，stdout 可能为空。
 * 把 stderr 也解析进来，避免错误信息被吞掉。
 */
function extractStderrError(stderr) {
  const trimmed = stderr.trim()
  if (!trimmed) return undefined
  const parsed = parseJson(trimmed)
  const structured = extractError(parsed)
  if (structured) return structured
  return trimmed.slice(0, 2000)
}

const SERVICE_LIST_DESCRIPTION = `列出 MOMA CLI 支持的所有业务服务（service）。

用法：调用后你会得到服务名与说明，例如 moma-meeting（会议）、moma-data（指标/Hive）、
moma-space（知识库）、moma-schedule（定时任务）等。选服务后再用 moma_api_list 查该服务下的 API。`

const API_LIST_DESCRIPTION = `列出指定 MOMA 服务下所有可用的 API 名称。

用法：先调用 moma_service_list 确认服务名，再调用本工具。
返回的 API 名称是调用 moma_api_call 时唯一合法的 apiName，禁止凭印象拼写或改写。`

const API_SCHEMA_DESCRIPTION = `查看 MOMA 某个 API 的请求参数、返回结构与风险级别（read / write / high-risk-write）。

用法：调用 moma_api_call 前先用本工具确认参数怎么传，不要凭猜测拼参数。
如果 schema 显示 risk 为 write 或 high-risk-write，请先以 dryRun=true 调用 moma_api_call 预览，
向用户说明影响并获得明确确认后，再执行真实调用。`

const API_CALL_DESCRIPTION = `调用 MOMA 的某个业务 API 并返回结果。

调用前必须做到两点，否则结果不可信：
1. 先用 moma_api_list 确认 apiName 确实存在于该服务的可用列表中；
2. 先用 moma_api_schema 查看该 apiName 的请求参数与返回结构，按 schema 传参。

参数：
- service：服务名，如 moma-meeting、moma-data
- apiName：完整 API 名称
- params：请求参数对象。GET 接口的查询参数也放这里，CLI 会转成 -q 查询串；
  POST 接口放 body，CLI 会转成 -d JSON。schema 里标注 required 的字段必须给。
- dryRun：预览模式。对写入类接口，先设 true 看影响范围，确认无误后再用 false 真正执行。

安全：写操作接口在未加 --yes 时会被 CLI 拒绝（退出码 10），此时请改用 dryRun 先看效果，
再在用户明确同意后执行。`

/** 工具输出统一用 JSON 文本呈现，便于模型解析。 */
function renderJson(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

export function apply(ctx) {
  const cwd = process.cwd()

  ctx.tools.register(
    defineTool({
      name: 'moma_service_list',
      description: SERVICE_LIST_DESCRIPTION,
      parameters: {},
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            exitCode: { type: 'number' },
            ok: { type: 'boolean' },
            services: { type: 'json' },
            error: { type: 'string' },
          },
        },
        render: renderJson,
      },
      async execute(_args, exec) {
        const result = await runMoma(['service', 'list', '--json'], cwd, DEFAULT_TIMEOUT_MS, exec.signal)
        const parsed = parseJson(result.stdout)
        const error = extractError(parsed) ?? extractStderrError(result.stderr)
        const services = Array.isArray(parsed) ? parsed : parsed

        return {
          exitCode: result.exitCode,
          ok: result.exitCode === 0 && !error,
          services,
          ...(error ? { error } : {}),
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'moma_api_list',
      description: API_LIST_DESCRIPTION,
      parameters: {
        service: {
          type: 'string',
          required: true,
          description: '服务名，例如 moma-meeting。调用前先用 moma_service_list 确认。',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            exitCode: { type: 'number' },
            ok: { type: 'boolean' },
            service: { type: 'string' },
            apis: { type: 'json' },
            error: { type: 'string' },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        const result = await runMoma([args.service, 'list', '--json'], cwd, DEFAULT_TIMEOUT_MS, exec.signal)
        const parsed = parseJson(result.stdout)
        const error = extractError(parsed) ?? extractStderrError(result.stderr)

        return {
          exitCode: result.exitCode,
          ok: result.exitCode === 0 && !error,
          service: args.service,
          apis: parsed,
          ...(error ? { error } : {}),
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'moma_api_schema',
      description: API_SCHEMA_DESCRIPTION,
      parameters: {
        service: {
          type: 'string',
          required: true,
          description: '服务名，例如 moma-meeting。',
        },
        apiName: {
          type: 'string',
          required: true,
          description: '完整 API 名称，必须来自 moma_api_list 的返回。',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            exitCode: { type: 'number' },
            ok: { type: 'boolean' },
            service: { type: 'string' },
            apiName: { type: 'string' },
            schema: { type: 'json' },
            error: { type: 'string' },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        const result = await runMoma(
          [args.service, 'schema', args.apiName, '--json'],
          cwd,
          DEFAULT_TIMEOUT_MS,
          exec.signal,
        )
        const parsed = parseJson(result.stdout)
        const error = extractError(parsed) ?? extractStderrError(result.stderr)

        return {
          exitCode: result.exitCode,
          ok: result.exitCode === 0 && !error,
          service: args.service,
          apiName: args.apiName,
          schema: parsed,
          ...(error ? { error } : {}),
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'moma_api_call',
      description: API_CALL_DESCRIPTION,
      parameters: {
        service: {
          type: 'string',
          required: true,
          description: '服务名，例如 moma-meeting。',
        },
        apiName: {
          type: 'string',
          required: true,
          description: '完整 API 名称，必须来自 moma_api_list。',
        },
        params: {
          type: 'object',
          additionalProperties: true,
          properties: {},
          description:
            '请求参数。GET 接口的查询参数与 POST 接口的 body 都放这里。GET 接口的参数会被转成查询串，POST 接口会被转成 JSON body。',
        },
        pathParams: {
          type: 'object',
          additionalProperties: true,
          properties: {},
          description: '路径参数（仅当 schema 的 path 段非空时使用）。',
        },
        dryRun: {
          type: 'boolean',
          description:
            '写入类接口先设 true 生成预览（不发起真实请求）。预览结果向用户说明并得到明确确认后，用完全相同的参数加 confirmed=true 执行。',
        },
        confirmed: {
          type: 'boolean',
          description:
            '用户已明确确认本次写入操作时设为 true，CLI 才会真正执行。只在 dryRun 预览并获确认后使用。',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            exitCode: { type: 'number' },
            ok: { type: 'boolean' },
            service: { type: 'string' },
            apiName: { type: 'string' },
            dryRun: { type: 'boolean' },
            result: { type: 'json' },
            error: { type: 'string' },
            confirmationRequired: { type: 'boolean' },
          },
        },
        render: renderJson,
      },
      async execute(args, exec) {
        const cliArgs = [args.service, 'api', args.apiName, '--json']

        // 路径参数走 -p，查询参数走 -q，body 走 -d。
        const pathParams = args.pathParams
        if (pathParams && Object.keys(pathParams).length > 0) {
          cliArgs.push('-p', toQueryString(pathParams))
        }

        const params = args.params
        if (params && Object.keys(params).length > 0) {
          // MOMA 网关按接口方法取参数：GET 用查询串（-q），其余用 body（-d）。
          // 这里两个通道都提供，CLI 会按接口自身的方法取用对应的一个，
          // 不会重复生效——已实测 GET 接口带 -d 与 -q 时结果一致。
          cliArgs.push('-q', toQueryString(params))
          cliArgs.push('-d', JSON.stringify(params))
        }

        if (args.dryRun) {
          cliArgs.push('--dry-run')
        } else if (args.confirmed) {
          cliArgs.push('--yes')
        }

        const result = await runMoma(cliArgs, cwd, DEFAULT_TIMEOUT_MS, exec.signal)
        const parsed = parseJson(result.stdout)
        const error = extractError(parsed) ?? extractStderrError(result.stderr)
        const needsConfirmation =
          result.exitCode === 10 ||
          (!!parsed &&
            typeof parsed === 'object' &&
            !Array.isArray(parsed) &&
            parsed.code === 'GATEWAY_CONFIRMATION_REQUIRED')

        return {
          exitCode: result.exitCode,
          ok: result.exitCode === 0 && !error && !needsConfirmation,
          service: args.service,
          apiName: args.apiName,
          dryRun: args.dryRun === true,
          result: parsed,
          ...(error ? { error } : {}),
          ...(needsConfirmation ? { confirmationRequired: true } : {}),
        }
      },
    }),
  )
}

export default { name, inject, apply }
