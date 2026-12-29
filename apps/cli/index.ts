#!/usr/bin/env node
import { homedir, hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { migrate, status } from '../../packages/database/index.js'

import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, writeFileSync, lstatSync } from 'node:fs'
process.umask(0o077)

async function hidden(label: string) {
  if (!process.stdin.isTTY || !process.stderr.isTTY)
    throw new RangeError('A terminal is required for secret input')
  const { default: password } = await import('@inquirer/password')
  return password({ message: label }, { output: process.stderr })
}
function recoveryKey(keyFile: string) {
  const info = lstatSync(keyFile)
  if (
    !info.isFile() ||
    info.size > 128 ||
    (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
  )
    throw new RangeError('Private recovery key file required')
  const hex = readFileSync(keyFile, 'utf8').trim()
  if (!/^[a-f0-9]{64}$/i.test(hex)) throw new RangeError('Check --path and --key-file')
  return Buffer.from(hex, 'hex')
}
async function main() {
  const str = { type: 'string' } as const
  const {
    values: v,
    positionals: [cmd, ...args],
  } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      url: str,
      name: str,
      host: str,
      port: str,
      cert: str,
      key: str,
      home: str,
      branch: str,
      message: str,
      'include-attachments': { type: 'boolean' },
      after: str,
      confirmation: str,
      root: str,
      project: str,
      source: str,
      sources: str,
      'sources-sha256': str,
      'harness-version': str,
      'startup-hook': { type: 'boolean' },
      'replace-revoked': { type: 'boolean' },
      'context-model': str,
      path: str,
      profile: str,
      'profile-path': str,
      target: str,
      journal: str,
      'backup-dir': str,
      'consolidate-project': str,
      's3-config': str,
      sha256: str,
      'key-file': str,
      'telegram-owner': str,
      'telegram-bridge': str,
      'telegram-file': str,
      'telegram-notifications': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      lang: str,
      web: { type: 'boolean' },
      offline: { type: 'boolean' },
      local: { type: 'boolean' },
      consent: { type: 'boolean' },
      paused: { type: 'boolean' },
      'auto-checkpoint': { type: 'boolean' },
      private: { type: 'boolean' },
    },
  })
  const home = resolve(v.home || process.env.MEMROVA_HOME || join(homedir(), '.memrova'))
  const root = realpathSync(v.root ?? process.cwd())
  const [action, id] = args
  const ru = (v.lang ?? process.env.LANG)?.startsWith('ru')
  if (v.help || cmd === 'help')
    return {
      name: 'Memrova — One memory. Every agent.',
      note: ru
        ? 'Для изоляции используйте отдельный --home и флаг --local при запуске службы и импорте.'
        : 'Use a separate --home and --local for isolated daemon and imports.',
      commands: [
        'status | doctor | migrate [project IDs]',
        'server setup | server start [--web] [--cert FILE --key FILE] [--journal FILE --key-file FILE [--backup-dir DIR]] | server pair',
        'server start --consolidate-project ID [--home DIR]',
        'server start --web --cert FILE --key FILE --url HTTPS_URL --telegram-owner ID [--telegram-notifications]',
        'server start --telegram-bridge DIR | telegram check [--telegram-file FILE] [--telegram-bridge DIR] | telegram run --telegram-file FILE --telegram-bridge DIR',
        'admin backup start|status [--url URL]',
        'setup [--url URL] [--name NAME] [--replace-revoked]',
        'projects [add ID] | devices [sync|sync-status|revoke ID] | admin login-link [--offline] | admin web mode password|link|mini',
        'autostart plan|apply|verify|uninstall --home DIR --project ID --root DIR --path UNIT [--source TYPE --profile NAME --profile-path DIR]',
        'daemon --project ID --root DIR --sources FILE [--local] [--paused|--private] | collectors --root DIR [--local]',
        'daemon --project ID --root DIR [--local] [--branch NAME] [--source claude-code|codex --profile NAME --path DIR --auto-checkpoint]',
        'daemon --project ID --root DIR [--local] --source gemini-cli --profile NAME --path DIR --harness-version 0.74.1 [--paused|--private]',
        'daemon --project ID --root DIR [--local] --source opencode --profile NAME --path DB --harness-version 1.19.6|2.6.7 [--paused|--private]',
        'import --project ID --root DIR --profile NAME --source TYPE --path FILE [--consent] [--local] [--paused|--private]',
        'integrations list | integrations plan|apply|verify|uninstall --source TYPE --root DIR --path DIR [--harness-version VERSION] [--startup-hook [--context-model PROVIDER/MODEL]]',
        'sync --project ID | queue --project ID',
        'sync-report server|device --home DIR --project ID',
        'sync-report compare SERVER A B [SERVER2 A2 B2]',
        'mcp | search TEXT | context [TASK] | memory list|add|edit|forget | handoff save|get',
        'memory consolidate preview|apply --home DIR --project ID [--after ID] [--confirmation HASH]',
        'inspect-context [ID] [--root DIR] [--local]',
        'backup upload|download --path FILE --key-file FILE --s3-config FILE [--sha256 DIGEST]',
        'backup keygen|create|verify|journal|rotate | restore | export | data import',
        'attachment add --home DIR --project ID --branch NAME --message ID --root DIR --path FILE --consent',
        'export --target DIR [--include-attachments] | data import --path DIR --target DIR --journal FILE --key-file FILE [--include-attachments]',
        'export markdown --home DIR --target FRESH_DIR',
      ],
    }
  if (v['consolidate-project'] !== undefined && (cmd !== 'server' || action !== 'start' || v.local))
    throw new RangeError('--consolidate-project is available when starting the server')
  if (cmd === 'integrations' && action === 'list')
    return (await import('../../packages/adapters/discovery.js')).discover()
  if (cmd === 'integrations' || cmd === 'uninstall') {
    const source = v.source
    const operation = cmd === 'uninstall' ? 'uninstall' : (action ?? 'plan')
    if (
      !v.root ||
      !v.path ||
      (source !== 'codex' &&
        source !== 'claude-code' &&
        source !== 'antigravity' &&
        source !== 'opencode' &&
        source !== 'gemini-cli') ||
      !['plan', 'apply', 'verify', 'uninstall'].includes(operation)
    )
      throw new RangeError(
        'Provide --source codex|claude-code|antigravity|opencode|gemini-cli, --root and --path',
      )
    const { register } = await import('../../packages/registration/index.js')
    return register(operation as Parameters<typeof register>[0], {
      source,
      profilePath: v.path,
      root,
      home,
      cli: realpathSync(process.argv[1]),
      harnessVersion: v['harness-version'],
      startupHook: v['startup-hook'],
      contextModel: v['context-model'],
    })
  }
  if (v['include-attachments'] && !(cmd === 'export' && !action) && !(cmd === 'data' && action === 'import'))
    throw new RangeError('--include-attachments is only available for portable export and import')
  if (cmd === 'attachment') {
    if (
      args.length !== 1 ||
      action !== 'add' ||
      !v.home ||
      !v.root ||
      !v.project ||
      !v.branch ||
      !v.message ||
      !v.path ||
      !v.consent ||
      v.local ||
      v.private ||
      v.paused
    )
      throw new RangeError(
        'Choose an offline server project, branch, message and approved text file with explicit --consent',
      )
    return (await import('../../packages/backup/attachments.js')).addAttachment(home, {
      project: v.project,
      root: resolve(v.root),
      branch: v.branch,
      message: v.message,
      path: resolve(v.path),
      consent: true,
    })
  }
  if (cmd === 'export' && action === 'markdown') {
    if (!v.home || !v.target || args.length !== 1)
      throw new RangeError('Usage: memrova export markdown --home DIR --target FRESH_DIR')
    return (await import('../../packages/backup/markdown.js')).exportMarkdown(home, v.target)
  }
  if (['backup', 'restore', 'export', 'data'].includes(cmd!)) {
    const api = await import('../../packages/backup/index.js')
    const path = v.path,
      target = v.target,
      keyFile = v['key-file']
    if (cmd === 'export' && target && !action) return api.exportData(home, target, v['include-attachments'])
    if (!keyFile) throw new RangeError('Provide --key-file outside the storage directory')
    if (action === 'keygen' && cmd === 'backup') {
      writeFileSync(keyFile, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
      return { created: true }
    }
    if (!path) throw new RangeError('Provide --path')
    const key = recoveryKey(keyFile)
    if (cmd === 'backup') {
      if (action === 'upload' || action === 'download') {
        if (v.local || v.offline) throw new RangeError('S3 transfer requires network mode')
        const config = v['s3-config']
        if (!config || args.length !== 1 || (action === 'upload' ? v.sha256 !== undefined : !v.sha256))
          throw new RangeError('Provide --s3-config and specify --sha256 for downloads only')
        const s3 = await import('../../packages/backup/s3.js')
        return action === 'upload'
          ? s3.uploadBackup(config, path, key)
          : s3.downloadBackup(config, path, key, v.sha256!)
      }
      if (action === 'rotate') return api.rotateBackups(home, path, key)
      if (action === 'create') return api.createBackup(home, path, key)
      if (action === 'verify') return api.verifyBackup(path, key)
      if (action === 'journal') return api.createDeletionJournal(home, path, key)
    }
    if (v.journal && target) {
      if (cmd === 'restore') return api.restoreBackup(path, target, key, v.journal)
      if (cmd === 'data' && action === 'import')
        return api.importData(path, target, { path: v.journal, key }, v['include-attachments'])
    }
    throw new RangeError('Check operation, --target and --journal')
  }
  if (cmd === 'mcp') {
    await (await import('../../packages/mcp/index.js')).mcp(home, root)
    return
  }
  if (cmd === 'autostart') {
    if (
      !v.home ||
      !v.project ||
      !v.root ||
      !v.path ||
      v.consent ||
      args.length !== 1 ||
      (action !== 'plan' && action !== 'apply' && action !== 'verify' && action !== 'uninstall')
    )
      throw new RangeError(
        'Choose plan|apply|verify|uninstall with explicit --home, --project, --root and --path. Historical import is separate.',
      )
    if (
      v.source !== undefined &&
      v.source !== 'codex' &&
      v.source !== 'claude-code' &&
      v.source !== 'opencode' &&
      v.source !== 'gemini-cli'
    )
      throw new RangeError('Choose --source codex, claude-code, opencode or gemini-cli')
    const { autostart } = await import('../daemon/autostart.js')
    return autostart(action, {
      unitPath: v.path,
      root,
      project: v.project,
      home,
      cli: realpathSync(process.argv[1]),
      local: v.local,
      branch: v.branch,
      source: v.source,
      sources: v.sources,
      sourcesDigest: v['sources-sha256'],
      harnessVersion: v['harness-version'],
      profilePath: v['profile-path'],
      profile: v.profile,
      paused: v.paused,
      private: v.private,
      autoCheckpoint: v['auto-checkpoint'],
    })
  }
  if (cmd === 'daemon') {
    // Collection and sync can leave a large nursery and compiled code resident
    // after a burst. Set these V8 options only at startup, before opening the
    // socket, keyring or databases. execve retains the service PID. Leave
    // explicit runtime options (including debuggers and preloads) untouched.
    if (
      process.platform === 'linux' &&
      process.versions.node === '24.22.3' &&
      process.execve &&
      !process.execArgv.length &&
      !process.env.NODE_OPTIONS
    ) {
      process.execve(
        process.execPath,
        [
          process.execPath,
          '--max-semi-space-size=1',
          '--optimize-for-size',
          '--no-opt',
          '--no-sparkplug',
          ...process.argv.slice(1),
        ],
        process.env,
      )
    }
    return (await import('../daemon/index.js')).daemon(home, v)
  }
  if (cmd === 'import') return (await import('../daemon/cache.js')).collect(home, v)
  if (cmd === 'hook') {
    const gemini = v.source === 'gemini-cli'
    const opencode = v.source === 'opencode'
    try {
      const event = JSON.parse(readFileSync(0, 'utf8'))
      if (
        event.hook_event_name !== (opencode ? 'OpenCodeRequest' : 'SessionStart') ||
        (opencode && realpathSync(process.cwd()) !== root) ||
        typeof event.cwd !== 'string' ||
        realpathSync(event.cwd) !== root ||
        (gemini &&
          (!['startup', 'resume'].includes(event.source) ||
            !event.session_id ||
            process.env.GEMINI_SESSION_ID !== event.session_id ||
            process.env.GEMINI_PROJECT_DIR !== event.cwd ||
            realpathSync(process.cwd()) !== root))
      )
        return {}
      const packet = await (await import('../daemon/ipc.js')).invoke(home, event.cwd, 'context_hook', {})
      const context = packet.result
      if (context && typeof context === 'object' && 'text' in context && context.text) {
        const age = packet.local
          ? 'local only'
          : 'last pull ' + (('last_pull' in packet && packet.last_pull) || 'unknown')
        return {
          hookSpecificOutput: {
            hookEventName: 'SessionStart',
            additionalContext: 'Memrova (' + age + ')\n' + context.text,
          },
        }
      }
      return {}
    } catch (error) {
      // Gemini also consumes hook JSON on stderr on command failure.
      if (gemini || opencode) return {}
      throw error
    }
  }
  if (cmd === 'collectors') {
    if (args.length || v.project || v.branch) throw new RangeError('Usage: collectors --root DIR [--local]')
    return (await import('../daemon/ipc.js')).invoke(home, root, 'collector_status', { local: v.local })
  }
  if (cmd === 'inspect-context') {
    if (args.length > 1 || v.branch || v.project)
      throw new RangeError('Usage: memrova inspect-context [ID] [--root DIR] [--local]')
    return (await import('../daemon/ipc.js')).invoke(home, root, 'context_inspect', {
      id: action,
      local: v.local,
    })
  }
  if (cmd === 'sync-report' && action === 'compare') {
    if (v.home || v.project || v.local)
      throw new RangeError('Provide only the saved sync reports for comparison')
    const result = (await import('../../packages/sync/compare.js')).compareFiles(args.slice(1))
    if (!result.clean) process.exitCode = 5
    return result
  }
  if (cmd === 'sync-report') {
    if (!v.home || !v.project || v.local || args.length !== 1 || (action !== 'device' && action !== 'server'))
      throw new RangeError('Usage: memrova sync-report server|device --home DIR --project ID')
    return (await import('../../packages/sync/report.js')).syncReport(home, v.project, action)
  }
  if (cmd === 'memory' && action === 'consolidate') {
    if (
      !v.home ||
      !v.project ||
      v.local ||
      args.length !== 2 ||
      (id !== 'preview' && id !== 'apply') ||
      (id === 'apply' ? !v.confirmation : v.confirmation !== undefined)
    )
      throw new RangeError(
        'Usage: memrova memory consolidate preview|apply --home DIR --project ID [--after ID]. Apply requires --confirmation HASH.',
      )
    return (await import('../../packages/sync/consolidation-command.js')).consolidateProject(
      home,
      v.project,
      v.after,
      v.confirmation,
    )
  }
  if (cmd === 'sync' || cmd === 'queue') {
    const { cache, scope } = await import('../daemon/cache.js')
    const { queueStatus, sync } = await import('../../packages/sync/index.js')
    const stream = scope(v.project)
    if (v.local && cmd === 'sync') throw new RangeError('Local Only does not sync')
    const db = cache(home, v.local)
    try {
      if (cmd === 'queue') return queueStatus(db, stream)
      return await sync(db, stream, await (await import('../daemon/device.js')).device(home))
    } finally {
      db.close()
    }
  }
  if (['search', 'context', 'memory', 'handoff'].includes(cmd!)) {
    const { invoke } = await import('../daemon/ipc.js')
    if (cmd === 'search') return invoke(home, root, 'search_chats', { query: args.join(' ') })
    if (cmd === 'context') return invoke(home, root, 'context_get', { task_id: action })
    if (cmd === 'memory' && action === 'list') return invoke(home, root, 'memory_search', { query: id })
    if (cmd === 'handoff' && action === 'get') return invoke(home, root, 'handoff_get', { task_id: id })
    if (cmd === 'memory' && action === 'forget') return invoke(home, root, 'memory_forget_preview', { id })
    if (cmd === 'memory' && (action === 'add' || action === 'edit'))
      return invoke(
        home,
        root,
        action === 'add' ? 'memory_remember' : 'memory_update',
        JSON.parse(readFileSync(0, 'utf8')),
      )
    if (cmd === 'handoff' && action === 'save')
      return invoke(home, root, 'handoff_save', JSON.parse(readFileSync(0, 'utf8')))
  }
  const url = v.url ?? 'http://127.0.0.1:3917'
  const password = () => hidden(ru ? 'Пароль владельца (от 12 символов)' : 'Owner password (12+ characters)')
  if (cmd === 'status' || cmd === 'doctor') {
    const client = existsSync(join(home, 'device.json'))
      ? (await import('../daemon/device.js')).deviceConfig(home)
      : null
    return { ...status(home), device: client?.id ?? null, autostart: false, node: process.version }
  }
  if (
    v.local &&
    (cmd === 'setup' ||
      cmd === 'devices' ||
      cmd === 'projects' ||
      cmd === 'admin' ||
      (cmd === 'server' && action === 'pair'))
  )
    throw new RangeError('Local Only does not contact a server')
  if (cmd === 'migrate') {
    const release = (await import('../../packages/backup/lock.js')).acquireWriter(home)
    try {
      migrate(home, args)
      return status(home)
    } finally {
      release()
    }
  }
  if (cmd === 'server' && action === 'setup') {
    if (!!v.key !== !!v.cert) throw new RangeError('Provide both --cert and --key')
    if (v.key && v.cert) {
      const { createSecureContext } = await import('node:tls')
      createSecureContext({ key: readFileSync(v.key), cert: readFileSync(v.cert) })
    }
    const checks = await (
      await import('../server/preflight.js')
    ).preflight(home, v.host ?? '127.0.0.1', Number(v.port ?? 3917), !!v.cert)
    const account = await (await import('../server/auth.js')).setup(home, await password())
    return { ...account, checks, next: 'server start --web', login_link: 'admin login-link' }
  }
  if (cmd === 'telegram') {
    const path = v['telegram-file']
    const bridge = v['telegram-bridge']
    if (
      v.local ||
      (!path && !(action === 'check' && bridge)) ||
      args.length !== 1 ||
      !['check', 'run'].includes(action) ||
      v['telegram-owner'] ||
      v['telegram-notifications']
    )
      throw new RangeError('Use telegram check|run --telegram-file FILE outside Local Only mode')
    const { readRelayFile, runRelay } = await import('../server/telegram-relay.js')
    const config = path ? readRelayFile(path) : undefined
    if (action === 'check') {
      if (bridge) {
        const { bridgeRequest } = await import('../server/telegram-bridge.js')
        if ((await bridgeRequest(bridge, '/status')) !== 'Memrova online') throw Error()
      }
      return {
        configured: config ? true : undefined,
        notifications: config?.notifications,
        bridge: bridge ? 'ready' : undefined,
      }
    }
    if (!config || !bridge) throw new RangeError('Provide --telegram-bridge DIR and --telegram-file FILE')
    const relay = await runRelay(config, bridge)
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => relay.stop())
    return { telegram: 'polling', notifications: config.notifications }
  }
  if (cmd === 'server' && action === 'start') {
    const telegramBridge = v['telegram-bridge'] ?? process.env.MEMROVA_TELEGRAM_BRIDGE
    if (
      v['telegram-file'] !== undefined ||
      (telegramBridge !== undefined && (!telegramBridge || v.local || v['telegram-owner'] !== undefined))
    )
      throw new RangeError('Use a separate Telegram relay outside Local Only mode')
    const consolidation =
      v['consolidate-project'] === undefined ? undefined : { project: v['consolidate-project'] }
    if (!!v.key !== !!v.cert) throw new RangeError('Provide both --cert and --key')
    const tls = v.key && v.cert ? { key: v.key, cert: v.cert } : undefined
    if (!!v.journal !== !!v['key-file']) throw new RangeError('Provide both --journal and --key-file')
    let journal
    if (v.journal && v['key-file']) {
      const { separate } = await import('../../packages/backup/files.js')
      separate(home, v['key-file'])
      journal = { path: resolve(v.journal), key: recoveryKey(v['key-file']) }
    }
    const backupDirectory = v['backup-dir'] && resolve(v['backup-dir'])
    if (v['backup-dir'] !== undefined) {
      if (!backupDirectory || !journal || !v['key-file'])
        throw new RangeError('Provide --backup-dir, --journal and --key-file')
      const { separate } = await import('../../packages/backup/files.js')
      separate(backupDirectory, v['key-file'])
    }
    let telegram
    if (v['telegram-notifications'] && !v['telegram-owner'])
      throw new RangeError('--telegram-notifications requires --telegram-owner')
    if (v['telegram-owner']) {
      const owner = Number(v['telegram-owner'])
      if (
        !tls ||
        v.local ||
        !v.web ||
        !Number.isSafeInteger(owner) ||
        owner < 1 ||
        !url.startsWith('https://')
      )
        throw new RangeError('Telegram requires --web, TLS, HTTPS --url, numeric owner and remote mode')
      const address = (await import('../../packages/core/protocol.js')).endpoint(url)
      const token = await hidden('Telegram bot token')
      if (!/^\d+:[\w-]+$/.test(token)) throw new RangeError('Invalid bot token')
      telegram = { url: address, token, owner, notifications: v['telegram-notifications'] }
    }
    const running = await (
      await import('../server/index.js')
    ).start(
      { home, tls, web: v.web, telegram, telegramBridge, journal, backupDirectory, consolidation },
      v.host,
      Number(v.port ?? 3917),
    )
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void running.app.close())
    return { listening: running.url }
  }
  const { Client } = await import('../../packages/sdk/index.js')
  if (cmd === 'admin' && action === 'backup' && args.length === 2 && (id === 'start' || id === 'status')) {
    const owner = await new Client(url).login(await password())
    return id === 'start' ? owner.startBackup() : owner.getBackupStatus()
  }
  if (cmd === 'admin' && action === 'web' && id === 'mode') {
    const choice = args[2]
    if (!['password', 'link', 'mini'].includes(choice) || args.length !== 3)
      throw new RangeError('Choose password, link or mini')
    if (choice !== 'password')
      console.error(
        ru
          ? 'Восстановление на остановленном сервере: memrova admin web mode password'
          : 'Recovery with the server stopped: memrova admin web mode password',
      )
    return (await import('../server/access.js')).administerWeb(home, await password(), choice)
  }
  if (cmd === 'admin' && action === 'login-link') {
    if (v.offline) {
      const client = new Client(url)
      const result = await (
        await import('../server/access.js')
      ).administerWeb(home, await password(), 'login-link')
      return { url: client.url + '/#login=' + result.ticket, expires_seconds: 60 }
    }
    const client = new Client(url)
    const value = await password()
    const owner = await client.login(value)
    const { ticket } = await owner.createLoginLink(value)
    return { url: client.url + '/#login=' + ticket, expires_seconds: 60 }
  }
  if (cmd === 'setup') {
    const release = (await import('../../packages/backup/lock.js')).acquireWriter(home)
    try {
      return await (
        await import('../daemon/device.js')
      ).pair(
        home,
        new Client(url),
        v.name ?? hostname(),
        () => hidden(ru ? 'Одноразовый код' : 'One-time code'),
        undefined,
        v['replace-revoked'],
      )
    } finally {
      release()
    }
  }
  if (cmd === 'devices' || cmd === 'projects' || (cmd === 'server' && action === 'pair')) {
    const owner = await new Client(url).login(await password())
    if (cmd === 'server') return owner.issuePairing()
    if (cmd === 'devices' && id && args.length === 2) {
      if (action === 'sync') return owner.requestSync(id)
      if (action === 'sync-status') return { request: await owner.getSyncRequest(id) }
    }
    if (cmd === 'devices' && action === 'revoke' && id) return owner.revokeDevice(id)
    if (cmd === 'projects' && action === 'add' && id) return owner.createProject(id)
    if (!action) return cmd === 'devices' ? owner.listDevices() : owner.listProjects()
  }
  throw new RangeError(
    'Usage: memrova status | migrate [IDs] | server setup|start|pair | setup | devices [sync|sync-status|revoke ID] | projects [add ID]',
  )
}
try {
  const result = await main()
  if (result !== undefined) console.log(JSON.stringify(result, null, process.argv.includes('--json') ? 0 : 2))
} catch (e) {
  const { SyncError } = await import('../../packages/sync/protocol.js')
  const status = e instanceof SyncError ? e.statusCode : 0
  const params =
    e instanceof RangeError || String((e as NodeJS.ErrnoException).code).startsWith('ERR_PARSE_ARGS')
  const staleConsolidation = e instanceof SyncError && e.code === 'consolidation_preview_changed'
  console.error(
    e instanceof RangeError
      ? e.message
      : staleConsolidation
        ? 'Consolidation preview changed. Run preview again.'
        : status
          ? 'Server returned HTTP ' + status
          : 'Operation failed. Check settings, OS keychain and service availability.',
  )
  process.exitCode = params
    ? 2
    : [401, 403].includes(status)
      ? 3
      : status === 409
        ? 5
        : status >= 500 || e instanceof TypeError
          ? 4
          : 1
}
