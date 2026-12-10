import "server-only"
import fs from "node:fs"
import path from "node:path"

/** Over this, a request risks the 100K-token price tier of the model; keep the pack well below. */
export const LINKO_KNOWLEDGE_MAX_CHARS = 250_000

let cached: string | null = null

/** Joins every knowledge/*.md file (except README.md) in name order. Read once per server instance. */
export function loadLinkoKnowledge(dir = path.join(process.cwd(), "knowledge")): string {
  if (cached !== null && dir === path.join(process.cwd(), "knowledge")) return cached
  const files = fs.readdirSync(dir)
    .filter(name => name.endsWith(".md") && name.toLowerCase() !== "readme.md")
    .sort()
  const text = files
    .map(name => `<ficheiro nome="${name}">\n${fs.readFileSync(path.join(dir, name), "utf8").trim()}\n</ficheiro>`)
    .join("\n\n")
  if (!text) throw new Error("Linko knowledge folder is empty")
  if (text.length > LINKO_KNOWLEDGE_MAX_CHARS) throw new Error("Linko knowledge is too large")
  if (dir === path.join(process.cwd(), "knowledge")) cached = text
  return text
}
