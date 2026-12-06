import assert from "node:assert/strict"
import test from "node:test"
import {
  applyReleaseDates,
  enrichTextModels,
  mapArenaModel,
  mapEvaluations,
  mapTextModel,
  parseModelsTable,
  parseReleaseDates,
  slugify,
} from "./aa-mapping.mjs"

test("slugify 生成稳定 slug", () => {
  assert.equal(slugify(" Gemini 4 Neon "), "gemini-4-neon")
  assert.equal(slugify("---"), "unknown")
})

test("评测字段别名映射（镜像字段名 -> 本站列名）", () => {
  const mapped = mapEvaluations({
    artificial_analysis_intelligence_index: 60,
    aa_lcr: 0.8,
    terminal_bench_hard: 0.4,
    tau2_bench: 0.9,
    mmlu_pro: 0.5,
    aime: 0.4,
    artificial_analysis_coding_index: null,
  })
  assert.equal(mapped.artificial_analysis_intelligence_index, 60)
  assert.equal(mapped.lcr, 0.8)
  assert.equal(mapped.terminalbench_hard, 0.4)
  assert.equal(mapped.tau2, 0.9)
  // 已停发的旧口径不再进入统一后的评测列
  assert.equal("artificial_analysis_coding_index" in mapped, false)
  assert.equal("mmlu_pro" in mapped, false)
  assert.equal("aime" in mapped, false)
})

test("官方 API 字段 -> TextModel", () => {
  const model = mapTextModel({
    id: "abc",
    name: "Claude Example (High)",
    slug: "claude-example",
    release_date: "2026-11-09",
    model_creator: { id: "anthropic", name: "Anthropic" },
    evaluations: { artificial_analysis_intelligence_index: 71 },
    pricing: { price_1m_input_tokens: 4, price_1m_output_tokens: 20 },
    performance: {
      median_output_tokens_per_second: 120,
      median_time_to_first_token_seconds: 1.2,
      median_time_to_first_answer_token_seconds: 2.3,
    },
  })
  assert.equal(model.name, "Claude Example (High)")
  assert.equal(model.model_creator.slug, "anthropic")
  assert.equal(model.evaluations.artificial_analysis_intelligence_index, 71)
  assert.equal(model.pricing.price_1m_output_tokens, 20)
  assert.equal(model.median_time_to_first_answer_token, 2.3)
})

test("镜像字段 -> TextModel（creator/speed、混合价、别名评测）", () => {
  const model = mapTextModel({
    id: "xyz",
    name: "Gemini Example",
    slug: "gemini-example",
    creator: { name: "Google" },
    evaluations: { aa_lcr: 0.75, hle: 0.42 },
    pricing: {
      price_1m_blended_3_to_1: 3.2,
      price_1m_input_tokens: 1.5,
      price_1m_output_tokens: 9,
    },
    speed: { output_tokens_per_second: 175, time_to_first_token_seconds: 1.1 },
  })
  assert.equal(model.model_creator.slug, "google")
  assert.equal(model.evaluations.lcr, 0.75)
  assert.equal(model.evaluations.mmlu_pro, undefined)
  assert.equal(model.pricing.price_1m_blended_3_to_1, 3.2)
  assert.equal(model.median_output_tokens_per_second, 175)
  assert.equal(model.median_time_to_first_answer_token, null)
})

test("镜像补全官方接口缺失列，官方数值优先", () => {
  const api = [
    mapTextModel({
      name: "Model A",
      slug: "model-a",
      release_date: "2026-11-09",
      model_creator: { name: "Vendor" },
      evaluations: { artificial_analysis_intelligence_index: 70 },
      pricing: { price_1m_input_tokens: 4, price_1m_output_tokens: 20 },
      performance: { median_output_tokens_per_second: 100 },
    }),
  ]
  const mirror = [
    mapTextModel({
      name: "Model A",
      slug: "model-a",
      creator: { name: "Vendor" },
      evaluations: { artificial_analysis_intelligence_index: 55, hle: 0.3, aa_lcr: 0.6 },
      pricing: { price_1m_blended_3_to_1: 3.5 },
    }),
    mapTextModel({ name: "Only in mirror", slug: "only-mirror" }),
  ]
  const merged = enrichTextModels(api, mirror)
  assert.equal(merged.length, 1)
  assert.equal(merged[0].evaluations.artificial_analysis_intelligence_index, 70)
  assert.equal(merged[0].evaluations.hle, 0.3)
  assert.equal(merged[0].evaluations.lcr, 0.6)
  // 主源已按 3:1 现算出 8（4*0.75 + 20*0.25），优先于镜像的 3.5
  assert.equal(merged[0].pricing.price_1m_blended_3_to_1, 8)
  assert.equal(merged[0].release_date, "2026-11-09")
})

test("官方 API 表格解析出完整模型（含最新模型与价格）", () => {
  const md = [
    "| id | name | slug | release_date | creator.id | creator.name | evaluations.artificial_analysis_intelligence_index | pricing.price_1m_input_tokens | pricing.price_1m_output_tokens | performance.median_output_tokens_per_second |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    "| a1 | MiniMax-M4 | minimax-m4 | 2026-12-03 | c1 | MiniMax | 47 | 0.8 | 3.1 | 145 |",
    "| a2 | Old Model | old-model |  | c2 | Vendor |  |  |  |  |",
  ].join("\n")
  const rows = parseModelsTable(md).map(mapTextModel).filter(Boolean)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].slug, "minimax-m4")
  assert.equal(rows[0].release_date, "2026-12-03")
  assert.equal(rows[0].evaluations.artificial_analysis_intelligence_index, 47)
  assert.equal(rows[0].pricing.price_1m_output_tokens, 3.1)
  // 0.8 * 0.75 + 3.1 * 0.25 = 1.375 -> 1.38
  assert.equal(rows[0].pricing.price_1m_blended_3_to_1, 1.38)
  assert.equal(rows[0].median_output_tokens_per_second, 145)
  assert.equal(rows[1].release_date, "")
})

test("Markdown 表格解析上线日期并回填", () => {
  const md = [
    "| id | name | slug | release_date |",
    "| --- | --- | --- | --- |",
    "| a | Model A | model-a | 2026-11-09 |",
    "| b | Model B | model-b |  |",
  ].join("\n")
  const dates = parseReleaseDates(md)
  assert.equal(dates.get("model-a"), "2026-11-09")
  assert.equal(dates.has("model-b"), false)
  const models = [{ slug: "model-a", release_date: "" }, { slug: "model-b", release_date: "" }]
  assert.equal(applyReleaseDates(models, dates), 1)
  assert.equal(models[0].release_date, "2026-11-09")
  assert.equal(models[1].release_date, "")
})

test("厂商 logo 文件名从上游保留，供图标映射使用", () => {
  const model = mapTextModel({
    name: "Model X",
    slug: "model-x",
    creator: { name: "Z AI", logo: "zai.svg" },
  })
  assert.equal(model.model_creator.logo, "zai.svg")
})

test("竞技场模型：ci_95 转换与名次回退", () => {
  const byId = mapArenaModel({
    id: "a1",
    name: "TTS One",
    slug: "tts-one",
    model_creator: { name: "Vendor" },
    elo: 1334.45,
    ci_95: 15,
  }, 1)
  assert.deepEqual(byId, {
    id: "a1",
    name: "TTS One",
    slug: "tts-one",
    model_creator: { id: "vendor", name: "Vendor", slug: "vendor", logo: null },
    elo: 1334.5,
    rank: 1,
    ci95: "-15/+15",
    appearances: null,
    release_date: null,
  })

  const fromMirror = mapArenaModel({
    name: "TTS Two",
    slug: "tts-two",
    creator: { name: "Other" },
    elo: 1200,
    rank: 7,
    ci95: "-12/+12",
    appearances: 500,
  })
  assert.equal(fromMirror.rank, 7)
  assert.equal(fromMirror.appearances, 500)
  assert.equal(mapArenaModel({ name: "No elo" }), null)
})
