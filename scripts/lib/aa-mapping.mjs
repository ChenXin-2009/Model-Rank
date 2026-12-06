// Artificial Analysis 数据 -> 本站快照结构的纯函数映射
// 同时处理官方 Data API v2 与每日镜像（两者字段名略有差异）

export function slugify(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "unknown"
}

function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function text(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null
}

/** 本站评测列 -> 上游字段名（按顺序取第一个有数值的） */
export const EVAL_ALIASES = {
  artificial_analysis_intelligence_index: ["artificial_analysis_intelligence_index"],
  artificial_analysis_agentic_index: ["artificial_analysis_agentic_index"],
  gpqa: ["gpqa"],
  hle: ["hle"],
  scicode: ["scicode", "sci_code"],
  ifbench: ["ifbench"],
  lcr: ["lcr", "aa_lcr"],
  terminalbench_hard: ["terminalbench_hard", "terminal_bench_hard"],
  tau2: ["tau2", "tau2_bench"],
  aa_omniscience: ["aa_omniscience"],
  critpt: ["critpt"],
  mmmu_pro: ["mmmu_pro"],
  gdpval_aa_normalized: ["gdpval_aa_normalized"],
  apex_agents: ["apex_agents"],
}

export function mapEvaluations(raw) {
  const out = {}
  for (const [key, aliases] of Object.entries(EVAL_ALIASES)) {
    for (const alias of aliases) {
      const value = num(raw?.[alias])
      if (value !== null) {
        out[key] = value
        break
      }
    }
  }
  return out
}

export function mapCreator(raw, fallbackName = "Unknown") {
  const name = text(raw?.name) || fallbackName
  return {
    id: text(raw?.id) || slugify(name),
    name,
    slug: text(raw?.slug) || slugify(name),
    logo: text(raw?.logo) ?? null,
  }
}

/** 文本模型：兼容 API 的 model_creator/performance 与镜像的 creator/speed */
export function mapTextModel(raw) {
  const name = text(raw?.name)
  if (!name) return null

  const pricing = raw?.pricing ?? {}
  const speed = raw?.performance ?? raw?.speed ?? {}
  const input = num(pricing.price_1m_input_tokens)
  const output = num(pricing.price_1m_output_tokens)
  // 表格快照没有 blended 字段；按 AA 的 3:1 口径（输入 75% + 输出 25%）现算，
  // 否则最新模型会因缺少综合价格而被散点图过滤掉
  const blended = num(pricing.price_1m_blended_3_to_1) ?? (
    input !== null && output !== null ? Math.round((input * 0.75 + output * 0.25) * 100) / 100 : null
  )

  return {
    id: text(raw?.id) || slugify(name),
    name,
    slug: text(raw?.slug) || slugify(name),
    release_date: text(raw?.release_date) ?? "",
    model_creator: mapCreator(raw?.model_creator ?? raw?.creator, name),
    evaluations: mapEvaluations(raw?.evaluations),
    pricing: {
      price_1m_blended_3_to_1: blended,
      price_1m_input_tokens: input,
      price_1m_output_tokens: output,
    },
    median_output_tokens_per_second: num(
      speed.median_output_tokens_per_second ?? speed.output_tokens_per_second,
    ),
    median_time_to_first_token_seconds: num(
      speed.median_time_to_first_token_seconds ?? speed.time_to_first_token_seconds,
    ),
    median_time_to_first_answer_token: num(
      speed.median_time_to_first_answer_token_seconds ?? speed.time_to_first_answer_token_seconds,
    ),
  }
}

/** 竞技场模型：官方免费接口只给 elo / ci_95，名次按 Elo 现算 */
export function mapArenaModel(raw, fallbackRank = null) {
  const name = text(raw?.name)
  const elo = num(raw?.elo)
  if (!name || elo === null) return null

  let ci95 = text(raw?.ci95)
  if (!ci95) {
    const delta = num(raw?.ci_95)
    if (delta !== null) ci95 = `-${Math.round(delta)}/+${Math.round(delta)}`
  }

  return {
    id: text(raw?.id) || slugify(name),
    name,
    slug: text(raw?.slug) || slugify(name),
    model_creator: mapCreator(raw?.model_creator ?? raw?.creator, name),
    elo: Math.round(elo * 10) / 10,
    rank: num(raw?.rank) ?? fallbackRank,
    ci95,
    appearances: num(raw?.appearances),
    release_date: text(raw?.release_date) ?? null,
  }
}

/** 从官方 Data API 生成的公开 Markdown 表格解析完整模型列表（无 key 时的最新模型来源） */
export function parseModelsTable(markdown) {
  const lines = String(markdown ?? "").split(/\r?\n/)
  const cells = (line) => line.split("|").slice(1, -1).map((c) => c.trim())
  const headerIdx = lines.findIndex(
    (line) => /^\|/.test(line) && line.includes("| slug |") && line.includes("release_date"),
  )
  if (headerIdx < 0) return []

  const header = cells(lines[headerIdx])
  const idx = Object.fromEntries(header.map((name, i) => [name, i]))
  const pick = (row, key) => row[idx[key]] ?? ""
  const num = (value) => {
    if (value === "" || value == null) return null
    const n = Number(value)
    return Number.isFinite(n) ? n : null
  }

  const rows = []
  for (const line of lines.slice(headerIdx + 1)) {
    if (!/^\|/.test(line)) continue
    const row = cells(line)
    if (row.length !== header.length || row.every((c) => /^-+$/.test(c) || c === "")) continue
    const name = pick(row, "name")
    const slug = pick(row, "slug")
    if (!name || !slug) continue
    const date = pick(row, "release_date")
    rows.push({
      id: pick(row, "id") || slug,
      name,
      slug,
      release_date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "",
      model_creator: {
        id: pick(row, "creator.id") || null,
        name: pick(row, "creator.name") || "Unknown",
      },
      evaluations: {
        artificial_analysis_intelligence_index: num(pick(row, "evaluations.artificial_analysis_intelligence_index")),
        artificial_analysis_agentic_index: num(pick(row, "evaluations.artificial_analysis_agentic_index")),
      },
      pricing: {
        price_1m_input_tokens: num(pick(row, "pricing.price_1m_input_tokens")),
        price_1m_output_tokens: num(pick(row, "pricing.price_1m_output_tokens")),
        price_1m_cache_hit_tokens: num(pick(row, "pricing.price_1m_cache_hit_tokens")),
      },
      performance: {
        median_output_tokens_per_second: num(pick(row, "performance.median_output_tokens_per_second")),
        median_time_to_first_token_seconds: num(pick(row, "performance.median_time_to_first_token_seconds")),
        median_time_to_first_answer_token_seconds: num(pick(row, "performance.median_time_to_first_answer_token_seconds")),
      },
    })
  }
  return rows
}

/** 从 aa-leaderboards 的公开 Markdown 表格解析 slug -> 上线日期 */
export function parseReleaseDates(markdown) {
  const lines = String(markdown ?? "").split(/\r?\n/)
  const cells = (line) => line.split("|").slice(1, -1).map((c) => c.trim())
  const headerIdx = lines.findIndex((line) => /^\|/.test(line) && line.includes("slug") && line.includes("release_date"))
  if (headerIdx < 0) return new Map()

  const header = cells(lines[headerIdx])
  const slugIdx = header.indexOf("slug")
  const dateIdx = header.indexOf("release_date")
  if (slugIdx < 0 || dateIdx < 0) return new Map()

  const dates = new Map()
  for (const line of lines.slice(headerIdx + 1)) {
    if (!/^\|/.test(line)) continue
    const row = cells(line)
    const slug = row[slugIdx]
    const date = row[dateIdx]
    if (slug && /^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) dates.set(slug, date)
  }
  return dates
}

/** 把解析到的日期填入缺失的模型，返回补全条数 */
export function applyReleaseDates(models, dates) {
  if (!(dates instanceof Map) || !dates.size) return 0
  let filled = 0
  for (const model of models ?? []) {
    if (!model.release_date && dates.has(model.slug)) {
      model.release_date = dates.get(model.slug)
      filled++
    }
  }
  return filled
}

/** 用镜像补全官方免费接口缺失的评测列；官方已有数值优先 */
export function enrichTextModels(primary, extra) {
  const bySlug = new Map((extra ?? []).filter(Boolean).map((m) => [m.slug, m]))
  return (primary ?? []).filter(Boolean).map((m) => {
    const e = bySlug.get(m.slug)
    if (!e) return m
    const p = m.pricing ?? {}
    const ep = e.pricing ?? {}
    return {
      ...m,
      release_date: m.release_date || e.release_date,
      model_creator: e.model_creator?.logo && !m.model_creator?.logo
        ? { ...m.model_creator, logo: e.model_creator.logo }
        : m.model_creator,
      evaluations: { ...(e.evaluations ?? {}), ...(m.evaluations ?? {}) },
      pricing: {
        price_1m_blended_3_to_1: p.price_1m_blended_3_to_1 ?? ep.price_1m_blended_3_to_1 ?? null,
        price_1m_input_tokens: p.price_1m_input_tokens ?? ep.price_1m_input_tokens ?? null,
        price_1m_output_tokens: p.price_1m_output_tokens ?? ep.price_1m_output_tokens ?? null,
      },
      median_output_tokens_per_second:
        m.median_output_tokens_per_second ?? e.median_output_tokens_per_second ?? null,
      median_time_to_first_token_seconds:
        m.median_time_to_first_token_seconds ?? e.median_time_to_first_token_seconds ?? null,
      median_time_to_first_answer_token:
        m.median_time_to_first_answer_token ?? e.median_time_to_first_answer_token ?? null,
    }
  })
}
