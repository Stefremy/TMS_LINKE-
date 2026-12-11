import "server-only"
import fs from "node:fs"
import path from "node:path"

/** Over this, a request risks the 100K-token price tier of the model; keep the pack well below. */
export const LINKO_KNOWLEDGE_MAX_CHARS = 250_000

const cached = new Map<string, string>()

/** Joins every *.md file directly in `dir` (not subfolders, not README.md) in name order. Read once per server instance. */
export function loadLinkoKnowledge(dir = path.join(process.cwd(), "knowledge")): string {
  const hit = cached.get(dir)
  if (hit !== undefined) return hit
  const files = fs.readdirSync(dir)
    .filter(name => name.endsWith(".md") && name.toLowerCase() !== "readme.md" && fs.statSync(path.join(dir, name)).isFile())
    .sort()
  const text = files
    .map(name => `<ficheiro nome="${name}">\n${fs.readFileSync(path.join(dir, name), "utf8").trim()}\n</ficheiro>`)
    .join("\n\n")
  if (!text) throw new Error("Linko knowledge folder is empty")
  if (text.length > LINKO_KNOWLEDGE_MAX_CHARS) throw new Error("Linko knowledge is too large")
  cached.set(dir, text)
  return text
}

/** Linko Ops knowledge (knowledge/ops): internal, never part of the client pack above. */
export const loadLinkoOpsKnowledge = () => loadLinkoKnowledge(path.join(process.cwd(), "knowledge", "ops"))
