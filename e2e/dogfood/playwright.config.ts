/**
 * Dogfooding 专用 Playwright 配置（独立于主套件）。
 * 真实浏览器驱动全流程验证：配置 agent → 添加设备 → 唤醒 → 行为报告。
 * 只验证和报告，不修复。
 */
import { defineConfig, devices } from '@playwright/test'

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

export default defineConfig({
  testDir: '.',
  testMatch: /dogfood\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.BASE_URL ?? 'https://localhost:8443',
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
})
