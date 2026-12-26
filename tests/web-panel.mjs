import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setup } from '../dist/apps/server/auth.js'
import { start } from '../dist/apps/server/index.js'
import { connect, file } from '../dist/packages/database/index.js'
import { applyOwner } from '../dist/packages/sync/index.js'
import { Client } from '../dist/packages/sdk/index.js'

const { chromium } = createRequire(new URL('../apps/web/package.json', import.meta.url))('playwright')
const home = await mkdtemp(join(tmpdir(), 'memrova-panel-'))
const password = randomUUID()
let app
let browser

function seedProject() {
  const stream = 'project:browser-fixture'
  const message_id = '6'.repeat(64)
  const conversation_id = '7'.repeat(64)
  const { db } = connect(file(home, 'browser-fixture'))
  try {
    const saved = applyOwner(db, stream, {
      type: 'message.put',
      op_id: 'context-fixture-message',
      entity_id: message_id,
      base_rev: null,
      payload: {
        id: message_id,
        conversation_id,
        source: 'codex',
        profile: 'fixture',
        native_id: message_id,
        native_key: message_id,
        seq: 1,
        role: 'user',
        kind: 'text',
        occurred_at: '2026-01-01T00:00:00.000Z',
        redacted_text: 'Use JSONL for the workspace export. Проверено на синтетических данных.',
        origin_type: 'log',
        branch: 'main',
      },
    })
    assert.equal(saved.outcome, 'applied')
    const first = {
      kind: 'decision',
      status: 'observed',
      body: 'Export unverified JSONL for the workspace.',
      evidence: [{ message_id }],
      branch: 'main',
    }
    const record = applyOwner(db, stream, {
      type: 'memory.create',
      op_id: 'context-fixture-decision',
      entity_id: 'fixture-decision',
      base_rev: null,
      payload: first,
    })
    assert.equal(record.outcome, 'applied')
    const update = (base_rev, payload) =>
      applyOwner(db, stream, {
        type: 'memory.update',
        op_id: `fixture-decision-update-${base_rev}`,
        entity_id: 'fixture-decision',
        base_rev,
        payload,
      })
    assert.equal(
      update(1, { ...first, branch: 'fixture-branch', body: 'Temporary branch decision' }).outcome,
      'applied',
    )
    assert.equal(
      update(2, { ...first, status: 'user_stated', body: 'Export validated JSONL for the workspace.' })
        .outcome,
      'applied',
    )
    const setDate = db.prepare(
      "UPDATE sync_revisions SET created_at=? WHERE stream=? AND entity_id='fixture-decision' AND revision=?",
    )
    for (const [revision, timestamp] of [
      [1, '2026-01-02T23:59:59.999Z'],
      [2, '2026-01-03T00:00:00.000Z'],
      [3, '2026-01-04T00:00:00.000Z'],
    ])
      setDate.run(timestamp, stream, revision)
  } finally {
    db.close()
  }
  return { message_id, conversation_id }
}

async function assertContrast(page) {
  const pairs = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement)
    const colors = (a, b) => [root.getPropertyValue(a).trim(), root.getPropertyValue(b).trim()]
    return [
      [4.5, ...colors('--text', '--surface')],
      [4.5, ...colors('--muted', '--surface')],
      [4.5, ...colors('--accent', '--raised')],
      [4.5, ...colors('--background', '--accent')],
      [4.5, ...colors('--danger', '--rail')],
      [3, ...colors('--focus', '--surface')],
      [3, ...colors('--control-border', '--surface')],
    ]
  })
  const luminance = (hex) =>
    (hex.length === 4 ? [...hex.slice(1)].map((part) => part + part) : hex.slice(1).match(/../g))
      .map((part) => parseInt(part, 16) / 255)
      .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
      .reduce((sum, channel, i) => sum + channel * [0.2126, 0.7152, 0.0722][i], 0)
  for (const [minimum, foreground, background] of pairs) {
    const [high, low] = [luminance(foreground), luminance(background)].sort((a, b) => b - a)
    assert.ok((high + 0.05) / (low + 0.05) >= minimum, `${foreground} over ${background}`)
  }
}

async function verifyTimeline(page, messageId) {
  const revisions = '**/v1/memories/fixture-decision/versions?*'
  let pages = 0
  await page.route(revisions, (route) => {
    pages++
    const url = new URL(route.request().url())
    url.searchParams.set('limit', '1')
    return route.continue({ url: url.toString() })
  })
  await page.route(revisions, (route) => route.fulfill({ status: 503, json: { code: 'server_error' } }), {
    times: 1,
  })
  try {
    await page.getByRole('button', { name: 'Timeline', exact: true }).click()
    await page.getByText('Historical view', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Export validated JSONL for the workspace.', exact: true }).click()
    await page.getByRole('alert').getByRole('button', { name: 'Retry' }).click()
    const base = page.getByRole('region', { name: 'Base snapshot' })
    const current = page.getByRole('region', { name: 'Comparison snapshot' })
    await base.locator('del', { hasText: 'unverified' }).waitFor()
    await current.locator('ins', { hasText: 'validated' }).waitFor()
    await page.getByText('Changed fields · Status', { exact: true }).waitFor()
    assert.equal(pages, 3)
    assert.equal(
      await page.getByLabel('Base revision', { exact: true }).locator('option[value="2"]').count(),
      0,
    )
    assert.equal(await page.getByRole('button', { name: 'Edit record', exact: true }).count(), 0)
    await base.getByText('r1', { exact: true }).waitFor()
    await current.getByText('r3', { exact: true }).waitFor()
    const compareRevision = page.getByLabel('Comparison revision', { exact: true })
    await compareRevision.selectOption('1')
    await page.getByText('Text unchanged', { exact: true }).waitFor()
    await compareRevision.selectOption('3')
    await current.locator('ins', { hasText: 'validated' }).waitFor()
    const open = base.getByRole('button', { name: `Open source ${messageId}` })
    await open.click()
    const source = page.getByRole('dialog', { name: 'Source message' })
    await source
      .locator('article.highlighted')
      .getByText('Проверено на синтетических данных.', { exact: false })
      .waitFor()
    await page.keyboard.press('Escape')
    await source.waitFor({ state: 'hidden' })
    assert.equal(await open.evaluate((element) => element === document.activeElement), true)
    if (process.env.PANEL_TIMELINE_SCREENSHOT)
      await page.screenshot({ path: process.env.PANEL_TIMELINE_SCREENSHOT, fullPage: true })

    await page.getByLabel('Compare by', { exact: true }).selectOption('date')
    const baseDate = page.getByLabel('Base date (UTC)', { exact: true })
    await baseDate.fill('2026-01-02')
    await page.getByLabel('Comparison date (UTC)', { exact: true }).fill('2026-01-04')
    await base.getByText('r1', { exact: true }).waitFor()
    await current.getByText('r3', { exact: true }).waitFor()
    await baseDate.fill('2026-01-03')
    await base.getByText('No accepted revision in this branch by this date.').waitFor()
    await baseDate.fill('2026-01-01')
    await base.getByText('No accepted revision in this branch by this date.').waitFor()
    await page.route('**/v1/messages/resolve', (route) => route.fulfill({ json: { items: [] } }), {
      times: 1,
    })
    await baseDate.fill('2026-01-02')
    await base.getByText('Sources for this revision are unavailable in this branch.').waitFor()
    assert.equal(await base.getByText('Export unverified JSONL for the workspace.').count(), 0)
    await page.getByRole('button', { name: 'Refresh history' }).click()
    await base.locator('del', { hasText: 'unverified' }).waitFor()
    assert.equal(await baseDate.inputValue(), '2026-01-02')
    assert.equal(await page.getByLabel('Comparison date (UTC)', { exact: true }).inputValue(), '2026-01-04')
    await page.setViewportSize({ width: 360, height: 800 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.setViewportSize({ width: 1440, height: 900 })
  } finally {
    await page.unroute(revisions)
  }
}

async function verifyRestrictedLoginModes(browser, url) {
  const page = await browser.newPage()
  page.setDefaultTimeout(7500)
  let mode = 'link'
  try {
    await page.route('**/v1/web/mode', (route) => {
      assert.equal(route.request().headers()['x-memrova-protocol'], '1')
      return route.fulfill({ json: { mode } })
    })
    await page.route(
      '**/v1/web/mode',
      (route) => route.fulfill({ status: 503, json: { code: 'server_error' } }),
      { times: 1 },
    )
    await page.goto(url)
    await page.getByRole('alert').getByText('The request could not be completed.').waitFor()
    assert.equal(await page.getByLabel('Owner password').count(), 0)
    await page.getByRole('alert').getByRole('button', { name: 'Retry' }).click()
    await page.getByText('Send /login in a private chat', { exact: false }).waitFor()
    await page.getByText('memrova admin web mode password', { exact: true }).waitFor()
    assert.equal(await page.getByLabel('Owner password').count(), 0)
    assert.equal(await page.getByRole('button', { name: 'Redeem sign-in link' }).count(), 0)
    const admin = await new Client(url).login(password)
    const { ticket } = await admin.request('/v1/web/login-link', { password })
    await page.evaluate((value) => {
      location.hash = new URLSearchParams({ login: value }).toString()
    }, ticket)
    const entered = page.getByRole('button', { name: 'Redeem sign-in link' })
    await entered.waitFor()
    assert.equal(new URL(page.url()).hash, '')
    assert.equal(await page.getByRole('button', { name: 'Use owner password' }).count(), 0)
    const linkRequest = page.waitForRequest('**/v1/web/login')
    await entered.click()
    assert.deepEqual((await linkRequest).postDataJSON(), { ticket })
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
    mode = 'mini'
    const logout = page.waitForResponse('**/v1/web/logout')
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    assert.equal((await logout).status(), 200)
    await page.getByText('then open the panel in Telegram.', { exact: false }).waitFor()
    await page.evaluate(() => {
      location.hash = 'login=wrong-mode'
    })
    await page.waitForFunction(() => location.hash === '')
    assert.equal(await page.getByRole('button', { name: 'Redeem sign-in link' }).count(), 0)
    assert.equal(await page.getByLabel('Owner password').count(), 0)
    const initData = 'auth_date=1&user=%7B%22id%22%3A123%7D&hash=synthetic'
    await page.evaluate((value) => {
      location.hash = new URLSearchParams({ tgWebAppData: value }).toString()
    }, initData)
    const mini = page.getByRole('button', { name: 'Sign in with Telegram', exact: true })
    await mini.waitFor()
    assert.equal(new URL(page.url()).hash, '')
    assert.equal(await page.getByRole('button', { name: 'Use owner password' }).count(), 0)
    const miniRequest = page.waitForRequest('**/v1/web/login')
    await mini.click()
    assert.deepEqual((await miniRequest).postDataJSON(), { initData })
    await page
      .getByRole('alert')
      .getByText('Open a fresh panel link from Telegram.', { exact: false })
      .waitFor()
  } finally {
    await page.context().close()
  }
}

try {
  await setup(home, password)
  const server = await start({ home, web: true }, '127.0.0.1', 0)
  app = server.app
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium',
    args: ['--no-sandbox'],
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.url })
  page.setDefaultTimeout(7500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(server.url)
  await page.getByLabel('Owner password').fill('incorrect')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page
    .getByRole('alert')
    .getByText(/password is incorrect/)
    .waitFor()
  await page.getByLabel('Owner password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
  await page.getByText('No memory available').waitFor()
  const cookies = await page.context().cookies()
  assert.ok(cookies.some((cookie) => cookie.httpOnly && cookie.secure && cookie.sameSite === 'Strict'))
  const failed = await page.evaluate(async () =>
    fetch('/v1/projects', { headers: { 'x-memrova-protocol': '1' } }).then((response) => response.status),
  )
  assert.equal(failed, 401)
  const anonymousAnalytics = await fetch(`${server.url}/v1/analytics?stream=global`, {
    headers: { 'x-memrova-protocol': '1' },
  })
  assert.equal(anonymousAnalytics.status, 401)
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  await page.getByLabel('New project ID').fill('browser-fixture')
  await page.getByRole('button', { name: 'Create project', exact: true }).click()
  await page
    .getByRole('navigation', { name: 'Projects', exact: true })
    .getByRole('button', { name: 'browser-fixture' })
    .waitFor()
  await page.getByRole('button', { name: 'Context inspector', exact: true }).click()
  await page.getByRole('button', { name: 'Prepare context', exact: true }).click()
  await page.getByRole('heading', { name: 'Delivery and limits', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Inspect saved context', exact: true }).click()
  await page.getByText('sent', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Analytics', exact: true }).click()
  await page.getByText('No dated activity', { exact: true }).waitFor()
  const prepared = page.locator('.parameter').filter({ has: page.getByText('Prepared', { exact: true }) })
  assert.equal(await prepared.locator('strong').innerText(), '1')
  const scopes = page.getByRole('navigation', { name: 'Projects', exact: true })
  await scopes.getByRole('button', { name: 'Global', exact: true }).click()
  await prepared.locator('strong').getByText('0', { exact: true }).waitFor()
  await page.route(
    '**/v1/analytics?*',
    (route) => route.fulfill({ status: 503, json: { code: 'server_error' } }),
    { times: 1 },
  )
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await page.getByRole('alert').getByRole('button').click()
  await page.getByText('No dated activity', { exact: true }).waitFor()
  await page.route(
    '**/v1/analytics?*',
    (route) => route.fulfill({ status: 403, json: { code: 'owner_required' } }),
    { times: 1 },
  )
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await page.getByRole('alert').getByText('This action requires owner access.').waitFor()
  await page.getByRole('alert').getByRole('button', { name: 'Retry' }).click()
  await page.getByText('No dated activity', { exact: true }).waitFor()

  const { message_id, conversation_id } = seedProject()
  await scopes.getByRole('button', { name: 'browser-fixture' }).click()
  await page
    .getByRole('navigation', { name: 'Workspace', exact: true })
    .getByRole('button', { name: 'Search', exact: true })
    .click()
  const query = page.getByRole('textbox', { name: 'Search query' })
  await query.fill('JSONL')
  let releaseSearch
  await page.route(
    '**/v1/search',
    async (route) => {
      await new Promise((resolve) => {
        releaseSearch = resolve
      })
      await route.continue()
    },
    { times: 1 },
  )
  await query.press('Enter')
  await page.getByRole('status').getByText('Loading…', { exact: true }).waitFor()
  releaseSearch()
  const hit = page.getByRole('article').filter({ hasText: 'Export validated JSONL for the workspace.' })
  await hit.getByText('Why this result?', { exact: true }).click()
  await hit.getByText('Full-text terms matched', { exact: true }).waitFor()
  await hit.getByRole('button', { name: `Open source ${message_id}`, exact: true }).click()
  const original = page.locator('article.highlighted')
  await original.getByText('Use JSONL for the workspace export.', { exact: false }).waitFor()
  assert.equal(await original.evaluate((element) => element === document.activeElement), true)
  await page.getByRole('button', { name: 'Build context from this conversation' }).click()
  const draft = page.getByRole('region', { name: 'Export preview' })
  const memory = page.getByRole('checkbox', { name: /Export validated JSONL/ })
  const message = page.getByRole('checkbox', { name: /Use JSONL for the workspace export/ })
  await message.waitFor()
  assert.equal(await message.isChecked(), true)
  await memory.check()
  await page.getByLabel('Export budget').fill('1')
  await page.getByRole('button', { name: 'Preview export', exact: true }).click()
  await draft.getByText(/This selection exceeds/).waitFor()
  assert.equal(await draft.getByRole('button', { name: 'Download context' }).count(), 0)
  await page.getByLabel('Export budget').fill('4000')
  await page.getByLabel('Export format').selectOption('json')
  await page.getByRole('button', { name: 'Preview export', exact: true }).click()
  const downloadContext = draft.getByRole('button', { name: 'Download context' })
  await downloadContext.waitFor()
  const parsed = JSON.parse(await draft.locator('pre').innerText())
  if (process.env.PANEL_CONTEXT_SCREENSHOT)
    await page.screenshot({ path: process.env.PANEL_CONTEXT_SCREENSHOT, fullPage: true })
  assert.equal(parsed.memory[0].revision, 3)
  assert.equal(parsed.memory[0].sources[0].conversation_id, conversation_id)
  assert.equal(parsed.messages[0].message_id, message_id)
  const openCitation = draft.getByRole('button', { name: `Open source ${message_id}` })
  await openCitation.click()
  const citation = page.getByRole('dialog', { name: 'Source message' })
  await citation.locator('article.highlighted').waitFor()
  await page.keyboard.press('Escape')
  await citation.waitFor({ state: 'hidden' })
  assert.equal(await openCitation.evaluate((element) => element === document.activeElement), true)
  await downloadContext.click()
  const confirmation = page.getByRole('dialog', { name: 'Confirm context export' })
  await confirmation.getByLabel('Owner password').fill('incorrect')
  await confirmation.getByRole('button', { name: 'Confirm export', exact: true }).click()
  await confirmation.getByRole('alert').getByText('The owner password is incorrect.').waitFor()
  await confirmation.getByLabel('Owner password').fill(password)
  const downloading = page.waitForEvent('download')
  await confirmation.getByRole('button', { name: 'Confirm export', exact: true }).click()
  const content = await downloading
  assert.equal(content.suggestedFilename(), 'memrova-context.json')
  assert.deepEqual(JSON.parse(await readFile(await content.path(), 'utf8')), parsed)
  await confirmation.waitFor({ state: 'hidden' })
  assert.equal(await downloadContext.evaluate((element) => element === document.activeElement), true)
  await page.getByLabel('Export format').selectOption('markdown')
  await page.getByRole('button', { name: 'Preview export', exact: true }).click()
  await draft.getByRole('button', { name: 'Copy context' }).click()
  await confirmation.getByLabel('Owner password').fill(password)
  await confirmation.getByRole('button', { name: 'Confirm export', exact: true }).click()
  await page.getByText('Context copied.', { exact: true }).waitFor()
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^# Memrova context\n/)
  await page.getByLabel('Export format').selectOption('text')
  await page.getByRole('button', { name: 'Preview export', exact: true }).click()
  await draft.getByRole('button', { name: 'Download context' }).waitFor()
  assert.match(await draft.locator('pre').innerText(), /^<memrova-context/)
  await scopes.getByRole('button', { name: 'Global', exact: true }).click()
  await page.getByText('Selected 0 / 20', { exact: true }).waitFor()
  assert.equal(await draft.count(), 0)
  await scopes.getByRole('button', { name: 'browser-fixture', exact: true }).click()
  await verifyTimeline(page, message_id)
  await scopes.getByRole('button', { name: 'Global', exact: true }).click()
  await page.getByRole('heading', { name: 'Choose a record to review revisions' }).waitFor()
  assert.equal(await page.getByRole('region', { name: 'Revision comparison' }).count(), 0)
  const logout = page.waitForResponse((response) => response.url().endsWith('/v1/web/logout'))
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  assert.equal((await logout).status(), 200)
  assert.equal((await page.context().cookies()).length, 0)
  await page.getByRole('button', { name: 'Explore synthetic demo' }).click()
  await page.getByText('Finish workspace export').waitFor()
  if (process.env.PANEL_SCREENSHOT) await page.screenshot({ path: process.env.PANEL_SCREENSHOT })
  const paletteButton = page.getByRole('button', { name: 'Search workspace', exact: true })
  await paletteButton.focus()
  await page.keyboard.press('Control+k')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await palette.waitFor()
  assert.equal(
    await palette.getByRole('textbox').evaluate((element) => element === document.activeElement),
    true,
  )
  await page.keyboard.press('Escape')
  await palette.waitFor({ state: 'hidden' })
  assert.equal(await paletteButton.evaluate((element) => element === document.activeElement), true)
  await page.getByRole('button', { name: 'Analytics', exact: true }).click()
  await scopes.getByRole('button', { name: 'atlas', exact: true }).click()
  await page.getByText('gpt-5', { exact: true }).waitFor()
  assert.equal(await page.getByText('Claude', { exact: true }).count(), 0)
  await page.getByRole('button', { name: /Open source demo-original/ }).click()
  await page.getByRole('article', { name: 'Message demo-original' }).waitFor()
  assert.equal(await page.locator('.highlighted').count(), 1)
  await page
    .getByRole('navigation', { name: 'Workspace', exact: true })
    .getByRole('button', { name: 'Search', exact: true })
    .click()
  await page.getByRole('textbox', { name: 'Search query' }).fill('JSONL')
  await page.getByRole('button', { name: 'Search', exact: true }).last().click()
  await page
    .getByRole('article')
    .filter({ hasText: 'Export workspace history as JSONL' })
    .getByRole('button', { name: /Open source demo-original/ })
    .click()
  await page.getByRole('article', { name: 'Message demo-original' }).waitFor()
  assert.equal(await page.locator('.highlighted').count(), 1)
  await page.getByRole('button', { name: 'Timeline', exact: true }).click()
  await page.getByRole('button', { name: /Export workspace history as JSONL/ }).click()
  const revision = page.getByLabel('Comparison revision', { exact: true })
  await revision.selectOption('3')
  const demoSnapshot = page.getByRole('region', { name: 'Comparison snapshot' })
  await demoSnapshot.getByText('Conflict variant', { exact: true }).waitFor()
  await page.getByLabel('Compare by', { exact: true }).selectOption('date')
  await page.getByLabel('Comparison date (UTC)', { exact: true }).fill('2026-12-26')
  await demoSnapshot.getByText('r2', { exact: true }).waitFor()
  assert.equal(await demoSnapshot.getByText('Conflict variant', { exact: true }).count(), 0)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByLabel('Language', { exact: true }).selectOption('ru')
  await page.getByRole('heading', { name: 'Настройки', exact: true }).waitFor()
  assert.equal(await page.locator('html').getAttribute('lang'), 'ru')
  const theme = page.getByLabel('Тема', { exact: true })
  const accent = page.getByLabel('Акцент', { exact: true })
  for (const value of ['light', 'dark']) {
    await theme.selectOption(value)
    assert.equal(await page.locator('html').getAttribute('data-theme'), value)
    for (const color of ['violet', 'mint', 'blue', 'amber']) {
      await accent.selectOption(color)
      assert.equal(await page.locator('html').getAttribute('data-accent'), color)
      await assertContrast(page)
    }
  }
  await theme.selectOption('system')
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
    assert.equal(
      await page.locator('html').evaluate((element) => getComputedStyle(element).colorScheme),
      colorScheme,
    )
    await assertContrast(page)
  }
  await page.getByLabel('Плотность', { exact: true }).selectOption('compact')
  assert.equal(await page.locator('html').getAttribute('data-density'), 'compact')
  await page.getByRole('button', { name: 'Аналитика', exact: true }).click()
  await page.getByRole('heading', { name: 'Активность по дням (UTC)', exact: true }).waitFor()
  for (const width of [1440, 768, 720, 360]) {
    await page.setViewportSize({ width, height: 800 })
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `overflow at ${width}px`,
    )
  }
  const navigation = page.getByRole('button', { name: 'Навигация', exact: true })
  await navigation.click()
  assert.equal(await navigation.getAttribute('aria-expanded'), 'true')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.activeElement?.classList.contains('mobile-toggle'))
  await navigation.press('Enter')
  await page.getByRole('button', { name: 'Устройства', exact: true }).click()
  await page.getByText('Build workstation').waitFor()
  await page.context().setOffline(true)
  await page.getByText('Браузер вне сети.').waitFor()
  await page.context().setOffline(false)
  await page.reload()
  assert.equal(await page.locator('html').getAttribute('lang'), 'ru')
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'system')
  assert.equal(await page.locator('html').getAttribute('data-accent'), 'amber')
  assert.equal(await page.locator('html').getAttribute('data-density'), 'compact')
  assert.deepEqual(errors, [])
  await verifyRestrictedLoginModes(browser, server.url)
  console.log(`Memrova panel passed on Chromium ${browser.version()} at 1440, 768, 720 and 360 px`)
} finally {
  await browser?.close()
  await app?.close()
  await rm(home, { recursive: true, force: true })
}
