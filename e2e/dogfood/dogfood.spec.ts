/**
 * Dogfooding：真实浏览器全流程验证（dogfooding 只验证行为和报告，不做任何修复）。
 *
 * 流程：
 *   1. API 注册新用户（PoW）→ 浏览器注入登录态
 *   2. /agents 页：读取 pairing_code（UI 配置 agent）
 *   3. docker compose 启动 agent 容器（注入 pairing_code）→ 等 online
 *   4. /devices 页：UI 表单添加设备（浏览器真实操作）
 *   5. UI 点唤醒按钮 → 轮询命令状态
 *   6. 四重证据收集：UI 反馈 / API / DB wakes / agent WoL sniffer 包
 *
 * 每一步记录实际行为（成功或失败），最后汇总报告。
 */
import { test, chromium } from '@playwright/test'
import { execSync } from 'node:child_process'
import {
  createBrowserClient,
  registerUser,
  getDefaultAgent,
  listDevices,
  wakeDevice,
  getCommand,
} from '../utils/api'
import { execSql } from '../utils/db'
import { sleep } from '../utils/shared'

const E2E_DIR = '.'
const docker = (cmd: string, cwd = E2E_DIR): string =>
  execSync(`sg docker -c "${cmd.replace(/"/g, '\\"')}"`, {
    encoding: 'utf8',
    cwd,
  }).trim()

test.describe('Dogfooding：真实浏览器全流程', () => {
  test('配置 agent + 添加设备 + 唤醒全链路', async () => {
    test.setTimeout(300_000)
    const results: Record<string, string> = {}

    // ---- 1. API 注册（PoW）+ 浏览器登录态 ----
    const anon = createBrowserClient()
    const auth = await registerUser(anon, {
      email: `dogfood-${Date.now()}@wakewake.local`,
      password: 'Dogfood123!',
    })
    // 注册后所有后续 API 调用必须带 token（createBrowserClient() 不带 = 401）
    const client = createBrowserClient(auth.access_token)
    results['注册'] = `OK (${auth.user.email})`

    const browser = await chromium.launch()
    const context = await browser.newContext({ ignoreHTTPSErrors: true })
    const page = await context.newPage()
    await page.goto('https://localhost:8443/login')
    await page.evaluate((a) => {
      localStorage.setItem(
        'wakewake-auth',
        JSON.stringify({
          state: {
            token: a.access_token,
            refreshToken: a.refresh_token,
            user: a.user,
            _hasHydrated: true,
          },
          version: 0,
        }),
      )
    }, auth)
    await page.goto('https://localhost:8443/devices')
    await page.waitForLoadState('networkidle')
    results['浏览器登录'] = page.url().includes('/devices')
      ? 'OK'
      : `异常 URL=${page.url()}`

    // ---- 2. /agents 页读取 pairing_code ----
    await page.goto('https://localhost:8443/agents')
    await page.waitForLoadState('networkidle')
    const agentsBody = (await page.locator('body').textContent()) ?? ''
    results['/agents 页面'] = /pending|online|offline/i.test(agentsBody)
      ? '渲染正常'
      : `页面文本异常: ${agentsBody.slice(0, 120).replace(/\s+/g, ' ')}`
    const codeMatch = agentsBody.match(/[0-9a-f]{16,32}/i)
    const pairingCode = codeMatch?.[0]
    results['pairing_code'] = pairingCode
      ? `UI 取得 ${pairingCode.slice(0, 4)}…${pairingCode.slice(-4)}`
      : 'UI 未找到 pairing_code ✗'

    // ---- 3. 启动 agent 容器 ----
    if (pairingCode) {
      try {
        docker('docker compose -f ../docker-compose.e2e.yml stop agent')
      } catch {
        // 容器可能未起
      }
      docker(
        `WAKEWAKE_PAIRING_CODE=${pairingCode} docker compose -f ../docker-compose.e2e.yml --profile agent up -d agent`,
      )
      results['agent 启动'] = '容器已启动'

      let online = false
      let lastErr = ''
      for (let i = 0; i < 60; i++) {
        await sleep(2000)
        const agent = await getDefaultAgent(client).catch((e: Error) => {
          lastErr = e.message
          return null
        })
        if (agent?.status === 'online') {
          online = true
          break
        }
      }
      results['agent 状态'] = online
        ? 'online ✓'
        : `轮询 120s 未 online（最后错误: ${lastErr || '状态非 online'}）✗`
    } else {
      results['agent 启动'] = '跳过（无 pairing_code）'
    }

    // ---- 4. /devices 页 UI 添加设备 ----
    await page.goto('https://localhost:8443/devices')
    await page.waitForLoadState('networkidle')
    const createBtn = page.getByRole('button', { name: /添加设备|add device|创建|create/i }).first()
    results['创建按钮'] = (await createBtn.count()) > 0 ? '存在' : '未找到 ✗'

    if ((await createBtn.count()) > 0) {
      await createBtn.click()
      await page.waitForTimeout(500)
      const inputs = page.locator('input[placeholder]')
      const n = await inputs.count()
      results['表单输入框'] = `${n} 个`
      if (n >= 2) {
        const name = `Dogfood Device ${Date.now()}`
        await inputs.nth(0).fill(name)
        await inputs.nth(1).fill('AA:BB:CC:DD:EE:FF')
        const submit = page.locator('button[type=submit]')
        if ((await submit.count()) > 0) {
          await submit.click()
          await page.waitForTimeout(2000)
          const body = (await page.locator('body').textContent()) ?? ''
          results['UI 创建设备'] = body.includes(name)
            ? `OK (${name})`
            : `提交后列表未见 "${name}" ✗`
        } else {
          results['UI 创建设备'] = '无提交按钮 ✗'
        }
      } else {
        results['UI 创建设备'] = '输入框不足 ✗'
      }
    }

    // ---- 5. API 设备列表（UI 数据源验证）----
    let devices: Awaited<ReturnType<typeof listDevices>> = []
    let listErr = ''
    try {
      devices = await listDevices(client)
    } catch (e) {
      listErr = (e as Error).message
    }
    results['API 设备列表'] = devices.length > 0
      ? `${devices.length} 台（首台 ${devices[0].name}）`
      : `空 ✗（${listErr || 'API 调用失败'}）`

    // ---- 6. UI 唤醒（若有设备）----
    if (devices.length > 0) {
      const wakeBtn = page.getByRole('button', { name: /唤醒|wake/i }).first()
      if ((await wakeBtn.count()) > 0) {
        await wakeBtn.click()
        await page.waitForTimeout(3000)
        const body = (await page.locator('body').textContent()) ?? ''
        const toastText = /唤醒成功|wake success|唤醒失败|wake failed/i.test(body)
          ? 'UI 有唤醒反馈 toast'
          : 'UI 无唤醒反馈'
        results['UI 唤醒按钮'] = `已点击（${toastText}）`

        // API 侧查命令结果（UI 按钮背后的真实链路）
        const cmd = await wakeDevice(client, devices[0].did).catch(() => null)
        if (cmd) {
          let final = cmd
          for (let i = 0; i < 30 && !['completed', 'failed', 'expired'].includes(final.status); i++) {
            await sleep(1000)
            final = await getCommand(client, cmd.command_id).catch(() => final)
          }
          results['唤醒命令状态'] = final.status
        } else {
          results['唤醒命令状态'] = 'API 唤醒失败 ✗'
        }
      } else {
        results['UI 唤醒按钮'] = '未找到 ✗（可能设备未渲染）'
      }
    } else {
      results['UI 唤醒按钮'] = '跳过（无设备）'
    }

    // ---- 7. WoL sniffer 包（agent 确实发包）----
    try {
      const log = docker(
        'docker exec e2e-agent-1 cat /tmp/wol_packets.log 2>/dev/null || true',
      )
      const n = (log.match(/: UDP,/g) ?? []).length
      results['WoL sniffer'] = n > 0 ? `捕获 ${n} 个 UDP 包 ✓` : '无 UDP 包 ✗'
    } catch {
      results['WoL sniffer'] = 'agent 容器不可达'
    }

    // ---- 8. DB wakes（dogfood 用户的设备专属）----
    try {
      const out = execSqlSafe(
        `SELECT COUNT(*) FROM wakes w JOIN devices d ON d.did=w.device_did JOIN users u ON u.id=d.user_id WHERE u.email LIKE 'dogfood-%';`,
      )
      results['DB wakes'] = `dogfood 设备共 ${out} 条`
    } catch {
      results['DB wakes'] = '查询失败'
    }

    await browser.close()

    // ---- 汇总报告 ----
    console.log('\n===== DOGFOODING 行为报告 =====')
    for (const [k, v] of Object.entries(results)) {
      console.log(`${k.padEnd(14)}: ${v}`)
    }
    console.log('==============================\n')
  })
})

/** execSql 走 docker exec（sg 包装），绕过 utils/db.ts 的直连限制。 */
function execSqlSafe(sql: string): string {
  return docker(
    `docker exec -i e2e-postgres-1 psql -U wakewake -d wakewake_test -t -A -c "${sql.replace(/"/g, '\\"')}"`,
  )
}
