import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { randomUUID, randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setup } from '../dist/apps/server/auth.js'
import { start } from '../dist/apps/server/index.js'
import { connect, file } from '../dist/packages/database/index.js'
import { applyOwner } from '../dist/packages/sync/index.js'
import { Client } from '../dist/packages/sdk/index.js'

const { chromium } = createRequire(new URL('../apps/web/package.json', import.meta.url))('playwright')
const home = await mkdtemp(join(tmpdir(), 'memrova-panel-'))
const backupHome = await mkdtemp(join(tmpdir(), 'memrova-panel-backup-'))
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
    const history = db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)')
    history.run(stream, 'legacy-message', conversation_id, 2, 'Legacy message without metadata.', 'null')
    history.run(
      stream,
      'other-branch-message',
      conversation_id,
      3,
      'Message from the experimental branch.',
      '{"branch":"experiment"}',
    )
    history.run(
      stream,
      'activity-branch-message',
      'experiment-only',
      1,
      'Analytics source on the experimental branch.',
      '{"branch":"experiment","occurred_at":"2026-01-05T00:00:00.000Z"}',
    )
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

function seedGraph(messageId, conversationId) {
  const stream = 'project:browser-fixture'
  const proof = '8'.repeat(64)
  const foreignProof = '9'.repeat(64)
  const planId = 'graph-plan-' + 'synthetic-plan-'.repeat(7)
  const { db } = connect(file(home, 'browser-fixture'))
  try {
    const saved = applyOwner(db, stream, {
      type: 'message.put',
      op_id: 'graph-fixture-proof',
      entity_id: proof,
      base_rev: null,
      payload: {
        id: proof,
        conversation_id: conversationId,
        source: 'codex',
        profile: 'fixture',
        native_id: proof,
        native_key: proof,
        seq: 2,
        role: 'assistant',
        kind: 'text',
        occurred_at: '2026-01-02T00:00:00.000Z',
        redacted_text: 'The graph fixture confirms an independent archive restore.',
        origin_type: 'log',
        branch: 'main',
      },
    })
    assert.equal(saved.outcome, 'applied')
    const foreign = applyOwner(db, stream, {
      type: 'message.put',
      op_id: 'graph-foreign-proof',
      entity_id: foreignProof,
      base_rev: null,
      payload: {
        id: foreignProof,
        conversation_id: conversationId,
        source: 'codex',
        profile: 'fixture',
        native_id: foreignProof,
        native_key: foreignProof,
        seq: 3,
        role: 'user',
        kind: 'text',
        occurred_at: '2026-01-03T00:00:00.000Z',
        redacted_text: 'Message from the other branch of the same conversation.',
        origin_type: 'log',
        branch: 'graph-other',
      },
    })
    assert.equal(foreign.outcome, 'applied')
    function memory(
      entity_id,
      kind,
      body,
      { branch = 'main', evidence = messageId, edges = [], base_rev = null } = {},
    ) {
      const result = applyOwner(db, stream, {
        type: base_rev ? 'memory.update' : 'memory.create',
        op_id: `${entity_id}-${base_rev ?? 'new'}`,
        entity_id,
        base_rev,
        payload: { kind, status: 'observed', body, branch, evidence: [{ message_id: evidence }], edges },
      })
      assert.equal(result.outcome, 'applied')
    }
    memory('graph-check', 'solution', 'Verify the graph archive restore. Проверка архива.')
    memory(planId, 'decision', 'Start the graph package export.')
    memory('graph-older-input', 'fact', 'Prior export requirement.', {
      edges: [{ relation: 'uses', target: planId, evidence: messageId }],
    })
    for (let i = 1; i <= 125; i++) {
      memory(`graph-catalog-${i}`, 'fact', `Graph catalog record ${i}.`, {
        edges: i <= 13 ? [{ relation: 'uses', target: 'graph-check', evidence: messageId }] : [],
      })
    }
    memory('graph-foreign', 'fact', 'Foreign branch graph record.', {
      branch: 'graph-other',
      evidence: foreignProof,
    })
    memory('graph-manifest', 'architecture', 'Read the graph package manifest.')
    memory(planId, 'decision', 'Coordinate the graph package export.', {
      base_rev: 1,
      edges: [
        { relation: 'verified_by', target: 'graph-check', evidence: proof },
        { relation: 'depends_on', target: 'graph-manifest', evidence: messageId },
        { relation: 'uses', target: 'graph-foreign', evidence: proof },
        { relation: 'fixes', target: 'graph-check', evidence: foreignProof },
      ],
    })
  } finally {
    db.close()
  }
  return proof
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

async function verifyCustomThemes(page) {
  await page.getByRole('heading', { name: 'Custom theme', exact: true }).waitFor()
  const root = page.locator('html')
  const property = (target, key) =>
    target.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name).trim(), key)
  const previous = await property(root, '--background')
  const json = page.getByLabel('Theme JSON', { exact: true })
  const previewButton = page.getByRole('button', { name: 'Preview JSON', exact: true })
  const apply = page.getByRole('button', { name: 'Apply theme', exact: true })
  const preview = page.getByRole('region', { name: 'Theme preview' })
  const picker = page.locator('input[type="file"]')
  const remote = 'https://theme-fixture.invalid/image'
  const requests = []
  const track = (request) => requests.push(new URL(request.url()).pathname)
  await page.context().route('https://theme-fixture.invalid/**', (route) => route.abort())
  page.on('request', track)
  let dark
  try {
    for (const [source, failure] of [
      ['body { color: red }', /Enter valid JSON/],
      ['null', /JSON object/],
      ['{"rail":"#222"}', /unknown token/],
      ['{"__proto__":"#222"}', /unknown token/],
      [JSON.stringify({ background: `url("${remote}")` }), /Use a hex color for background/],
      [JSON.stringify({ accent: '#abc; color:red' }), /Use a hex color for accent/],
      [`{"background":"url(${remote})","background":"${previous}"}`, /appear once/],
      [JSON.stringify({ text: previous }), /Low contrast for text/],
      [JSON.stringify({ focus: previous }), /Low contrast for focus/],
    ]) {
      await json.fill(source)
      await previewButton.click()
      await page.getByRole('alert').getByText(failure).waitFor()
      assert.equal(await apply.isDisabled(), true)
      assert.equal(await property(root, '--background'), previous)
    }

    await page.getByRole('button', { name: 'Light example', exact: true }).click()
    await preview.waitFor()
    await page.getByRole('status').getByText('Contrast check passed.').waitFor()
    assert.equal(await property(preview, '--background'), '#f7fbfa')
    assert.equal(await property(root, '--background'), previous)
    const example = await json.inputValue()
    await json.fill(example + '\n')
    assert.equal(await apply.isDisabled(), true)
    await previewButton.click()
    await preview.waitFor()
    await previewButton.focus()
    await page.keyboard.press('Tab')
    assert.equal(await apply.evaluate((element) => element === document.activeElement), true)
    await page.keyboard.press('Enter')
    await page.getByText('Custom theme applied.', { exact: true }).waitFor()
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'custom')
    assert.equal(await property(root, '--background'), '#f7fbfa')
    assert.equal(await property(root, 'color-scheme'), 'light')
    assert.equal(await property(apply, 'outline-color'), 'rgb(11, 91, 75)')
    assert.equal(await property(apply, 'outline-width'), '2px')
    await assertContrast(page)
    for (const width of [1440, 768, 360]) {
      await page.setViewportSize({ width, height: 800 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    if (process.env.PANEL_THEME_SCREENSHOT) {
      await page.evaluate(() => window.scrollTo(0, 0))
      await json.evaluate((element) => {
        element.scrollTop = 0
      })
      await page.screenshot({ path: process.env.PANEL_THEME_SCREENSHOT, fullPage: true })
    }
    await page.setViewportSize({ width: 1440, height: 900 })

    await json.fill('{"accent":"#145b50"}')
    await previewButton.click()
    await preview.waitFor()
    assert.equal(await property(preview, '--background'), '#f7fbfa')
    assert.equal(await property(preview, '--accent'), '#145b50')
    assert.equal(await property(root, '--accent'), '#155d50')
    await page.getByRole('button', { name: 'Dark example', exact: true }).click()
    dark = JSON.parse(await json.inputValue())
    assert.equal(await property(preview, '--background'), '#111821')
    await picker.setInputFiles({
      name: 'oversized.json',
      mimeType: 'application/json',
      buffer: Buffer.alloc(4097, ' '),
    })
    await page.getByRole('alert').getByText('Theme JSON can be up to 4 KB.').waitFor()
    assert.equal(await apply.isDisabled(), true)
    await picker.setInputFiles({
      name: 'memrova-dark.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(dark)),
    })
    await page.getByText('JSON file loaded.', { exact: true }).waitFor()
    await previewButton.click()
    await apply.click()
    await page.waitForFunction(
      () => document.documentElement.style.getPropertyValue('--background') === '#111821',
    )
    assert.equal(await property(root, 'color-scheme'), 'dark')
    await assertContrast(page)
    await page.getByRole('button', { name: 'Remove custom theme', exact: true }).click()
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
    assert.equal(await property(root, '--background'), previous)
    await page.getByRole('button', { name: 'Dark example', exact: true }).click()
    await apply.click()
    await page.waitForFunction(
      () => document.documentElement.style.getPropertyValue('--background') === '#111821',
    )
    assert.deepEqual(requests, [], 'Import, preview, apply and reset are local')
  } finally {
    page.off('request', track)
  }
  await page.reload()
  await page.waitForFunction(
    () => document.documentElement.style.getPropertyValue('--background') === '#111821',
  )
  assert.equal(await root.getAttribute('data-theme'), 'custom')
  await page.getByRole('button', { name: 'Explore synthetic demo' }).click()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  return dark
}

async function verifyKnowledgeGraph(page, proof) {
  await page.route('**/v1/graph', (route) => route.fulfill({ status: 503, json: { code: 'server_error' } }), {
    times: 1,
  })
  await page.getByRole('button', { name: 'Knowledge graph', exact: true }).click()
  await page.getByRole('alert').getByRole('button', { name: 'Retry' }).click()
  const diagram = page.getByRole('region', { name: 'Relationship diagram' })
  const plan = diagram.getByRole('button', { name: 'Select node Coordinate the graph package export.' })
  const old = diagram.getByRole('button', { name: /Select node Verify the graph archive restore/ })
  const details = page.getByRole('region', { name: 'Selected node' })
  const relationships = details.getByRole('table', { name: 'Selected node relationships' })
  await page.getByText('Nodes on this page 20 · Relationships 1').waitFor()
  assert.equal(await diagram.locator('.graph-edge').count(), 1)
  assert.equal(await old.count(), 0)
  await plan.press('Enter')
  assert.equal(await plan.getAttribute('aria-pressed'), 'true')
  await page.getByRole('button', { name: 'Inspect node' }).press('Enter')
  assert.equal(await details.evaluate((element) => element === document.activeElement), true)
  await relationships.getByRole('button', { name: 'Prior export requirement.' }).waitFor()
  assert.equal(await relationships.getByRole('row').count(), 4)
  assert.equal(await relationships.getByText(/Foreign branch|Fixes/).count(), 0)

  await page.getByRole('button', { name: 'One-hop neighborhood' }).click()
  await old.waitFor()
  assert.equal(await diagram.getByRole('button').count(), 4)
  assert.equal(await diagram.locator('.graph-edge-active').count(), 3)
  const group = page.getByRole('checkbox', { name: 'Group by category' })
  await group.uncheck()
  assert.equal(await diagram.locator('.graph-group').count(), 0)
  await group.check()
  assert.equal(await diagram.locator('.graph-group').count(), 4)
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
  assert.equal(await page.getByLabel('Graph zoom', { exact: true }).innerText(), '125%')
  await page.getByRole('button', { name: 'Reset zoom', exact: true }).click()
  assert.equal(await page.getByLabel('Graph zoom', { exact: true }).innerText(), '100%')
  if (process.env.PANEL_GRAPH_SCREENSHOT)
    await page.screenshot({ path: process.env.PANEL_GRAPH_SCREENSHOT, fullPage: true })

  await page.setViewportSize({ width: 360, height: 800 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.ok(await diagram.evaluate((element) => element.scrollWidth > element.clientWidth))
  await page.getByRole('button', { name: 'Table', exact: true }).press('Enter')
  const table = page.getByRole('table', { name: 'Graph records' })
  assert.equal(await table.getByRole('row').count(), 5)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 768, height: 900 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1440, height: 900 })

  await relationships.getByRole('button', { name: /Verify the graph archive restore/ }).press('Enter')
  const nextRelationships = page.getByRole('button', { name: 'Next relationships', exact: true })
  await nextRelationships.waitFor()
  assert.equal(await relationships.getByRole('row').count(), 13)
  await nextRelationships.click()
  const accepted = relationships.getByRole('row').filter({ hasText: 'Verified by' })
  await accepted.getByText('Incoming', { exact: false }).waitFor()
  assert.equal(await table.getByRole('row').count(), 4)
  const source = accepted.getByRole('button', { name: `Open relationship evidence ${proof}` })
  const dialog = page.getByRole('dialog', { name: 'Source message' })
  await page.route(
    '**/v1/graph/evidence',
    (route) => route.fulfill({ status: 404, json: { code: 'graph_source_unavailable' } }),
    { times: 1 },
  )
  await source.click()
  await dialog.getByText('Source unavailable', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await source.click()
  await dialog
    .locator('article.highlighted')
    .getByText('The graph fixture confirms an independent archive restore.')
    .waitFor()
  assert.equal(await dialog.getByRole('article').count(), 1)
  assert.equal(await dialog.getByText(/Message from the other branch/).count(), 0)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await source.evaluate((element) => element === document.activeElement), true)
  await page.getByRole('button', { name: 'Previous relationships', exact: true }).click()
  await relationships.getByRole('button', { name: 'Graph catalog record 1.', exact: true }).waitFor()

  await page.getByRole('button', { name: 'One-hop neighborhood' }).click()
  await page.getByText('Nodes on this page 20 · Relationships 1').waitFor()
  let pageNumber = 1
  while (pageNumber < 7) {
    await page.getByRole('button', { name: 'Next nodes', exact: true }).click()
    await table.waitFor()
    await page.getByText(`Page ${++pageNumber}`, { exact: true }).waitFor()
  }
  await table.getByRole('button', { name: /Verify the graph archive restore/ }).waitFor()
  assert.equal(await table.getByRole('button', { name: /Foreign branch/ }).count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Next nodes', exact: true }).isEnabled(), false)
  await page.getByRole('button', { name: 'Previous nodes', exact: true }).click()
  await table.waitFor()
  await page.getByText('Page 6', { exact: true }).waitFor()
  assert.equal(await table.getByRole('button', { name: /Verify the graph archive restore/ }).count(), 0)
  const relation = page.getByLabel('Relationship type', { exact: true })
  await relation.selectOption('depends_on')
  await table.getByRole('button', { name: 'Read the graph package manifest.' }).waitFor()
  assert.equal(await table.getByRole('button', { name: /Verify the graph archive restore/ }).count(), 0)
  await relation.selectOption('')
  await page.getByLabel('Node category', { exact: true }).selectOption('solution')
  await table.getByRole('button', { name: /Verify the graph archive restore/ }).waitFor()
  assert.equal(await table.getByRole('row').count(), 2)
  await page.getByLabel('Find a node', { exact: true }).fill('absent')
  await page.getByText('No nodes match the filters', { exact: true }).waitFor()

  await page.getByLabel('Branch', { exact: true }).fill('graph-other')
  await diagram.getByRole('button', { name: /Foreign branch graph record/ }).waitFor()
  assert.equal(await details.count(), 0)
  assert.equal(await diagram.getByRole('button').count(), 1)
  await page.getByLabel('Branch', { exact: true }).fill('main')
  await plan.waitFor()
  assert.equal(await diagram.getByRole('button', { name: /Foreign branch/ }).count(), 0)

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByLabel('Language', { exact: true }).selectOption('ru')
  await page.getByRole('button', { name: 'Граф знаний', exact: true }).click()
  await page.getByRole('button', { name: 'Следующие узлы', exact: true }).waitFor()
  await page.getByLabel('Найти узел', { exact: true }).fill('проверка архива')
  await page.getByRole('button', { name: /Выбрать узел Verify the graph archive restore/ }).click()
  await page.getByRole('button', { name: 'Следующие связи', exact: true }).click()
  await page
    .getByRole('region', { name: 'Выбранный узел' })
    .getByRole('row')
    .filter({ hasText: 'Проверено через' })
    .waitFor()
  await page.getByRole('button', { name: 'Настройки', exact: true }).click()
  await page.getByLabel('Язык', { exact: true }).selectOption('en')
  await page.getByRole('button', { name: 'Knowledge graph', exact: true }).click()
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
  const context = await browser.newContext()
  const page = await context.newPage()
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
    await context.close()
  }
}

async function verifyOfflineShell(page, url) {
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  const fetchMode = async () =>
    (await fetch('/v1/web/mode', { headers: { 'x-memrova-protocol': '1' } })).status
  assert.equal(await page.evaluate(fetchMode), 200)
  const context = page.context()
  const second = await context.newPage()
  second.setDefaultTimeout(7500)
  try {
    await context.setOffline(true)
    const navigation = await second.goto(url)
    assert.ok(navigation?.ok() && navigation.fromServiceWorker())
    await second.getByRole('button', { name: 'Explore synthetic demo', exact: true }).waitFor()
    await second.waitForFunction(() => navigator.serviceWorker.controller !== null)
    const cachedPaths = await second.evaluate(async () => {
      const entries = await Promise.all(
        (await caches.keys()).map(async (key) => (await caches.open(key)).keys()),
      )
      return entries.flat().map((entry) => new URL(entry.url).pathname)
    })
    assert.ok(cachedPaths.includes('/'))
    assert.ok(cachedPaths.some((path) => path.startsWith('/assets/') && path.endsWith('.js')))
    assert.deepEqual(
      cachedPaths.filter((path) => path.startsWith('/v1/')),
      [],
    )
    await assert.rejects(second.evaluate(fetchMode), /Failed to fetch/)
    if (process.env.PANEL_OFFLINE_SCREENSHOT)
      await second.screenshot({ path: process.env.PANEL_OFFLINE_SCREENSHOT })
  } finally {
    await context.setOffline(false)
    await second.close()
  }
}

try {
  await setup(home, password)
  const backupDirectory = join(backupHome, 'archives')
  await mkdir(backupDirectory, { mode: 0o700 })
  const journal = { path: join(backupHome, 'journal.mrv'), key: randomBytes(32) }
  const server = await start({ home, web: true, backupDirectory, journal }, '127.0.0.1', 0)
  app = server.app
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium',
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.url })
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
  await verifyOfflineShell(page, server.url)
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
  const workspace = page.getByRole('navigation', { name: 'Workspace', exact: true })
  await workspace.getByRole('button', { name: 'Overview', exact: true }).click()
  await page.getByRole('button', { name: 'Conversations 1', exact: true }).waitFor()
  const branch = page.getByRole('textbox', { name: 'Branch', exact: true })
  await branch.fill('experiment')
  await page.getByRole('button', { name: 'Conversations 2', exact: true }).click()
  await page.getByRole('button', { name: /experiment-only/ }).waitFor()
  await branch.fill('main')
  await page.getByRole('button', { name: /2 messages/ }).click()
  await page.getByText('Legacy message without metadata.', { exact: true }).waitFor()
  assert.equal(await page.getByText('Message from the experimental branch.', { exact: true }).count(), 0)
  await branch.fill('experiment')
  await page.getByRole('button', { name: /2 messages/ }).click()
  await page.getByText('Message from the experimental branch.', { exact: true }).waitFor()
  assert.equal(await page.getByText(/Use JSONL for the workspace export/).count(), 0)
  await branch.fill('main')
  await page.getByRole('button', { name: 'Analytics', exact: true }).click()
  await page.getByRole('button', { name: 'Open source activity-branch-message', exact: true }).click()
  await page.getByRole('article', { name: 'Message activity-branch-message' }).waitFor()
  assert.equal(await branch.inputValue(), 'experiment')
  await branch.fill('main')
  await page
    .getByRole('navigation', { name: 'Workspace', exact: true })
    .getByRole('button', { name: 'Search', exact: true })
    .click()
  assert.equal(await page.locator('label.branch').evaluate((el) => getComputedStyle(el).flexDirection), 'row')
  const query = page.getByRole('textbox', { name: 'Search query' })
  const askMemory = page.getByRole('button', { name: 'Ask Memory', exact: true })
  assert.equal(await askMemory.isDisabled(), true)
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
  const resultCount = page.getByText(/\d+ memory records? · \d+ messages? in the returned page/)
  assert.equal(await resultCount.innerText(), '1 memory record · 1 message in the returned page')
  const messageMatch = page.getByText(/FTS5 phrase match/)
  await messageMatch.waitFor()
  assert.equal(await askMemory.getAttribute('aria-pressed'), 'false')
  await askMemory.click()
  await page.getByRole('heading', { name: 'Cited memory excerpts', exact: true }).waitFor()
  assert.equal(await askMemory.getAttribute('aria-pressed'), 'true')
  assert.equal(await messageMatch.count(), 0)
  if (process.env.PANEL_ASK_SCREENSHOT)
    await page.screenshot({ path: process.env.PANEL_ASK_SCREENSHOT, fullPage: true })
  await askMemory.click()
  await page.getByRole('heading', { name: 'Matches', exact: true }).waitFor()
  assert.equal(await askMemory.getAttribute('aria-pressed'), 'false')
  await messageMatch.waitFor()
  await askMemory.click()
  await hit.getByRole('button', { name: `Open source ${message_id}`, exact: true }).click()
  const original = page.locator('article.highlighted')
  await original.getByText('Use JSONL for the workspace export.', { exact: false }).waitFor()
  assert.equal(await original.evaluate((element) => element === document.activeElement), true)
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await resultCount.waitFor()
  assert.equal(await query.inputValue(), 'JSONL')
  await hit.getByRole('button', { name: `Open source ${message_id}`, exact: true }).click()
  await original.waitFor()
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
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^# Memrova context\r?\n/)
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
  const graphProof = seedGraph(message_id, conversation_id)
  await scopes.getByRole('button', { name: 'browser-fixture', exact: true }).click()
  await verifyKnowledgeGraph(page, graphProof)
  await scopes.getByRole('button', { name: 'Global', exact: true }).click()
  await page.getByText('No records in this workspace and branch', { exact: true }).waitFor()
  await page
    .getByRole('navigation', { name: 'Management' })
    .getByRole('button', { name: 'Backups', exact: true })
    .click()
  assert.equal(await page.locator('label.branch').count(), 0)
  await page.getByText('Archive verified', { exact: true }).waitFor()
  await page.getByText(/^snapshot-.*\.mrv$/).waitFor()
  const createBackup = page.getByRole('button', { name: 'Create encrypted backup' })
  await createBackup.click()
  await page.getByText(/^manual-.*\.mrv$/).waitFor()
  if (process.env.PANEL_BACKUP_SCREENSHOT)
    await page.screenshot({ path: process.env.PANEL_BACKUP_SCREENSHOT })
  await page.setViewportSize({ width: 360, height: 800 })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await createBackup.click()
  await page
    .getByRole('alert')
    .getByText(/Wait a minute/)
    .waitFor()
  await page.getByRole('button', { name: 'Refresh status' }).click()
  await page.getByRole('alert').waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 1440, height: 900 })
  const logout = page.waitForResponse((response) => response.url().endsWith('/v1/web/logout'))
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  assert.equal((await logout).status(), 200)
  assert.equal((await page.context().cookies()).length, 0)
  await page.getByRole('button', { name: 'Explore synthetic demo' }).click()
  await page.getByText('Finish workspace export').waitFor()
  if (process.env.PANEL_SCREENSHOT) await page.screenshot({ path: process.env.PANEL_SCREENSHOT })
  if (process.env.PANEL_MOBILE_SCREENSHOT) {
    const viewport = page.viewportSize()
    await page.setViewportSize({ width: 360, height: 800 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.screenshot({ path: process.env.PANEL_MOBILE_SCREENSHOT, fullPage: true })
    await page.setViewportSize(viewport)
  }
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
  await page.getByRole('button', { name: 'Knowledge graph', exact: true }).click()
  await page.getByRole('button', { name: /Select node Export workspace history as JSONL/ }).click()
  await page.getByRole('button', { name: 'Open relationship evidence demo-implementation' }).click()
  await page
    .getByRole('dialog', { name: 'Source message' })
    .getByRole('article', { name: 'Message demo-implementation' })
    .waitFor()
  await page.keyboard.press('Escape')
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
  const customPalette = await verifyCustomThemes(page)
  await page.getByLabel('Language', { exact: true }).selectOption('ru')
  await page.getByRole('heading', { name: 'Настройки', exact: true }).waitFor()
  await page.getByRole('heading', { name: 'Пользовательская тема', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Светлый пример', exact: true }).click()
  await page.getByRole('region', { name: 'Предпросмотр темы' }).waitFor()
  await page.getByRole('button', { name: 'Сбросить пользовательскую тему', exact: true }).click()
  await page.getByText('Пользовательская тема сброшена.', { exact: true }).waitFor()
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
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
  await page.evaluate((palette) => {
    const key = 'memrova-appearance'
    const saved = JSON.parse(localStorage.getItem(key))
    saved.customTheme = { ...palette, background: 'url(https://theme-fixture.invalid/stored)' }
    localStorage.setItem(key, JSON.stringify(saved))
  }, customPalette)
  await page.reload()
  assert.equal(await page.locator('html').getAttribute('lang'), 'ru')
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'system')
  assert.equal(await page.locator('html').getAttribute('data-accent'), 'amber')
  assert.equal(await page.locator('html').getAttribute('data-density'), 'compact')
  assert.equal(
    await page.locator('html').evaluate((element) => element.style.getPropertyValue('--background')),
    '',
  )
  assert.equal(
    await page.evaluate(() => 'customTheme' in JSON.parse(localStorage.getItem('memrova-appearance'))),
    false,
  )
  assert.deepEqual(errors, [])
  await verifyRestrictedLoginModes(browser, server.url)
  console.log(`Memrova panel passed on Chromium ${browser.version()} at 1440, 768, 720 and 360 px`)
} finally {
  await browser?.close()
  await app?.close()
  await rm(home, { recursive: true, force: true })
  await rm(backupHome, { recursive: true, force: true })
}
