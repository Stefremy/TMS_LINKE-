"use client"

import { useEffect, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { getLinkoOpsConversationAction, listLinkoOpsConversationsAction, saveLinkoOpsSettingsAction, type LinkoOpsAdminData } from "@/app/actions/linko-ops-settings"
import type { LinkoOpsSettings } from "@/lib/assistant/ops-settings"

const usd = (n: number) => new Intl.NumberFormat("pt-PT", { style: "currency", currency: "USD", maximumFractionDigits: n !== 0 && Math.abs(n) < 1 ? 4 : 2 }).format(n)
const card = "rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-5"
const input = "rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2 text-sm tabular-nums"

/** «Linko Ops»: the internal assistant in /ops. Own switch, model, limits, budget, tools, notices and daily summary. */
export function LinkoOpsSettingsPanel({ initial }: { initial: LinkoOpsAdminData }) {
  const router = useRouter()
  const [s, setS] = useState<LinkoOpsSettings>(initial.settings)
  const [budget, setBudget] = useState(initial.settings.monthlyBudgetUsd?.toString() ?? "")
  const [pending, start] = useTransition()
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const u = initial.usage

  const save = () => start(async () => {
    setNotice(null)
    const value = budget.trim() === "" ? null : Number(budget.replace(",", "."))
    if (value !== null && !(Number.isFinite(value) && value >= 0)) { setNotice({ ok: false, text: "Indique um orçamento válido em dólares (ou deixe em branco)." }); return }
    const result = await saveLinkoOpsSettingsAction({ ...s, monthlyBudgetUsd: value })
    if (!result.success) { setNotice({ ok: false, text: result.error }); return }
    setNotice({ ok: true, text: "Linko Ops guardado." })
    router.refresh()
  })

  return (
    <section className="max-w-5xl space-y-4 border-t border-[var(--border-subtle)] pt-6">
      <div>
        <h2 className="text-lg font-bold">Linko Ops, assistente interno</h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">O Linko da equipa, em /ops. Só lê dados. Para cobranças, recolhas e incidências prepara cartões: nada é enviado ou alterado sem alguém carregar no botão. Uso e custos separados do Linko dos clientes.</p>
      </div>
      {!initial.apiKeyConfigured && <p role="alert" className="rounded-xl bg-[var(--status-critical-soft)] p-3 text-sm text-[var(--status-critical)]">Falta a chave ANTHROPIC_API_KEY_OPS (ou ANTHROPIC_API_KEY) no Vercel.</p>}

      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Custo este mês" value={usd(u.costUsd)} hint={`Mês anterior: ${usd(u.previousMonthCostUsd)}`} />
        <Stat label="Respostas este mês" value={String(u.answers)} hint={`${u.users} utilizadores`} />
        <Stat label="Avaliações" value={`👍 ${u.up} · 👎 ${u.down}`} />
      </div>

      <div className={`${card} space-y-4`}>
        <label className="flex items-center gap-3 text-sm font-semibold">
          <input type="checkbox" checked={s.enabled} onChange={e => setS({ ...s, enabled: e.target.checked })} className="h-4 w-4 accent-[var(--accent)]" />
          Linko Ops ligado
        </label>
        <div className="flex flex-wrap gap-5">
          <div>
            <label htmlFor="ops-model" className="mb-1.5 block text-sm font-semibold">Modelo</label>
            <select id="ops-model" value={s.model} onChange={e => setS({ ...s, model: e.target.value as LinkoOpsSettings["model"] })} className={input}>
              {initial.models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="ops-limit" className="mb-1.5 block text-sm font-semibold">Perguntas por utilizador (24 h)</label>
            <input id="ops-limit" type="number" min={1} max={1000} value={s.dailyLimit} onChange={e => setS({ ...s, dailyLimit: Math.max(1, Math.min(1000, Number(e.target.value) || 1)) })} className={`${input} w-28`} />
          </div>
          <div>
            <label htmlFor="ops-budget" className="mb-1.5 block text-sm font-semibold">Orçamento mensal (USD)</label>
            <input id="ops-budget" inputMode="decimal" placeholder="Sem limite" value={budget} onChange={e => setBudget(e.target.value)} className={`${input} w-32`} />
          </div>
          <div>
            <label htmlFor="ops-access" className="mb-1.5 block text-sm font-semibold">Quem pode usar</label>
            <select id="ops-access" value={s.access} onChange={e => setS({ ...s, access: e.target.value as LinkoOpsSettings["access"] })} className={input}>
              <option value="admins">Só administradores</option>
              <option value="staff">Equipa (cada ferramenta segue as permissões Ops)</option>
            </select>
          </div>
        </div>
      </div>

      <div className={`${card} space-y-2`}>
        <h3 className="text-sm font-semibold">Ferramentas</h3>
        {initial.tools.map(t => (
          <label key={t.id} className="flex items-center gap-3 text-sm">
            <input type="checkbox" checked={s.tools[t.id]} onChange={e => setS({ ...s, tools: { ...s.tools, [t.id]: e.target.checked } })} className="h-4 w-4 accent-[var(--accent)]" />
            {t.label}
          </label>
        ))}
        <p className="pt-1 text-xs text-[var(--text-secondary)]">«Consultar dados» só lê tabelas aprovadas, sempre filtradas pela empresa e sem colunas secretas. Cada chamada fica registada no audit_log.</p>
      </div>

      <div className={`${card} space-y-3`}>
        <h3 className="text-sm font-semibold">Avisos e resumo</h3>
        <label className="flex items-center gap-3 text-sm">
          <input type="checkbox" checked={s.overdueNotice} onChange={e => setS({ ...s, overdueNotice: e.target.checked })} className="h-4 w-4 accent-[var(--accent)]" />
          Avisos proativos no Ops: recolhas por agendar, faturas em atraso e envios parados (cada aviso uma vez, e de novo se mudar)
        </label>
        <label className="flex items-center gap-3 text-sm">
          <input type="checkbox" checked={s.dailySummary.enabled} onChange={e => setS({ ...s, dailySummary: { ...s.dailySummary, enabled: e.target.checked } })} className="h-4 w-4 accent-[var(--accent)]" />
          Resumo diário às 9:00
        </label>
        <label className="flex items-center gap-3 text-sm">
          <input type="checkbox" checked={s.dailySummary.weekly} onChange={e => setS({ ...s, dailySummary: { ...s.dailySummary, weekly: e.target.checked } })} className="h-4 w-4 accent-[var(--accent)]" />
          Resumo semanal à segunda às 9:00 (faturação vs semana anterior, margem por transportadora, top clientes, clientes no vermelho e controlo de custos)
        </label>
        <div className="pl-7">
          <select aria-label="Canal do resumo diário" value={s.dailySummary.channel} disabled={!s.dailySummary.enabled && !s.dailySummary.weekly}
            onChange={e => setS({ ...s, dailySummary: { ...s.dailySummary, channel: e.target.value as "chat" | "email" } })} className={input}>
            <option value="chat">Chat da equipa (canal geral)</option>
            <option value="email" disabled>Email (precisa de aprovação)</option>
          </select>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button type="button" onClick={save} disabled={pending} className="rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{pending ? "A guardar…" : "Guardar Linko Ops"}</button>
        {notice && <span role={notice.ok ? "status" : "alert"} className={`text-sm ${notice.ok ? "text-[var(--accent)]" : "text-[var(--status-critical)]"}`}>{notice.text}</span>}
      </div>
      <OpsConversations />
    </section>
  )
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className={`${card} !p-4`}>
      <p className="text-xs font-semibold text-[var(--text-secondary)]">{label}</p>
      <p className="mt-1 text-xl font-bold tabular-nums">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-[var(--text-tertiary)]">{hint}</p>}
    </div>
  )
}

const when = (iso: string) => new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Lisbon" }).format(new Date(iso))
type Opened = { id: string; title: string; messages: Awaited<ReturnType<typeof getLinkoOpsConversationAction>> }

/** Linko Ops conversations of the team, to review answers (👍/👎) and improve knowledge/ops. */
function OpsConversations() {
  const [page, setPage] = useState(0)
  const [result, setResult] = useState<Awaited<ReturnType<typeof listLinkoOpsConversationsAction>> | null>(null)
  const [error, setError] = useState("")
  const [open, setOpen] = useState<Opened | null>(null)
  useEffect(() => {
    let active = true
    listLinkoOpsConversationsAction({ page }).then(r => { if (active) { setResult(r); setError("") } }, e => { if (active) setError(e instanceof Error ? e.message : "Não foi possível carregar as conversas.") })
    return () => { active = false }
  }, [page])
  const view = async (id: string, title: string) => {
    setError("")
    try { setOpen({ id, title, messages: await getLinkoOpsConversationAction(id) }) } catch (e) { setError(e instanceof Error ? e.message : "Não foi possível abrir a conversa.") }
  }
  const pages = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1
  return (
    <div className={`${card} space-y-3`}>
      <h3 className="text-sm font-semibold">Conversas da equipa {result && <span className="font-normal text-[var(--text-secondary)]">· {result.total}</span>}</h3>
      {error && <p role="alert" className="text-sm text-[var(--status-critical)]">{error}</p>}
      {!result && !error && <p className="text-sm text-[var(--text-secondary)]">A carregar…</p>}
      {result && !result.conversations.length && <p className="text-sm text-[var(--text-secondary)]">Ainda não há conversas.</p>}
      <ul className="space-y-2">{result?.conversations.map(c => (
        <li key={c.id}><button type="button" onClick={() => void view(c.id, `${c.user} · ${when(c.at)}`)}
          className={`w-full rounded-lg border p-2.5 text-left text-xs hover:border-[var(--accent)] ${open?.id === c.id ? "border-[var(--accent)]" : "border-[var(--border-subtle)]"}`}>
          <span className="flex flex-wrap items-center gap-x-2"><span className="font-semibold">{c.user}</span><span className="text-[var(--text-tertiary)]">{when(c.at)}</span>
            <span className="text-[var(--text-tertiary)]">· {c.questions} {c.questions === 1 ? "pergunta" : "perguntas"}</span>
            {c.up > 0 && <span>👍 {c.up}</span>}{c.down > 0 && <span>👎 {c.down}</span>}</span>
          <span className="mt-1 line-clamp-2 block text-[var(--text-secondary)]">{c.preview || "—"}</span>
        </button></li>
      ))}</ul>
      {pages > 1 && (
        <div className="flex items-center gap-2 text-xs">
          <button type="button" disabled={page === 0} onClick={() => setPage(p => p - 1)} className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 disabled:opacity-40">Anterior</button>
          <span>Página {page + 1} de {pages}</span>
          <button type="button" disabled={page + 1 >= pages} onClick={() => setPage(p => p + 1)} className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 disabled:opacity-40">Seguinte</button>
        </div>
      )}
      {open && (
        <section className="space-y-2 border-t border-[var(--border-subtle)] pt-3" aria-label="Conversa">
          <div className="flex items-center justify-between"><h4 className="text-sm font-semibold">{open.title}</h4>
            <button type="button" onClick={() => setOpen(null)} className="text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]">Fechar</button></div>
          {open.messages.map((msg, i) => (
            <div key={i} className={`max-w-[85%] whitespace-pre-wrap rounded-xl px-3 py-2 text-sm ${msg.role === "user" ? "ml-auto bg-[var(--accent)] text-white" : "bg-[var(--surface-muted)]"}`}>
              <span className="mb-0.5 block text-[10px] opacity-70">{when(msg.created_at)}</span>
              {msg.body}{msg.rating ? <span className="ml-2">{msg.rating > 0 ? "👍" : "👎"}</span> : null}
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
