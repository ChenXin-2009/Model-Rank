// 从 Artificial Analysis 官网同步各模型开发商的 logo 到 public/img/logos/
// 并生成 src/lib/logos.ts（前端展示用映射）。
// 匹配口径：厂商名 -> 上游 creator.logo -> slug 猜测；优先复用已有本地文件。
// 用法: node scripts/sync-logos.mjs
//   OFFLINE=1 node scripts/sync-logos.mjs   只查本地文件，不请求 CDN
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const SNAPSHOT_DIR = join(ROOT, "data", "snapshot")
const LOGOS_DIR = join(ROOT, "public", "img", "logos")
const OUT_TYPES = join(ROOT, "src", "lib", "logos.ts")
const BASE = "https://artificialanalysis.ai/img/logos"
const OFFLINE = process.env.OFFLINE === "1" || process.env.NO_CDN === "1"

const LS = { svg: "image/svg+xml", png: "image/png", webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg" }

// 官方 CDN 里与 creator slug 不一致的品牌名（slug -> 实际文件基名）
const ALIASES = {
  "tii-uae": "tii",
  azure: "microsoft",
  inception: "inceptionlabs",
  "reka-ai": "reka",
  "nous-research": "nousresearch",
  "motif-technologies": "motif",
  "china-mobile": "china_mobile",
  ai9star: "ai9stars",
  "ai21-labs": "ai21",
  bytedance_seed: "bytedance",
  "agnes-ai": "sapiens",
  lg: "lg",
  xai: "spacexai",
}

// 厂商名口径（新上游名称 -> 旧映射里的名称）
const NAME_ALIASES = {
  xai: "spacexai",
  "stability ai": "stability-ai",
}

const normName = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "")
const uniq = (list) => [...new Set(list.filter(Boolean))]

// 候选文件基名（先带 _small 后缀，再不带）
function candidates(slug) {
  const names = [slug, slug.replace(/-/g, "_"), ALIASES[slug]].filter(Boolean)
  const out = []
  for (const n of names) {
    out.push(`${n}_small`, n)
  }
  return uniq(out)
}

/** 上游给了精确 logo 文件名时，直接按文件名找（含 _small 变体） */
function hintCandidates(hint) {
  if (!hint) return []
  const match = String(hint).match(/^(.*?)(\.[a-z0-9]+)$/i)
  const base = match ? match[1] : hint
  const ext = match ? match[2] : ""
  return uniq([hint, ext ? `${base}_small${ext}` : `${base}_small`, base, ...candidates(base)])
}

async function fetchBuffer(url, timeoutMs = 15000) {
  if (OFFLINE) return null
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { "user-agent": "modelrank-logosync/1.0" } })
    if (!res.ok) return null
    return Buffer.from(await res.arrayBuffer())
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function findLogo(names) {
  for (const name of names) {
    const hasExt = /\.[a-z0-9]+$/i.test(name)
    const paths = hasExt ? [name] : Object.keys(LS).map((ext) => `${name}.${ext}`)
    for (const path of paths) {
      const local = join(LOGOS_DIR, path)
      if (existsSync(local) && !process.env.FORCE) return { file: path }
      const buf = await fetchBuffer(`${BASE}/${path}`)
      if (buf) {
        writeFileSync(local, buf)
        return { file: path }
      }
    }
  }
  return null
}

/** 从旧的 logos.ts 读取「厂商名 -> 本地文件」，避免因 slug 变化丢失图标 */
function existingByName() {
  const path = OUT_TYPES
  if (!existsSync(path)) return new Map()
  const src = readFileSync(path, "utf-8")
  const re = /"file":\s*"([^"]+)",\s*"name":\s*"([^"]+)"/g
  const map = new Map()
  for (const m of src.matchAll(re)) {
    const name = normName(m[2])
    if (name && !map.has(name)) map.set(name, m[1].replace(/^\/img\/logos\//, ""))
  }
  return map
}

function loadSnapshots() {
  const creators = new Map() // slug -> { name, logo }
  const files = ["models.json", "text-to-image.json", "text-to-video.json", "image-to-video.json", "text-to-speech.json"]
  for (const f of files) {
    const path = join(SNAPSHOT_DIR, f)
    if (!existsSync(path)) continue
    let raw = null
    try { raw = JSON.parse(readFileSync(path, "utf-8")) } catch { continue }
    for (const m of raw?.data ?? []) {
      const c = m.model_creator
      if (!c?.slug) continue
      const prev = creators.get(c.slug)
      if (!prev || (!prev.logo && c.logo)) {
        creators.set(c.slug, { name: c.name ?? c.slug, logo: c.logo ?? prev?.logo ?? null })
      }
    }
  }
  return creators
}

async function main() {
  mkdirSync(LOGOS_DIR, { recursive: true })
  const creators = loadSnapshots()
  if (!creators.size) {
    console.log("[logos] no snapshot data, skip")
    return
  }
  const byName = existingByName()
  const map = {} // slug -> { file, name }
  const missing = []
  let ok = 0
  for (const [slug, { name, logo }] of creators) {
    let found = null
    const nameKey = NAME_ALIASES[normName(name)] ?? normName(name)
    const fromName = byName.get(nameKey)
    if (fromName && (existsSync(join(LOGOS_DIR, fromName)) || !OFFLINE)) {
      found = { file: fromName }
      console.log(`[logos] REUSE ${slug} -> ${fromName}`)
    } else {
      found = await findLogo([...hintCandidates(logo), ...candidates(slug)])
    }

    if (found?.file) {
      map[slug] = { file: `/img/logos/${found.file}`, name }
      ok++
    } else {
      missing.push(slug)
      console.log(`[logos] MISS  ${slug} (${name})`)
    }
  }

  const code = `// AUTO-GENERATED by scripts/sync-logos.mjs – 勿手动编辑\n` +
    `// 数据来源: Artificial Analysis 官网公开 logo 资源\n` +
    `export interface CreatorLogoInfo {\n  file: string\n  name: string\n}\n\n` +
    `export const CREATOR_LOGOS: Record<string, CreatorLogoInfo> = ${JSON.stringify(map, null, 2)}\n`
  writeFileSync(OUT_TYPES, code)

  console.log(`[logos] done: ${ok}/${creators.size} logos, missing: ${missing.join(", ") || "无"}`)
}

main().catch((e) => { console.error("[logos] fatal:", e); process.exit(1) })
