// test/smoke.js
// 冒烟测试：验证插件能被加载，且 4 个 MOMA 工具被正确注册。
// 不需要 MOMA CLI 登录态，CI 可直接运行。
//
// 运行：node test/smoke.js
import assert from 'node:assert/strict'
import plugin from '../index.js'

// 1. 基本导出检查
assert.equal(plugin.name, 'dsh-moma-plugin', '插件名应为 dsh-moma-plugin')
assert.ok(Array.isArray(plugin.inject), 'inject 应为数组')
assert.ok(plugin.inject.includes('tools'), 'inject 应依赖 tools 服务')
assert.equal(typeof plugin.apply, 'function', '应导出 apply 函数')

// 2. 用 mock ctx 调用 apply，捕获所有注册的工具
const registered = []
const mockCtx = {
  tools: {
    register(def) {
      registered.push(def)
      return def
    },
  },
}
plugin.apply(mockCtx)

// 3. 校验注册的工具集合
const names = registered.map((t) => t.name).sort()
const expected = ['moma_api_call', 'moma_api_list', 'moma_api_schema', 'moma_service_list']
assert.deepEqual(
  names,
  expected,
  `注册的工具应为 [${expected.join(', ')}]，实际为 [${names.join(', ')}]`,
)

// 4. 每个工具都应有完整的 execute / description / output.schema
for (const tool of registered) {
  assert.equal(typeof tool.execute, 'function', `${tool.name} 应有 execute 方法`)
  assert.ok(tool.description && tool.description.length > 0, `${tool.name} 应有 description`)
  assert.ok(tool.output && tool.output.schema, `${tool.name} 应定义 output.schema`)
  assert.equal(
    typeof tool.output.render,
    'function',
    `${tool.name} 应定义 output.render 函数`,
  )
}

console.log(`[smoke] OK — 插件加载成功，注册了 ${registered.length} 个工具：${names.join(', ')}`)
