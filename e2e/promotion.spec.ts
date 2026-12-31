import { expect, test, type Page } from '@playwright/test'
import { resolve } from 'node:path'

const assets = resolve('deploy/standalone/promotion/public')
async function mockPromotion(page: Page, now?: number) {
  await page.route('**/workbench/promotion/*', route => {
    const file = new URL(route.request().url()).pathname.split('/').pop() || 'index.html'
    return route.fulfill({ path: resolve(assets, file) })
  })
  let reads = 0
  await page.route('**/api/promotion', route => {
    const capturedAt = now ?? Date.now()
    const [day, time] = new Date(capturedAt + 28800000).toISOString().split('T')
    const row = { fen: 10000, windows: [{ start: '00:00', end: '24:00', fen: 10000 }] }
    const running = ++reads % 2 === 0
    return route.fulfill({ json: {
      day, capturedAt, control: { online: true, scheduler: true },
      verification: { background: true, intervalSeconds: 15, state: running ? 'running' : 'verified' },
      plan: { day, version: 'test', mode: 'manual', automatic: true, rows: { fast: row, standard: { ...row, bids: {} } } },
      flows: ['fast', 'standard'].map(id => ({
        id, last: time.slice(0, 8), state: '进行中', passed: [], source: '经营宝',
        metrics: { status: '推广中', budget: 15000, spent: 100, clicks: reads },
        evidence: Array.from({ length: running ? 31 : 30 }, (_, i) => '核验记录 ' + i),
      })),
    } })
  })
}

// Drive the real poll timer explicitly so a slow CI runner cannot insert
// another refresh between the response and the scroll/focus assertions.
async function openScrollFixture(page: Page) {
  const now = Date.parse('2026-12-26T14:00:00+08:00')
  await page.clock.install({ time: now - 60_000 })
  await page.clock.pauseAt(now)
  await mockPromotion(page, now)
  await page.goto('/workbench/promotion/')
}

test('keeps the reading position when polling replaces card data', { tag: '@scroll' }, async ({ page, isMobile }) => {
  if (!isMobile) await page.setViewportSize({ width: 844, height: 940 })
  await openScrollFixture(page)
  await expect(page.locator('#verificationMessage')).toContainText('手动核验')
  const unselected = page.locator('[data-channel-view][aria-pressed="false"]')
  await unselected.focus()
  const max = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)
  expect(max).toBeGreaterThan(120)
  // A trackpad can stop just outside the old 3px bottom guard.
  for (const [i, top] of [max - 5, Math.floor(max / 2), max - 4, 0, max - 2].entries()) {
    await page.evaluate(y => window.scrollTo(0, y), top)
    const before = await page.evaluate(() => scrollY)
    const response = page.waitForResponse('**/api/promotion')
    // First poll at 30s, then every 3s while checking and on 30s boundaries otherwise.
    await page.clock.runFor(i === 0 ? 30_000 : i % 2 ? 3_000 : 27_000)
    await (await response).finished()
    await expect(page.locator('#verificationMessage')).toContainText(i % 2 ? '手动核验' : '核验中')
    await expect(page.locator('.promo-total')).toContainText((i + 2) * 2 + ' 点击')
    await expect(unselected).toBeFocused()
    const after = await page.evaluate(() => scrollY)
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1)
  }
})

test('honors scrolling during a pending refresh and through a retry', { tag: '@scroll' }, async ({ page }) => {
  await openScrollFixture(page)
  const summary = page.locator('[data-channel] summary')
  await summary.click()
  await summary.focus()
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(180)
  await page.route('**/api/promotion', async route => {
    await page.evaluate(() => window.scrollTo(0, 180))
    await route.fulfill({ status: 503, json: { error: 'unavailable' } })
  }, { times: 1 })
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.locator('#operationsStatus')).toContainText('刷新失败')
  expect(Math.abs(await page.evaluate(() => scrollY) - 180)).toBeLessThanOrEqual(1)
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.locator('#verificationMessage')).toContainText('核验中')
  await expect(page.locator('details[data-channel]')).toHaveAttribute('open', '')
  await expect(summary).toBeFocused()
  expect(Math.abs(await page.evaluate(() => scrollY) - 180)).toBeLessThanOrEqual(1)
})

test('keeps the bottom visible across merchant refreshes', { tag: '@scroll' }, async ({ page }) => {
  await openScrollFixture(page)
  await page.locator('[data-channel] summary').click()
  await expect(page.locator('details[data-channel]')).toHaveAttribute('open', '')
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  const distance = () => page.evaluate(() => document.documentElement.scrollHeight - innerHeight - scrollY)
  await expect.poll(distance).toBeLessThanOrEqual(1)
  for (let i = 0; i < 2; i++) {
    const response = page.waitForResponse('**/api/promotion')
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await (await response).finished()
    await expect(page.locator('#verificationMessage')).toContainText(i === 0 ? '核验中' : '手动核验')
    await expect(page.locator('details[data-channel]')).toHaveAttribute('open', '')
    expect(await distance()).toBeLessThanOrEqual(1)
  }
  await page.mouse.move(160, 200)
  await page.keyboard.press('PageUp')
  await expect.poll(distance).toBeGreaterThan(100)
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.locator('#verificationMessage')).toContainText('核验中')
  expect(await distance()).toBeGreaterThan(100)
})

test('opens promotion directly from apps and returns without the retired dashboard', async ({ page, isMobile }, testInfo) => {
  const preferences = { setupComplete: true, language: 'zh', enabledModules: ['dashboard', 'projects', 'happyspa-bench'], animationsEnabled: false }
  await page.addInitScript(preferences => {
    if (!localStorage.getItem('lifeos-app-store')) localStorage.setItem('lifeos-app-store', JSON.stringify({
      state: { ...preferences, welcomeSeen: true, activeModule: 'happyspa-bench' }, version: 0,
    }))
  }, preferences)
  let legacyRequests = 0
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path.includes('/happyspa-bench/')) legacyRequests++
    const json = path.endsWith('/api/app-state') ? { initialized: true, appInitialized: true, preferencesVersion: true, hasLifeOsData: true, setupComplete: true, revision: 'fixture', preferences }
      : path.endsWith('/api/platform/session') ? { principal: { role: 'user' } }
      : path.endsWith('/api/platform/workspaces') ? { workspaces: [] }
      : path.endsWith('/api/recurring-tasks') ? { series: [], activeCount: 0, schedulerEnabled: false }
      : path.endsWith('/api/events') ? { events: [] }
      : /\/(profile|dashboard)$/.test(path) ? {}
      : []
    return route.fulfill({ json })
  })
  await mockPromotion(page)
  await page.goto('/workbench/')
  if (isMobile) await page.getByRole('button', { name: '应用与渠道', exact: true }).click()
  const apps = isMobile ? page.getByRole('region', { name: '应用与渠道' }) : page.locator('details').filter({ hasText: '应用与渠道' })
  const link = apps.getByRole('link', { name: '推广通' })
  await expect(link).toBeVisible()
  await expect(page.getByText(/HappyspaBench|极速推只读投放看板/)).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('apps.png') })
  await link.click()
  await expect(page).toHaveURL(/\/workbench\/promotion\/$/)
  await expect(page.locator('#operationsTitle')).toHaveText('推广通')
  await page.getByRole('button', { name: '返回工作台' }).click()
  await expect(page).toHaveURL(/\/workbench\/?$/)
  await expect(page.getByText(/HappyspaBench|极速推只读投放看板/)).toHaveCount(0)
  expect(legacyRequests).toBe(0)
})

test('distinguishes confirmed stop reasons, current eligibility, and uncertain outcomes', async ({ page }, testInfo) => {
  await mockPromotion(page)
  await page.clock.install({ time: new Date('2026-12-25T14:20:00+08:00') })
  const capturedAt = Date.parse('2026-12-25T14:19:56+08:00'), day = '2026-12-25'
  const fast = { fen: 9000, windows: [{ start: '14:00', end: '15:00', fen: 3000 }, { start: '17:30', end: '19:00', fen: 6000 }] }
  const standard = { fen: 6000, windows: [{ start: '13:00', end: '15:00', fen: 2000 }, { start: '18:00', end: '21:00', fen: 4000 }], bids: { meituan: 200, dianping: 250 } }
  let uncertain = false
  await page.route('**/api/promotion', route => route.fulfill({ json: {
    day, capturedAt, control: {
      online: true, scheduler: true, holds: uncertain ? { standard: 'active' } : {},
      runs: { fast: { startMs: Date.parse(day+'T14:00:00+08:00'), initialFen: 1000 } },
      jobs: ['fast', 'standard'].map((channel, i) => ({
        channel, target: '已暂停', state: 'verified', requestedAt: capturedAt - 65000 - i*60000,
        completedAt: capturedAt - 60000 - i*60000, pause: i ? { reason: 'manual' } : { reason: 'slot', used: 3015, limit: 3000 },
      })),
    },
    verification: { background: true, intervalSeconds: 30, trigger: 'scheduled', state: 'verified' },
    plan: { day, version: 'test', mode: 'manual', automatic: true, rows: { fast, standard } },
    flows: ['fast', 'standard'].map((id, i) => ({
      id, last: '14:19:56', state: '进行中', passed: [0,1,2], source: '经营宝', evidence: [],
      metrics: { history: uncertain ? [{ time: '14:19:20', on: true }, { time: '14:19:40', on: false }] : [],
        status: uncertain && i ? '推广中' : '已暂停', budget: 20000, spent: i ? 1200 : 4015,
        clicks: i ? 6 : 19, views: i ? 310 : 1260, address: 2, calls: 1, deals: 3 },
    })),
  } }))
  await page.goto('/workbench/promotion/')
  const fastCard = page.locator('[data-plan=fast]')
  const standardCard = page.locator('[data-plan=standard]')
  await expect(fastCard).toContainText('本段预算已用完')
  await expect(fastCard).toContainText('¥30.15 / ¥30.00')
  await expect(fastCard).toContainText('17:30–19:00')
  await expect(standardCard).toContainText('人工暂停')
  await expect(standardCard).toContainText('本段不再自动启动')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.locator('#promotionOverview').screenshot({ path: testInfo.outputPath('pause.png'), scale: 'css' })
  uncertain = true
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(fastCard).toContainText('暂停原因未确认')
  await expect(standardCard).toContainText('暂停未生效')
  await expect(standardCard).not.toContainText('人工暂停')
})

test('saving a managed budget shows the pending merchant check for both plans', async ({ page }) => {
  await mockPromotion(page)
  const day = new Date(Date.now() + 28800000).toISOString().slice(0, 10)
  const row = { fen: 5000, windows: [{ start: '10:00', end: '12:00', fen: 3000 }] }
  let plan = { day, version: 'before', mode: 'manual', canSchedule: true, automatic: true,
    hourly: { asOf: day, daily: [], samples: [], profiles: [] },
    rows: { fast: row, standard: { ...row, bids: { meituan: 150, dianping: 200 } } } }
  let posts = 0
  await page.route('**/api/promotion**', route => {
    const request = route.request()
    if (request.method() === 'POST') {
      posts++
      plan = { ...plan, ...request.postDataJSON(), version: 'after' }
      return route.fulfill({ json: { day, version: plan.version } })
    }
    if (new URL(request.url()).searchParams.has('day')) return route.fulfill({ json: plan })
    return route.fulfill({ json: { day, plan, flows: [], control: { scheduler: true, online: true,
      rechecking: posts ? ['fast', 'standard'] : [] }, verification: { state: posts ? 'queued' : 'verified', background: true } } })
  })
  await page.goto('/workbench/promotion/')
  await expect(page.locator('.plan-open')).toContainText('已保存')
  await page.locator('.plan-open').click()
  await page.getByLabel('极速推预算', { exact: true }).fill('60')
  await page.getByRole('button', { name: '保存并托管' }).click()
  await expect(page.locator('.plan-editor')).not.toBeVisible()
  await expect(page.locator('.promo-explanation strong')).toHaveText(['正在核对新计划', '正在核对新计划'])
  expect(posts).toBe(1)
  expect(plan.rows.fast.fen).toBe(6000)
  expect(plan.automatic).toBe(true)
})

test('hourly boundaries and orders per 100 yuan track each edited window', async ({ page }) => {
  await mockPromotion(page)
  const day = '2026-12-30'
  await page.clock.setFixedTime(new Date(day + 'T13:30:00+08:00'))
  const row = { fen: 5000, windows: [{ start: '13:00', end: '14:00', fen: 3000 }] }
  const sample = (orders: number) => ({
    clicks: Array(24).fill(4), spent: Array(24).fill(2000), dealOrders: Array(24).fill(orders),
  })
  const plan = { day, version: 'one', mode: 'manual',
    rows: { fast: row, standard: { ...row, bids: {} } },
    hourly: { asOf: day, daily: [], samples: [], profiles: [],
      ads: [{ day: '2026-12-29', fast: sample(1), standard: sample(2) },
            { day: '2026-12-18', fast: { clicks: Array(24).fill(1), spent: Array(24).fill(1) }, standard: sample(0) }] },
  }
  await page.route('**/api/promotion**', route => route.fulfill({ json:
    new URL(route.request().url()).search ? plan : { day, plan, flows: [] } }))
  await page.goto('/workbench/promotion/')
  await page.locator('.plan-open').click()
  const fast = page.locator('fieldset[data-channel=fast] [data-pick]')
  const standard = page.locator('fieldset[data-channel=standard] [data-pick]')
  await expect(page.locator('.plan-scale span')).toHaveCount(25)
  await expect(fast).toHaveAccessibleName(/百元单量 5\.00 /)
  await expect(standard).toHaveAccessibleName(/百元单量 10\.00 /)
  await fast.click()
  await expect(page.locator('.plan-scale .boundary')).toHaveText(['13', '14'])
  const labels = page.locator('.plan-scale .boundary i')
  await expect(labels.first()).toHaveCSS('color', 'rgb(22, 83, 138)')
  expect(await labels.evaluateAll(([a, b]) => a.getBoundingClientRect().right <= b.getBoundingClientRect().left)).toBe(true)
  await page.locator('[data-side="a"][data-shift="5"]').click()
  await expect(fast).toHaveAccessibleName(/13:05.*百元单量 ≈5\.00 /)
  await page.getByLabel('参考范围').selectOption('30')
  await expect(fast).toHaveAccessibleName(/百元单量 —/)
  await expect(standard).toHaveAccessibleName(/百元单量 5\.00 /)
  expect(await page.locator('.plan-body').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
})
