// No model calls, network or graphics dependencies. Run with --write to regenerate.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { cases, fields, order } from './cases.mjs'
import measurements from './measurements.json' with { type: 'json' }
import { checkout, search, crossLanguage, scopeAndVersion, discrepancies } from './workflow.mjs'

const { trials } = measurements
assert.deepEqual(
  trials.map((t) => [t.task, t.method]),
  cases.flatMap((t, i) => order[i].map((m) => [t.id, m])),
)
for (const t of trials) {
  for (const key of ['record', 'input', 'output', 'ms']) assert(Number.isSafeInteger(t[key]) && t[key] > 0)
  assert(Number.isSafeInteger(t.cached) && t.cached >= 0 && t.cached <= t.input)
  assert.equal(t.matches, fields.length, 'Reassess the README if answer quality changes')
}
const methods = ['memrova', 'docs', 'handoff', 'chat']
const stats = methods.map((method) => {
  const rows = trials.filter((t) => t.method === method)
  assert.equal(rows.length, 3)
  const [min, median, max] = rows.map((t) => t.ms).sort((a, b) => a - b)
  const tokens = rows.reduce((sum, t) => sum + t.record, 0)
  const input = rows.reduce((sum, t) => sum + t.input, 0)
  return { tokens, input, min, median, max }
})

// Match the application palette in apps/web/src/style.css, including the default violet accent.
const bg = '#111319',
  surface = '#181b23',
  raised = '#232735',
  line = '#2e3342'
const ink = '#eef0f7',
  muted = '#a3abbe',
  accent = '#a9a2ff',
  mint = '#80d2ac'
const colors = [accent, mint, mint, mint]
const logo = readFileSync(new URL('../../site/memrova.svg', import.meta.url), 'utf8').match(
  /<rect .*<path [^>]+\/>/,
)[0]

function draw(ru, metric, mobile) {
  const time = metric === 'time'
  const retrieval = metric === 'search'
  const files = metric === 'checkout'
  const local = (en, translation) => (ru ? translation : en)
  const number = (n) => String(n).replace(/(\d)(?=(\d{3})+$)/g, ru ? '$1 ' : '$1,')
  const decimal = (n) => String(n).replace('.', ru ? ',' : '.')
  const seconds = (ms) => decimal((ms / 1000).toFixed(3)) + local(' s', ' с')
  const labels = [
    'Memrova',
    local('ADR + glossary', 'ADR + словарь'),
    local('Short note', 'Заметка'),
    local('Full chat', 'Весь чат'),
  ]
  const notes = [
    local('Checkpoint', 'Контрольная точка'),
    local('grill-with-docs style', 'в стиле grill-with-docs'),
    local('handoff style', 'в стиле handoff'),
    local('10 messages each', 'По 10 сообщений'),
  ]
  const prompts = local('GPT-6.2 Sol  /  3 tasks  /  12 sessions', 'GPT-6.2 Sol  /  3 задачи  /  12 сессий')
  const corpus = local(
    `${search.notes} notes  /  ${search.answerable + search.noAnswer} queries`,
    `${search.notes} заметок  /  ${search.answerable + search.noAnswer} запрос`,
  )
  const { tag, title, subtitle, compact, height } = {
    search: {
      tag: local('SEARCH QUALITY', 'КАЧЕСТВО ПОИСКА'),
      title: local('Finding decisions in two languages', 'Поиск решений на двух языках'),
      subtitle:
        corpus +
        local('  /  Russian and English  /  Local search', '  /  Русский и английский  /  Локальный поиск'),
      compact: corpus + '  /  RU + EN',
      height: mobile ? 1136 : 756,
    },
    checkout: {
      tag: local('TASK HANDOFF', 'ПЕРЕДАЧА ЗАДАЧИ'),
      title: local('Did all the edits make it across?', 'Какие правки не дошли до агента?'),
      subtitle: local(
        `${checkout.checks} partial transfers  /  ${checkout.paths} files each  /  Same branch and commit`,
        `${checkout.checks} неполных переносов  /  По ${checkout.paths} файлов  /  Одна ветка и один коммит`,
      ),
      compact: local(
        `${checkout.checks} transfers  /  ${checkout.paths} files per transfer`,
        `${checkout.checks} переносов  /  По ${checkout.paths} файлов`,
      ),
      height: mobile ? 804 : 478,
    },
    time: {
      tag: local('RESPONSE TIME', 'ВРЕМЯ ОТВЕТА'),
      title: local('How long did Codex take?', 'Время до ответа Codex'),
      subtitle: local(
        'From CLI launch to exit  /  3 runs per format  /  Same scale in both panels',
        'От запуска до завершения CLI  /  3 замера на формат  /  Общая шкала',
      ),
      compact: prompts,
      height: mobile ? 926 : 560,
    },
    tokens: {
      tag: local('INPUT TOKENS', 'ВХОДНЫЕ ТОКЕНЫ'),
      title: local('How much input did Codex read?', 'Сколько токенов получил Codex?'),
      subtitle: local(
        'GPT-6.2 Sol  /  Medium effort  /  3 tasks  /  12 fresh sessions',
        'GPT-6.2 Sol  /  Средний уровень рассуждений  /  3 задачи  /  12 сессий',
      ),
      compact: prompts,
      height: mobile ? 1014 : 696,
    },
  }[metric]
  const width = mobile ? 600 : 1280
  const pad = mobile ? 28 : 42
  const right = width - pad
  const parts = []
  function rect(x, y, w, h, r, fill, stroke = 'none') {
    parts.push(
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}"/>`,
    )
  }
  function text(x, y, value, size = 20, color = ink, weight = 400, anchor = 'start', spacing = 0) {
    parts.push(
      `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" letter-spacing="${spacing}" fill="${color}" text-anchor="${anchor}">${value}</text>`,
    )
  }
  function rule(x, y, end, bottom = y) {
    parts.push(`<path d="M${x} ${y}L${end} ${bottom}" stroke="${line}" stroke-width="1.5"/>`)
  }
  function banner() {
    rect(0.75, 0.75, width - 1.5, height - 1.5, 22, bg, line)
    rect(1, 1, width - 2, height - 2, 22, 'url(#glow)')
    parts.push(`<g transform="translate(${pad} 24) scale(.1666667)">${logo}</g>`)
    text(pad + 46, 47, 'MEMROVA  /  ' + tag, mobile ? 18 : 17, accent, 700, 'start', 1.25)
    text(pad, mobile ? 98 : 103, title, mobile ? (files ? 29 : 31) : 40, ink, 700, 'start', -0.9)
    text(pad, 140, mobile ? compact : subtitle, mobile ? 21 : 20, muted)
    if (retrieval || files) {
      if (!mobile || retrieval) {
        const x = mobile ? pad : right - local(365, 384)
        const y = mobile ? 187 : 96
        rect(x, y - 14, 21, 13, 3, mint)
        text(
          x + 33,
          y,
          retrieval ? local('Keyword search', 'По словам') : local('Path check', 'Список путей'),
          20,
          ink,
          600,
        )
        const second = x + (mobile ? 246 : local(221, files ? 216 : 169))
        rect(second, y - 14, 21, 13, 3, accent)
        text(second + 33, y, retrieval ? local('Hybrid', 'Гибридный поиск') : 'Memrova', 20, ink, 600)
      }
    } else if (!mobile) {
      const x = right - local(346, 373)
      rect(x, 82, 21, 13, 3, accent)
      text(x + 33, 96, 'Memrova', 20, ink, 600)
      rect(x + 155, 82, 21, 13, 3, mint)
      text(x + 188, 96, local('Other formats', 'Другие форматы'), 20, ink, 600)
    }
    rule(pad, mobile && retrieval ? 212 : 168, right)
  }
  function quality() {
    const end = mobile ? right : 787
    const left = mobile ? 236 : 270
    const scale = end - left - 83
    const top = mobile ? 302 : 258
    const step = 92
    text(
      pad,
      top - 44,
      local('Source in the top five', 'Нужная запись в первой пятёрке'),
      mobile ? 25 : 24,
      ink,
      700,
      'start',
      -0.4,
    )
    if (!mobile) text(end, top - 44, local('Share of queries', 'Доля запросов'), 18, muted, 500, 'end')
    for (const n of [0, 25, 50, 75, 100]) {
      const x = left + (scale * n) / 100
      rule(x, top, x, top + 4 * step)
      text(x, top - 11, n + '%', mobile ? 17 : 16, muted, 500, 'middle')
    }
    const rows = [
      [local('Cross-language', 'Смена языка'), crossLanguage],
      [local('Paraphrases', 'Перефразировка'), search.groups.paraphrase],
      [local('IDs and paths', 'Коды и пути'), search.groups.exact],
      [local('Scope and version', 'Проекты и версии'), scopeAndVersion],
    ]
    rows.forEach(([label, { count, hits }], i) => {
      const mid = top + (i + 0.5) * step
      if (i) rule(pad, mid - step / 2, end)
      text(pad, mid - 3, label, mobile ? 20 : 21, ink, 650)
      text(pad, mid + 23, count + local(' queries', ' запросов'), 18, muted)
      hits.forEach((v, j) => {
        const bar = (scale * v) / count
        const color = j ? accent : mint
        const y = mid + (j ? 15 : -15)
        if (bar) rect(left, y - 10, bar, 20, 4, color)
        text(left + bar + 12, y + 7, Math.round((100 * v) / count) + '%', 22, color, 700)
      })
    })
    const x = mobile ? pad : 817
    const y = mobile ? 690 : 190
    const a = x + 28
    const b = right - 28
    rect(x, y, right - x, mobile ? 292 : 436, 16, surface, line)
    text(a, y + 40, local('All answerable queries', 'Запросы с ответом'), 25, ink, 700, 'start', -0.4)
    const misses = search.topFive.map((v) => search.answerable - v)
    const totals = [
      [local('Source in the top five', 'В первой пятёрке'), search.topFive],
      [local('Source ranked first', 'На первом месте'), search.first],
      [local('No source in top five', 'Нет в первой пятёрке'), misses],
    ]
    if (mobile) {
      text(b - 110, y + 82, local('Keyword', 'По словам'), 18, mint, 600, 'end')
      text(b, y + 82, local('Hybrid', 'Гибрид'), 18, accent, 600, 'end')
    } else {
      text(
        a,
        y + 71,
        local(
          `${search.answerable} queries with a known source`,
          `Для ${search.answerable} запросов известен источник`,
        ),
        18,
        muted,
      )
    }
    totals.forEach(([label, values], i) => {
      const row = y + (mobile ? 128 + i * 44 : 120 + i * 87)
      text(a, row, label, mobile ? 21 : 19, mobile ? ink : muted, 500)
      for (const j of [0, 1]) {
        const val = values[j] + ' / ' + search.answerable
        text(
          mobile ? b - (j ? 0 : 111) : a + j * 185,
          row + (mobile ? 0 : 35),
          val,
          mobile ? 21 : 26,
          j ? accent : mint,
          700,
          mobile ? 'end' : 'start',
        )
      }
    })
    rule(a, y + (mobile ? 240 : 356), b)
    text(a, y + (mobile ? 274 : 403), local('Change in misses', 'Число промахов'), mobile ? 20 : 21, ink, 600)
    text(
      b,
      y + (mobile ? 274 : 403),
      decimal(((misses[1] / misses[0] - 1) * 100).toFixed(1)).replace('-', '−') + '%',
      mobile ? 24 : 29,
      accent,
      700,
      'end',
    )
    const footer = height - (mobile ? 133 : 104)
    rule(pad, footer, right)
    const [keywords, hybrid] = search.withResults
    const [before, after] = crossLanguage.hits
    const cross = crossLanguage.count
    assert.equal(before, 0, 'Review the cross-language comparison')
    text(
      pad,
      footer + 40,
      mobile
        ? local(
            `Across languages, ${after} hits out of ${cross} vs. ${before}.`,
            `При смене языка — ${after} из ${cross} вместо ${before}.`,
          )
        : local(
            `Across languages, hybrid search found a source for ${after} of ${cross} queries. Keyword search found none.`,
            `При смене языка гибридный поиск нашёл источник в ${after} случаях из ${cross}. Поиск по словам — ни разу.`,
          ),
      23,
      ink,
      700,
      'start',
      -0.4,
    )
    if (mobile) {
      text(
        pad,
        footer + 75,
        local(
          `On ${search.noAnswer} queries with no answer, keyword search`,
          `Из ${search.noAnswer} запросов без ответа поиск по словам`,
        ),
        20,
        muted,
      )
      text(
        pad,
        footer + 104,
        local(
          `returned results for ${keywords}, hybrid for ${hybrid}.`,
          `дал результаты для ${keywords}, гибридный — для ${hybrid}.`,
        ),
        20,
        muted,
      )
    } else
      text(
        pad,
        footer + 78,
        local(
          `On ${search.noAnswer} queries with no answer in the notes, keyword search returned results for ${keywords}, hybrid for ${hybrid}.`,
          `Из ${search.noAnswer} запросов без ответа в заметках поиск по словам дал результаты для ${keywords}, гибридный — для ${hybrid}.`,
        ),
        20,
        muted,
      )
  }
  function transfers() {
    const span = mobile ? right - pad : 561
    if (!mobile) rule(640, 190, 640, 354)
    for (const changed of [false, true]) {
      const x = pad + (!mobile && changed ? 635 : 0)
      const y = mobile && changed ? 450 : 214
      const left = x + 169
      const track = span - 266
      const { count: total, hits: values } = changed ? checkout.different : checkout.missing
      text(
        x,
        y,
        changed
          ? local('Different contents', 'Содержимое отличается')
          : local('Missing file', 'Файл отсутствует'),
        mobile ? 26 : 25,
        ink,
        700,
        'start',
        -0.4,
      )
      text(
        x,
        y + 33,
        changed
          ? local('Same path and file size', 'Путь и размер совпадают')
          : local('The path is missing from the new checkout', 'В новой рабочей копии нет такого пути'),
        mobile ? 20 : 19,
        muted,
      )
      values.forEach((value, i) => {
        const middle = y + 73 + i * 53
        const color = i ? accent : mint
        text(x, middle + 7, i ? 'Memrova' : local('Path check', 'Список путей'), 21, ink, 550)
        rect(left, middle - 10, track, 20, 4, raised)
        if (value) rect(left, middle - 10, (track * value) / total, 20, 4, color)
        text(x + span, middle + 7, value + ' / ' + total, 22, color, 700, 'end')
      })
    }
    if (mobile) rule(pad, 404, right)
    const { unchanged, afterTransfer } = checkout
    const {
      count: total,
      hits: [checklistHits, packetHits],
    } = discrepancies
    const footer = height - (mobile ? 180 : 101)
    rule(pad, footer, right)
    if (mobile) {
      text(
        pad,
        footer + 41,
        local(
          `Memrova flagged ${packetHits} of ${total} discrepancies.`,
          `Memrova нашла ${packetHits} расхождения из ${total}.`,
        ),
        23,
        ink,
        700,
      )
      text(
        pad,
        footer + 74,
        local(
          `The path check caught ${checklistHits} of ${total}.`,
          `Проверка по списку — ${checklistHits} из ${total}.`,
        ),
        23,
        ink,
        700,
      )
      text(
        pad,
        footer + 115,
        local(
          `No false alarms in ${unchanged} matching comparisons.`,
          `При ${unchanged} совпадениях ложных тревог не было.`,
        ),
        20,
        muted,
      )
      text(
        pad,
        footer + 146,
        local(
          `All ${afterTransfer} rechecks passed after restoring the files.`,
          `После переноса оригиналов все ${afterTransfer} проверок прошли.`,
        ),
        20,
        muted,
      )
    } else {
      text(
        pad,
        footer + 40,
        local(
          `Memrova flagged ${packetHits} of ${total} discrepancies. Checking paths alone caught ${checklistHits} of ${total}.`,
          `Memrova нашла ${packetHits} расхождения из ${total}. Проверка наличия файлов — ${checklistHits} из ${total}.`,
        ),
        24,
        ink,
        700,
        'start',
        -0.3,
      )
      text(
        pad,
        footer + 77,
        local(
          `No false alarms in ${unchanged} matching comparisons. All ${afterTransfer} rechecks passed after restoring the original files.`,
          `При ${unchanged} совпадениях ложных тревог не было. После переноса оригиналов все ${afterTransfer} проверок прошли.`,
        ),
        20,
        muted,
      )
    }
  }
  function tokens() {
    const left = mobile ? 250 : 260
    const scale = mobile ? 252 : 464
    const end = mobile ? right : 787
    text(
      pad,
      214,
      local('Record tokens', 'Токены в тексте задачи'),
      mobile ? 25 : 24,
      ink,
      700,
      'start',
      -0.4,
    )
    text(end, 214, local('3 tasks combined', 'За три задачи'), mobile ? 19 : 18, muted, 500, 'end')
    for (const n of [0, 250, 500, 750, 1000]) {
      const x = left + (n / 1000) * scale
      rule(x, 258, x, 578)
      text(x, 247, n, mobile ? 17 : 16, muted, 500, 'middle')
    }
    stats.forEach(({ tokens }, i) => {
      const y = 298 + i * 80
      const w = Math.round(scale * tokens) / 1000
      assert(tokens <= 1000)
      if (i) rule(pad, y - 40, end)
      text(pad, y - 3, labels[i], 22, ink, 650)
      text(pad, y + 23, notes[i], mobile ? 18 : 17, muted)
      rect(left, y - 11, w, 22, 4, colors[i])
      text(left + w + 12, y + 7, number(tokens), 22, colors[i], 700)
    })
    const x = mobile ? pad : 817,
      y = mobile ? 600 : 190
    const a = x + 28,
      b = right - 28
    rect(x, y, right - x, mobile ? 262 : 388, 16, surface, line)
    const total = local('Full Codex input', 'Весь ввод Codex')
    text(a, y + 40, total, 25, ink, 700, 'start', -0.4)
    if (!mobile)
      text(
        a,
        y + 70,
        local('Including prompt and client overhead', 'С вопросом и служебным контекстом'),
        18,
        muted,
      )
    stats.forEach(({ input }, i) => {
      const baseline = y + (mobile ? 80 : 119) + i * (mobile ? 38 : 49)
      text(a, baseline, labels[i], mobile ? 21 : 20, ink, 500)
      text(b, baseline, number(input), mobile ? 23 : 24, colors[i], 700, 'end')
    })
    const overhead = trials[0].input - trials[0].record
    assert(trials.every((t) => t.input - t.record === overhead))
    rule(a, y + (mobile ? 211 : 293), b)
    if (mobile) {
      text(a, y + 243, local('Fixed input per run', 'Общая часть запроса'), 20, muted)
      text(b, y + 243, number(overhead), 22, ink, 650, 'end')
    } else {
      text(a, y + 327, local('Question and overhead per run', 'Общая часть каждого запроса'), 18, muted)
      text(a, y + 363, number(overhead) + local(' tokens', ' токена'), 25, ink, 700)
    }
  }
  function timing() {
    const span = mobile ? right - pad : 561
    const max = 9000
    assert(stats.every((t) => t.max <= max))
    if (!mobile) rule(640, 194, 640, 446)
    for (const slow of [false, true]) {
      const x = pad + (!mobile && slow ? 635 : 0)
      const y = mobile && slow ? 504 : 214
      const left = x + (mobile ? 183 : 178)
      const track = span - (left - x) - 108
      text(
        x,
        y,
        slow ? local('Slowest run', 'Самый долгий запуск') : local('Median time', 'Медиана'),
        mobile ? 26 : 25,
        ink,
        700,
        'start',
        -0.4,
      )
      text(x + span, y, local('0–9 s', '0–9 с'), 18, muted, 500, 'end')
      stats.forEach((s, i) => {
        const value = slow ? s.max : s.median
        const middle = y + 47 + i * (mobile ? 56 : 54)
        text(x, middle + 7, labels[i], mobile ? 22 : 21, ink, 550)
        rect(left, middle - 10, track, 20, 4, raised)
        rect(left, middle - 10, Math.round(((track * value) / max) * 100) / 100, 20, 4, colors[i])
        text(x + span, middle + 7, seconds(value), 22, colors[i], 700, 'end')
      })
    }
    if (mobile) rule(pad, 458, right)
  }
  function takeaway() {
    const [mem, docs, note, chat] = stats
    const pct = (a, b, d) => decimal((((b - a) / b) * 100).toFixed(d)) + '%'
    const record = pct(mem.tokens, chat.tokens, 1)
    const full = pct(mem.input, chat.input, 2)
    const delta = Math.abs(mem.median - chat.median)
    const diff = mem.input - note.input
    assert(mem.tokens < chat.tokens && mem.input < chat.input && mem.input > docs.input && diff > 0)
    const top = height - (mobile ? 129 : 94)
    rule(pad, top, right)
    if (time) {
      text(
        pad,
        top + 40,
        local(
          `Memrova and full chat were ${delta} ms apart at the median.`,
          `Разница медиан Memrova и чата — ${delta} мс.`,
        ),
        mobile ? 22 : 24,
        ink,
        700,
        'start',
        -0.3,
      )
      if (mobile) {
        text(
          pad,
          top + 75,
          local('All 60 fields matched. Three runs per format', 'Все 60 фактов совпали. Трёх замеров мало,'),
          20,
          muted,
        )
        text(
          pad,
          top + 103,
          local('cannot establish a speed advantage.', 'чтобы судить о преимуществе в скорости.'),
          20,
          muted,
        )
      } else
        text(
          pad,
          top + 73,
          local(
            'All 60 fields matched. Three runs per format cannot establish a speed advantage.',
            'Все 60 фактов совпали. Трёх замеров на формат мало, чтобы судить о преимуществе в скорости.',
          ),
          20,
          muted,
        )
    } else if (mobile) {
      text(
        pad,
        top + 40,
        local(`Memrova used ${record} fewer record tokens.`, `Текст Memrova на ${record} короче чата.`),
        23,
        ink,
        700,
      )
      text(
        pad,
        top + 76,
        local(`Full input fell by ${full} versus chat.`, `Весь ввод сократился на ${full}.`),
        20,
        muted,
      )
      text(
        pad,
        top + 104,
        local(
          `The note used ${diff} fewer tokens than Memrova.`,
          `В заметке на ${diff} токен меньше, чем у Memrova.`,
        ),
        20,
        muted,
      )
    } else {
      text(
        pad,
        top + 39,
        local(
          `Compared with chat, Memrova used ${record} fewer record tokens and ${full} less total input.`,
          `По сравнению с чатом Memrova сократила текст на ${record}, а весь ввод на ${full}.`,
        ),
        24,
        ink,
        700,
        'start',
        -0.3,
      )
      text(
        pad,
        top + 73,
        local(
          `The short note used ${diff} fewer tokens than Memrova. The test excluded preparation time.`,
          `В готовой заметке на ${diff} токен меньше, чем у Memrova. Подготовка материалов в замер не входит.`,
        ),
        20,
        muted,
      )
    }
  }
  banner()
  if (retrieval) quality()
  else if (files) transfers()
  else {
    if (time) timing()
    else tokens()
    takeaway()
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title desc">`,
    `<title id="title">${title}</title><desc id="desc">${subtitle}</desc>`,
    `<defs><radialGradient id="glow" cx="0" cy="0" r=".72"><stop stop-color="${accent}" stop-opacity=".075"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient></defs>`,
    '<g font-family="Inter, ui-sans-serif, system-ui, sans-serif" style="font-variant-numeric:tabular-nums">',
    ...parts,
    '</g>',
    '</svg>',
    '',
  ].join('\n')
}

for (const locale of ['en', 'ru']) {
  for (const metric of ['tokens', 'time', 'search', 'checkout']) {
    for (const mobile of [false, true]) {
      const name = `resume-${metric}.${locale}${mobile ? '.mobile' : ''}.svg`
      const path = new URL('../../docs/images/' + name, import.meta.url)
      const body = draw(locale === 'ru', metric, mobile)
      if (process.argv.includes('--write')) writeFileSync(path, body)
      else assert.ok(readFileSync(path, 'utf8').replaceAll('\r\n', '\n') === body, 'Stale chart ' + name)
    }
  }
}
console.log('Verified 12 task resumptions, 60 exact fields and 16 localized charts.')
