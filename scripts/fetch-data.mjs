// 文本榜 / 文生音榜数据抓取
// 主源：Artificial Analysis 官方 Data API v2（Free tier，需要 AA_API_KEY）
// 兜底与补全：Artificial Analysis 每日镜像 Maicarons/artificial-analysis-leaderboards
// 用法: node scripts/fetch-data.mjs [--date 2026-12-05]
//   --date 指定镜像快照日期（手动回补），指定后本次只走镜像，不请求官方 API
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  enrichTextModels,
  mapArenaModel,
  mapTextModel,
  parseModelsTable,
} from "./lib/aa-mapping.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const DATA_DIR = join(ROOT, "data", "snapshot")

const AA_BASE = "https://artificialanalysis.ai/api/v2"
const AA_LANGUAGE_PATH = "/language/models/free"
const AA_TTS_PATH = "/media/text-to-speech/models/free"
const AA_KEY = (process.env.AA_API_KEY ?? "").trim()

const MIRROR_REPO = "Maicarons/artificial-analysis-leaderboards"
const MIRROR_BASE = `https://raw.githubusercontent.com/${MIRROR_REPO}/main/data`
const MIRROR_URL = `https://github.com/${MIRROR_REPO}`
// 由官方 API Free tier 生成的公开表格：包含镜像页面缺失的新模型、指数、价格与上线日期
const MODELS_TABLE_URL = "https://raw.githubusercontent.com/garo-pro/aa-leaderboards/main/tables/llms.md"

const LOOKBACK_DAYS = Math.max(1, Number(process.env.SNAPSHOT_LOOKBACK_DAYS) || 7)
const MAX_API_PAGES = 20

const API_LABEL = "Artificial Analysis（官方 Data API v2）"
const MIRROR_LABEL = "Artificial Analysis（每日镜像）"
const TABLE_LABEL = "Artificial Analysis（官方 API 表格快照）"

function todayStr(offset = 0) {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  const p = (n) => String(n).padStart(2, "0")
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`
}

function ageInDays(date) {
  const t = Date.parse(`${date}T00:00:00Z`)
  return Number.isNaN(t) ? null : Math.max(0, Math.floor((Date.now() - t) / 86400000))
}

function readExistingMeta() {
  const file = join(DATA_DIR, "meta.json")
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, "utf-8"))
  } catch {
    return null
  }
}

async function fetchJson(url, { headers = {}, timeoutMs = 30000 } = {}) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { "user-agent": "modelrank-refresh/2.0", ...headers },
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

async function fetchText(url) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 30000)
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { "user-agent": "modelrank-refresh/2.0" },
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.text()
  } finally {
    clearTimeout(timer)
  }
}

async function headOk(url) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 10000)
  try {
    const res = await fetch(url, {
      method: "HEAD",
      signal: ctrl.signal,
      headers: { "user-agent": "modelrank-refresh/2.0" },
    })
    return res.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** 官方 API：分页拉全部语言模型 */
async function fetchApiLanguage() {
  if (!AA_KEY) return null
  const rows = []
  for (let page = 1; page <= MAX_API_PAGES; page++) {
    const json = await fetchJson(`${AA_BASE}${AA_LANGUAGE_PATH}?page=${page}`, {
      headers: { "x-api-key": AA_KEY, accept: "application/json" },
    })
    const data = json?.data
    if (!Array.isArray(data) || !data.length) break
    rows.push(...data)
    if (!json?.pagination?.has_more) break
  }
  const models = rows.map(mapTextModel).filter(Boolean)
  if (!models.length) throw new Error("official API returned no language models")
  console.log(`[fetch] official API models OK (${models.length})`)
  return models
}

/** 官方 API：语音 Arena；免费接口没有名次，按 Elo 降序现算 */
async function fetchApiTts() {
  if (!AA_KEY) return null
  const json = await fetchJson(`${AA_BASE}${AA_TTS_PATH}`, {
    headers: { "x-api-key": AA_KEY, accept: "application/json" },
  })
  const list = (json?.data ?? [])
    .map(mapArenaModel)
    .filter(Boolean)
    .sort((a, b) => b.elo - a.elo)
    .map((m, i) => ({ ...m, rank: m.rank ?? i + 1 }))
  if (!list.length) throw new Error("official API returned no TTS models")
  console.log(`[fetch] official API text-to-speech OK (${list.length})`)
  return list
}

/** 镜像：优先读 latest.json 指针，失败时向前探测 */
async function findMirrorDate(manualDate) {
  if (manualDate) return { date: manualDate, fromPointer: false }
  try {
    const pointer = await fetchJson(`${MIRROR_BASE}/latest.json`, { timeoutMs: 15000 })
    if (/^\d{4}-\d{2}-\d{2}$/.test(pointer?.date ?? "")) {
      return { date: pointer.date, fromPointer: true }
    }
  } catch (e) {
    console.log(`[fetch] mirror latest.json unavailable: ${e.message}`)
  }
  for (let i = 0; i < LOOKBACK_DAYS; i++) {
    const candidate = todayStr(-i)
    if (await headOk(`${MIRROR_BASE}/${candidate}/llms.json`)) {
      return { date: candidate, fromPointer: false }
    }
  }
  return null
}

/** 镜像：取指定日期的 llms / text-to-speech 快照 */
async function fetchMirror(manualDate) {
  const found = await findMirrorDate(manualDate)
  if (!found) {
    console.error(`[fetch] mirror has no snapshot in the last ${LOOKBACK_DAYS} days`)
    return null
  }
  const { date } = found
  const out = { date, models: [], tts: [], originalDate: date, fromPointer: found.fromPointer }

  const tasks = [
    ["models", "llms", (rows) => rows.map(mapTextModel).filter(Boolean)],
    ["tts", "text-to-speech", (rows) => rows.map(mapArenaModel).filter(Boolean)],
  ]
  await Promise.all(
    tasks.map(async ([key, file, convert]) => {
      try {
        const json = await fetchJson(`${MIRROR_BASE}/${date}/${file}.json`, { timeoutMs: 60000 })
        const rows = Array.isArray(json?.models) ? json.models : []
        const mapped = convert(rows)
        if (!mapped.length) throw new Error("empty rows")
        out[key] = mapped
        if (key === "models" && /^\d{4}-\d{2}-\d{2}$/.test(json?.meta?.original_date ?? "")) {
          out.originalDate = json.meta.original_date
        }
        console.log(`[fetch] mirror ${file}.json OK (${mapped.length}, ${date})`)
      } catch (e) {
        console.log(`[fetch] mirror ${file}.json MISSING: ${e.message}`)
      }
    }),
  )
  return out.models.length || out.tts.length ? out : null
}

/** 官方 API 生成的公开表格：无 key 时作为最新模型列表，有 key 时用于补齐缺失型号 */
async function fetchModelsTable() {
  try {
    const md = await fetchText(MODELS_TABLE_URL)
    const models = parseModelsTable(md).map(mapTextModel).filter(Boolean)
    const match = md.match(/Fetched at:\s*(\d{4}-\d{2}-\d{2})/)
    const date = match?.[1] ?? models.map((m) => m.release_date).filter(Boolean).sort().at(-1) ?? ""
    if (!models.length) throw new Error("empty table")
    console.log(`[fetch] official API table models OK (${models.length}, ${date || "n/a"})`)
    return { models, date }
  } catch (e) {
    console.log(`[fetch] official API table unavailable: ${e.message}`)
    return null
  }
}

// 实时汇率快照：open.er-api.com 为主，exchangerate-api.com 兜底，再失败则保留旧值/默认 7.2
const EXCHANGE_SOURCES = [
  { name: "open.er-api.com", url: "https://open.er-api.com/v6/latest/USD", pick: (j) => ({ rate: j?.rates?.CNY, updated: j?.time_last_update_utc }) },
  { name: "exchangerate-api.com", url: "https://api.exchangerate-api.com/v4/latest/USD", pick: (j) => ({ rate: j?.rates?.CNY, updated: j?.date }) },
]

async function fetchExchangeRate() {
  const old = existsSync(join(DATA_DIR, "exchange.json"))
    ? JSON.parse(readFileSync(join(DATA_DIR, "exchange.json"), "utf-8"))
    : null
  for (const src of EXCHANGE_SOURCES) {
    try {
      const json = await fetchJson(src.url, { timeoutMs: 10000 })
      const { rate, updated } = src.pick(json)
      if (typeof rate === "number" && rate > 0) {
        return { rate: Number(rate.toFixed(4)), updated: updated ?? null, source: src.name }
      }
    } catch (e) {
      console.log(`[fetch] exchange ${src.name} FAILED: ${e.message}`)
    }
  }
  if (old && typeof old.rate === "number") {
    console.log(`[fetch] exchange keep previous rate ${old.rate}`)
    return { ...old, source: `${old.source} (stale)` }
  }
  return { rate: 7.2, updated: null, source: "default" }
}

function writeSnapshot(name, rows, sourceInfo) {
  writeFileSync(
    join(DATA_DIR, `${name}.json`),
    JSON.stringify({
      status: 200,
      source: sourceInfo.source,
      source_url: sourceInfo.url,
      date: sourceInfo.date,
      data: rows,
    }),
  )
}

async function fetchSnapshot() {
  mkdirSync(DATA_DIR, { recursive: true })
  const idx = process.argv.indexOf("--date")
  const manualDate = idx >= 0 ? process.argv[idx + 1] : null
  if (manualDate) console.log(`[fetch] mirror snapshot date (manual): ${manualDate}`)

  const oldMeta = readExistingMeta()
  let apiModels = null
  let apiTts = null
  if (!manualDate && AA_KEY) {
    try {
      apiModels = await fetchApiLanguage()
    } catch (e) {
      console.warn(`[fetch] official API language FAILED, falling back to mirror: ${e.message}`)
    }
    try {
      apiTts = await fetchApiTts()
    } catch (e) {
      console.warn(`[fetch] official API TTS FAILED, falling back to mirror: ${e.message}`)
    }
  } else if (!AA_KEY && !manualDate) {
    console.log("[fetch] AA_API_KEY not set; using official API table + mirror snapshots")
  }

  const mirror = await fetchMirror(manualDate)
  const table = manualDate ? null : await fetchModelsTable()
  const primaryModels = apiModels ?? table?.models ?? null
  const summary = { date: "", files: {}, sources: {} }

  if (primaryModels?.length) {
    const models = mirror?.models?.length ? enrichTextModels(primaryModels, mirror.models) : primaryModels
    const modelSource = apiModels
      ? { source: "artificial-analysis", label: API_LABEL, date: todayStr(), url: `${AA_BASE}${AA_LANGUAGE_PATH}` }
      : { source: "artificial-analysis-table", label: TABLE_LABEL, date: table.date || todayStr(), url: MODELS_TABLE_URL }
    if (mirror?.models?.length) {
      modelSource.enrichedBy = MIRROR_URL
      console.log(`[fetch] enriched ${models.length} models with mirror evaluations (${mirror.originalDate})`)
    }
    writeSnapshot("models", models, modelSource)
    summary.files.models = models.length
    summary.sources.models = modelSource

    if (apiTts) {
      const ttsSource = { source: "artificial-analysis", label: API_LABEL, date: todayStr(), url: `${AA_BASE}${AA_TTS_PATH}` }
      writeSnapshot("text-to-speech", apiTts, ttsSource)
      summary.files["text-to-speech"] = apiTts.length
      summary.sources["text-to-speech"] = ttsSource
    }
  } else if (mirror?.models?.length) {
    const modelSource = {
      source: "artificial-analysis-mirror",
      label: MIRROR_LABEL,
      date: mirror.originalDate,
      url: `${MIRROR_BASE}/${mirror.date}/llms.json`,
    }
    writeSnapshot("models", mirror.models, modelSource)
    summary.files.models = mirror.models.length
    summary.sources.models = modelSource
  }

  if (!summary.sources["text-to-speech"] && mirror?.tts?.length) {
    const ttsSource = {
      source: "artificial-analysis-mirror",
      label: MIRROR_LABEL,
      date: mirror.originalDate,
      url: `${MIRROR_BASE}/${mirror.date}/text-to-speech.json`,
    }
    writeSnapshot("text-to-speech", mirror.tts, ttsSource)
    summary.files["text-to-speech"] = mirror.tts.length
    summary.sources["text-to-speech"] = ttsSource
  }

  // 两个文件都拿不到：保留现有快照，不覆盖 meta
  if (!Object.keys(summary.files).length) {
    console.error("[fetch] no usable data from API or mirror; keeping existing data")
    return 2
  }

  // 保留不由本脚本更新的文件（LMArena 的 Arena 榜）及其来源日期
  for (const [name, rows] of Object.entries(oldMeta?.files ?? {})) {
    if (!(name in summary.files)) summary.files[name] = rows
  }
  for (const [name, src] of Object.entries(oldMeta?.sources ?? {})) {
    if (!(name in summary.sources)) summary.sources[name] = src
  }
  for (const name of Object.keys(summary.files)) {
    if (!summary.sources[name]) {
      summary.sources[name] = {
        source: "artificial-analysis",
        label: API_LABEL,
        date: oldMeta?.date ?? todayStr(),
        url: AA_BASE,
      }
    }
  }
  const sourceDates = Object.values(summary.sources).map((s) => s?.date).filter(Boolean).sort()
  if (sourceDates.length) summary.date = sourceDates[sourceDates.length - 1]

  writeFileSync(join(DATA_DIR, "meta.json"), JSON.stringify(summary, null, 2) + "\n")
  const age = ageInDays(summary.date)
  if (age !== null && age > 1) {
    console.warn(`[fetch] WARNING: latest upstream data is ${age} days old (${summary.date})`)
  }
  console.log(`[fetch] done, meta: ${JSON.stringify(summary)}`)
  return 0
}

async function main() {
  mkdirSync(DATA_DIR, { recursive: true })
  const exchange = await fetchExchangeRate()
  writeFileSync(join(DATA_DIR, "exchange.json"), JSON.stringify(exchange, null, 2))
  console.log(`[fetch] exchange 1 USD = ${exchange.rate} CNY (${exchange.source}, ${exchange.updated ?? "n/a"})`)
  process.exitCode = await fetchSnapshot()
}

main().catch((e) => {
  console.error("[fetch] fatal:", e)
  process.exit(1)
})
