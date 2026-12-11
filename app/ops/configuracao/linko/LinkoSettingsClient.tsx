"use client"

import { useEffect, useMemo, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { getLinkoConversationAction, listLinkoConversationsAction, saveLinkoSettingsAction, type LinkoAdminData } from "@/app/actions/linko-settings"
import type { LinkoAccessMode, LinkoSettings } from "@/lib/assistant/settings"

const TABS = [["definicoes", "Definições"], ["acesso", "Acesso dos clientes"], ["uso", "Uso e qualidade"], ["conversas", "Conversas"]] as const
type Tab = (typeof TABS)[number][0]
const usd = (n: number) => new Intl.NumberFormat("pt-PT", { style: "currency", currency: "USD", maximumFractionDigits: n !== 0 && Math.abs(n) < 1 ? 4 : 2 }).format(n)
const when = (iso: string) => new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Lisbon" }).format(new Date(iso))
const card = "rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-bg)] p-5"
const input = "rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-bg)] px-3 py-2 text-sm tabular-nums"

/** Ops › Configurações › Linko: on/off, model, limits, budget and credit, capabilities, client access, usage and review. */
export function LinkoSettingsClient({ initial }: { initial: LinkoAdminData }) {
  const router = useRouter()
  const [tab, setTab] = useState<Tab>("definicoes")
  const [s, setS] = useState<LinkoSettings>(initial.settings)
  const [budget, setBudget] = useState(initial.settings.monthlyBudgetUsd?.toString() ?? "")
  const [credit, setCredit] = useState(initial.settings.credit?.balanceUsd.toString() ?? "")
  const [pending, start] = useTransition()
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const u = initial.usage
  const dirty = JSON.stringify({ ...s, updatedAt: 0, updatedBy: 0 }) !== JSON.stringify({ ...initial.settings, updatedAt: 0, updatedBy: 0 })
    || budget !== (initial.settings.monthlyBudgetUsd?.toString() ?? "") || credit !== (initial.settings.credit?.balanceUsd.toString() ?? "")

  const save = () => start(async () => {
    setNotice(null)
    const toNumber = (v: string) => v.trim() === "" ? null : Number(v.replace(",", "."))
    const balance = toNumber(credit)
    if ([toNumber(budget), balance].some(v => v !== null && !(Number.isFinite(v) && v >= 0))) { setNotice({ ok: false, text: "Indique valores em dólares válidos (ou deixe em branco)." }); return }
    // A new balance restarts the count: remaining = this balance − Linko's cost from now on.
    const changedCredit = balance !== (initial.settings.credit?.balanceUsd ?? null)
    const next: LinkoSettings = { ...s, monthlyBudgetUsd: toNumber(budget),
      credit: balance === null ? null : changedCredit ? { balanceUsd: balance, setAt: new Date().toISOString() } : initial.settings.credit }
    const result = await saveLinkoSettingsAction(next)
    if (!result.success) { setNotice({ ok: false, text: result.error }); return }
    setNotice({ ok: true, text: "Definições guardadas. Aplicam-se à próxima pergunta." })
    router.refresh()
  })

  return (
    <div className="max-w-5xl space-y-5">
      <div>
        <h1 className="text-xl font-bold">Linko, assistente IA</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">O assistente virtual da Área do Cliente. Só administradores veem esta página.</p>
      </div>
      {!initial.apiKeyConfigured && <p role="alert" className="rounded-xl bg-[var(--status-critical-soft)] p-3 text-sm text-[var(--status-critical)]">Falta a chave ANTHROPIC_API_KEY no Vercel: o Linko não responde até ser configurada.</p>}

      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label="Custo este mês" value={usd(u.month.costUsd)} hint={`Mês anterior: ${usd(u.previousMonthCostUsd)}`} />
        <Stat label="Crédito restante (estimativa)" value={u.creditRemainingUsd === null ? "—" : usd(u.creditRemainingUsd)}
          hint={s.credit ? `Saldo de ${usd(s.credit.balanceUsd)} em ${when(s.credit.setAt)}` : "Indique o saldo em Definições"} warn={u.creditRemainingUsd !== null && u.creditRemainingUsd < 5} />
        <Stat label="Orçamento mensal" value={s.monthlyBudgetUsd === null ? "Sem limite" : `${Math.min(100, Math.round(u.month.costUsd / Math.max(s.monthlyBudgetUsd, 0.01) * 100))}% usado`}
          hint={s.monthlyBudgetUsd === null ? "" : `de ${usd(s.monthlyBudgetUsd)}`} warn={s.monthlyBudgetUsd !== null && u.month.costUsd >= s.monthlyBudgetUsd * 0.8} />
        <Stat label="Respostas este mês" value={String(u.month.answers)} hint={`${u.month.users} utilizadores · ${u.month.clients} clientes`} />
      </div>

      <div role="tablist" className="flex gap-1 border-b border-[var(--border-subtle)]">
        {TABS.map(([id, label]) => (
          <button key={id} role="tab" type="button" aria-selected={tab === id} onClick={() => setTab(id)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-semibold ${tab === id ? "border-[var(--accent)] text-[var(--text-primary)]" : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`}>{label}</button>
        ))}
      </div>

      {tab === "definicoes" && (
        <div className="space-y-5">
          <section className={`${card} space-y-4`}>
            <label className="flex items-center gap-3 text-sm font-semibold">
              <input type="checkbox" checked={s.enabled} onChange={e => setS({ ...s, enabled: e.target.checked })} className="h-4 w-4 accent-[var(--accent)]" />
              Linko ligado
            </label>
            <p className="-mt-2 text-xs text-[var(--text-secondary)]">Desligado, o Linko fica visível mas um clique abre o chat com a equipa. Use em caso de problema.</p>
            <div>
              <label htmlFor="linko-model" className="mb-1.5 block text-sm font-semibold">Modelo</label>
              <select id="linko-model" value={s.model} onChange={e => setS({ ...s, model: e.target.value as LinkoSettings["model"] })} className={input}>
                {initial.models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </div>
            <div className="flex flex-wrap gap-5">
              <div>
                <label htmlFor="linko-limit" className="mb-1.5 block text-sm font-semibold">Perguntas por utilizador (24 h)</label>
                <input id="linko-limit" type="number" min={1} max={1000} value={s.dailyLimit} onChange={e => setS({ ...s, dailyLimit: Math.max(1, Math.min(1000, Number(e.target.value) || 1)) })} className={`${input} w-28`} />
              </div>
              <div>
                <label htmlFor="linko-budget" className="mb-1.5 block text-sm font-semibold">Orçamento mensal (USD)</label>
                <input id="linko-budget" inputMode="decimal" placeholder="Sem limite" value={budget} onChange={e => setBudget(e.target.value)} className={`${input} w-32`} />
                <p className="mt-1 max-w-56 text-xs text-[var(--text-secondary)]">Atingido, o Linko pausa até ao mês seguinte.</p>
              </div>
              <div>
                <label htmlFor="linko-credit" className="mb-1.5 block text-sm font-semibold">Saldo de créditos Anthropic (USD)</label>
                <input id="linko-credit" inputMode="decimal" placeholder="Ex.: 25" value={credit} onChange={e => setCredit(e.target.value)} className={`${input} w-32`} />
                <p className="mt-1 max-w-72 text-xs text-[var(--text-secondary)]">Copie o saldo de console.anthropic.com › Billing. A Anthropic não dá o saldo por API: o TMS desconta o que o Linko gasta a partir daqui. Atualize sempre que carregar créditos.</p>
              </div>
            </div>
          </section>
          <section className={`${card} space-y-2`}>
            <h2 className="text-sm font-semibold">O que o Linko pode fazer</h2>
            {initial.capabilities.map(c => (
              <label key={c.id} className="flex items-center gap-3 text-sm">
                <input type="checkbox" checked={s.capabilities[c.id]} onChange={e => setS({ ...s, capabilities: { ...s.capabilities, [c.id]: e.target.checked } })} className="h-4 w-4 accent-[var(--accent)]" />
                {c.label}
              </label>
            ))}
            <p className="pt-1 text-xs text-[var(--text-secondary)]">Explicar como funciona o TMS está sempre ligado. Uma função desligada: o Linko indica onde a fazer no TMS.</p>
          </section>
          <section className={`${card} space-y-2`}>
            <h2 className="text-sm font-semibold">Personalidade e avisos</h2>
            {initial.extras.map(e => (
              <label key={e.id} className="flex items-center gap-3 text-sm">
                <input type="checkbox" checked={s.extras[e.id]} onChange={ev => setS({ ...s, extras: { ...s.extras, [e.id]: ev.target.checked } })} className="h-4 w-4 accent-[var(--accent)]" />
                {e.label}
              </label>
            ))}
            <div className="pt-2">
              <label htmlFor="linko-natal" className="mb-1.5 block text-sm font-semibold">Último dia para enviar antes do Natal</label>
              <input id="linko-natal" type="date" value={s.christmasLastDay ?? ""} onChange={e => setS({ ...s, christmasLastDay: e.target.value || null })} className={input} />
              <p className="mt-1 max-w-xl text-xs text-[var(--text-secondary)]">Atualize todos os anos com a data das transportadoras. Em branco, o Linko não indica uma data e manda falar com a equipa. Os feriados nacionais já são calculados automaticamente.</p>
            </div>
          </section>
        </div>
      )}

      {tab === "acesso" && <AccessTab s={s} setS={setS} clients={initial.clients} />}
      {tab === "uso" && <UsageTab data={initial} />}
      {tab === "conversas" && <ConversationsTab clients={initial.clients} />}

      {(tab === "definicoes" || tab === "acesso") && (
        <div className="flex items-center gap-3">
          <button type="button" onClick={save} disabled={pending || !dirty} className="rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{pending ? "A guardar…" : "Guardar"}</button>
          {s.updatedAt && <span className="text-xs text-[var(--text-secondary)]">Última alteração: {when(s.updatedAt)}</span>}
        </div>
      )}
      {notice && <p role={notice.ok ? "status" : "alert"} className={`rounded-xl p-3 text-sm ${notice.ok ? "bg-[var(--accent-soft)] text-[var(--accent)]" : "bg-[var(--status-critical-soft)] text-[var(--status-critical)]"}`}>{notice.text}</p>}
    </div>
  )
}

function Stat({ label, value, hint, warn }: { label: string; value: string; hint?: string; warn?: boolean }) {
  return (
    <div className={`${card} !p-4`}>
      <p className="text-xs font-semibold text-[var(--text-secondary)]">{label}</p>
      <p className={`mt-1 text-xl font-bold tabular-nums ${warn ? "text-[var(--status-critical)]" : ""}`}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-[var(--text-tertiary)]">{hint}</p>}
    </div>
  )
}

function AccessTab({ s, setS, clients }: { s: LinkoSettings; setS: (s: LinkoSettings) => void; clients: { id: string; name: string }[] }) {
  const [query, setQuery] = useState("")
  const fold = (v: string) => v.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  const shown = useMemo(() => clients.filter(c => fold(c.name).includes(fold(query))).slice(0, 200), [clients, query])
  const listed = new Set(s.access.clientIds)
  const toggle = (id: string) => setS({ ...s, access: { ...s.access, clientIds: listed.has(id) ? s.access.clientIds.filter(x => x !== id) : [...s.access.clientIds, id] } })
  const setLimit = (id: string, value: string) => {
    const n = Number(value), limits = { ...s.clientLimits }
    if (value === "" || !(n >= 1)) delete limits[id]; else limits[id] = Math.min(1000, Math.round(n))
    setS({ ...s, clientLimits: limits })
  }
  const modes: [LinkoAccessMode, string][] = [["all", "Todos os clientes"], ["only", "Só os clientes marcados (piloto)"], ["except", "Todos exceto os marcados"]]
  return (
    <section className={`${card} space-y-4`}>
      <fieldset className="flex flex-wrap gap-4">
        <legend className="mb-2 text-sm font-semibold">Quem pode usar o Linko</legend>
        {modes.map(([id, label]) => (
          <label key={id} className="flex items-center gap-2 text-sm">
            <input type="radio" name="linko-access" checked={s.access.mode === id} onChange={() => setS({ ...s, access: { ...s.access, mode: id } })} className="accent-[var(--accent)]" />{label}
          </label>
        ))}
      </fieldset>
      <p className="text-xs text-[var(--text-secondary)]">Marcados: {listed.size}. Sem acesso, o cliente continua a ver o Linko, mas o clique abre o chat com a equipa. O limite por cliente substitui o limite geral de {s.dailyLimit} perguntas.</p>
      <input type="search" placeholder="Procurar cliente…" value={query} onChange={e => setQuery(e.target.value)} className={`${input} w-full max-w-sm`} />
      <div className="max-h-[420px] divide-y divide-[var(--border-subtle)] overflow-y-auto rounded-lg border border-[var(--border-subtle)]">
        {shown.map(c => (
          <div key={c.id} className="flex items-center gap-3 px-3 py-2 text-sm">
            <label className="flex min-w-0 flex-1 items-center gap-3">
              <input type="checkbox" checked={listed.has(c.id)} onChange={() => toggle(c.id)} disabled={s.access.mode === "all"} className="h-4 w-4 accent-[var(--accent)]" />
              <span className="truncate">{c.name}</span>
            </label>
            <input aria-label={`Limite diário de ${c.name}`} type="number" min={1} max={1000} placeholder={String(s.dailyLimit)} value={s.clientLimits[c.id] ?? ""} onChange={e => setLimit(c.id, e.target.value)} className={`${input} w-24 !py-1`} />
          </div>
        ))}
        {!shown.length && <p className="p-3 text-sm text-[var(--text-secondary)]">Nenhum cliente encontrado.</p>}
      </div>
    </section>
  )
}

type Opened = { id: string; title: string; messages: Awaited<ReturnType<typeof getLinkoConversationAction>> }
/** Opens one conversation below the list; shared by the usage and conversations tabs. */
function useConversation() {
  const [open, setOpen] = useState<Opened | null>(null)
  const [error, setError] = useState("")
  const view = async (id: string, title: string) => {
    setError("")
    try { setOpen({ id, title, messages: await getLinkoConversationAction(id) }) } catch (e) { setError(e instanceof Error ? e.message : "Não foi possível abrir a conversa.") }
  }
  const panel = <>
    {error && <p role="alert" className="text-sm text-[var(--status-critical)]">{error}</p>}
    {open && (
      <section className={`${card} space-y-2`} aria-label="Conversa">
        <div className="flex items-center justify-between"><h2 className="text-sm font-semibold">{open.title}</h2>
          <button type="button" onClick={() => setOpen(null)} className="text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]">Fechar</button></div>
        {open.messages.map((msg, i) => (
          <div key={i} className={`max-w-[85%] whitespace-pre-wrap rounded-xl px-3 py-2 text-sm ${msg.role === "user" ? "ml-auto bg-[var(--accent)] text-white" : "bg-[var(--surface-muted)]"}`}>
            <span className="mb-0.5 block text-[10px] opacity-70">{when(msg.created_at)}</span>
            {msg.body}{msg.rating ? <span className="ml-2">{msg.rating > 0 ? "👍" : "👎"}</span> : null}
          </div>
        ))}
      </section>
    )}
  </>
  return { view, panel, openId: open?.id }
}

function ConversationsTab({ clients }: { clients: { id: string; name: string }[] }) {
  const [clientId, setClientId] = useState("")
  const [page, setPage] = useState(0)
  const [result, setResult] = useState<Awaited<ReturnType<typeof listLinkoConversationsAction>> | null>(null)
  const [loadError, setLoadError] = useState("")
  const { view, panel, openId } = useConversation()
  useEffect(() => {
    let active = true
    listLinkoConversationsAction({ clientId: clientId || undefined, page })
      .then(r => { if (active) { setResult(r); setLoadError("") } }, e => { if (active) setLoadError(e instanceof Error ? e.message : "Não foi possível carregar as conversas.") })
    return () => { active = false }
  }, [clientId, page])
  const pages = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1
  return (
    <div className="space-y-4">
      <section className={`${card} space-y-3`}>
        <div className="flex flex-wrap items-center gap-3">
          <label htmlFor="linko-conv-client" className="text-sm font-semibold">Cliente</label>
          <select id="linko-conv-client" value={clientId} onChange={e => { setClientId(e.target.value); setPage(0) }} className={input}>
            <option value="">Todos</option>
            {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          {result && <span className="text-xs text-[var(--text-secondary)]">{result.total} conversas</span>}
        </div>
        {loadError && <p role="alert" className="text-sm text-[var(--status-critical)]">{loadError}</p>}
        {!result && !loadError && <p className="text-sm text-[var(--text-secondary)]">A carregar…</p>}
        {result && !result.conversations.length && <p className="text-sm text-[var(--text-secondary)]">Ainda não há conversas.</p>}
        <ul className="space-y-2">{result?.conversations.map(c => (
          <li key={c.id}><button type="button" onClick={() => void view(c.id, `${c.client} · ${when(c.at)}`)}
            className={`w-full rounded-lg border p-2.5 text-left text-xs hover:border-[var(--accent)] ${openId === c.id ? "border-[var(--accent)]" : "border-[var(--border-subtle)]"}`}>
            <span className="flex flex-wrap items-center gap-x-2"><span className="font-semibold">{c.client}</span><span className="text-[var(--text-tertiary)]">{when(c.at)}</span>
              <span className="text-[var(--text-tertiary)]">· {c.questions} {c.questions === 1 ? "pergunta" : "perguntas"}</span>
              {c.up > 0 && <span>👍 {c.up}</span>}{c.down > 0 && <span>👎 {c.down}</span>}
              {c.handedOff && <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 font-medium">Passou para a equipa</span>}</span>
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
      </section>
      {panel}
    </div>
  )
}

function UsageTab({ data }: { data: LinkoAdminData }) {
  const u = data.usage, m = u.month
  const { view, panel } = useConversation()
  const pct = (n: number) => m.answers ? `${Math.round(n / m.answers * 100)}%` : "—"
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Respostas úteis 👍" value={String(m.up)} hint={pct(m.up)} />
        <Stat label="Respostas pouco úteis 👎" value={String(m.down)} hint={pct(m.down)} warn={m.answers > 20 && m.down / m.answers > 0.15} />
        <Stat label="Passaram para a equipa" value={String(m.handoffs)} hint="conversas este mês" />
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <section className={card}>
          <h2 className="mb-3 text-sm font-semibold">Por dia (este mês)</h2>
          <table className="w-full text-sm"><thead><tr className="text-left text-xs text-[var(--text-secondary)]"><th className="pb-2 font-medium">Dia</th><th className="pb-2 text-right font-medium">Respostas</th><th className="pb-2 text-right font-medium">Custo</th></tr></thead>
            <tbody className="tabular-nums">{u.byDay.map(d => <tr key={d.day} className="border-t border-[var(--border-subtle)]"><td className="py-1.5">{d.day.split("-").reverse().join("/")}</td><td className="text-right">{d.questions}</td><td className="text-right">{usd(d.cost)}</td></tr>)}</tbody></table>
          {!u.byDay.length && <p className="text-sm text-[var(--text-secondary)]">Ainda sem uso este mês.</p>}
        </section>
        <section className={card}>
          <h2 className="mb-3 text-sm font-semibold">Clientes que mais usam (este mês)</h2>
          <table className="w-full text-sm"><thead><tr className="text-left text-xs text-[var(--text-secondary)]"><th className="pb-2 font-medium">Cliente</th><th className="pb-2 text-right font-medium">Respostas</th><th className="pb-2 text-right font-medium">Custo</th></tr></thead>
            <tbody className="tabular-nums">{u.topClients.map(c => <tr key={c.id} className="border-t border-[var(--border-subtle)]"><td className="max-w-48 truncate py-1.5">{c.name}</td><td className="text-right">{c.questions}</td><td className="text-right">{usd(c.cost)}</td></tr>)}</tbody></table>
          {!u.topClients.length && <p className="text-sm text-[var(--text-secondary)]">Ainda sem uso este mês.</p>}
        </section>
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <section className={card}>
          <h2 className="mb-1 text-sm font-semibold">Últimas respostas 👎</h2>
          <p className="mb-3 text-xs text-[var(--text-secondary)]">Onde o Linko falha: o que corrigir no conhecimento dele.</p>
          <ul className="space-y-2">{data.review.negatives.map((n, i) => (
            <li key={i}><button type="button" onClick={() => void view(n.conversationId, `${n.client} · ${when(n.at)}`)} className="w-full rounded-lg border border-[var(--border-subtle)] p-2 text-left text-xs hover:border-[var(--accent)]">
              <span className="font-semibold">{n.client}</span> · {when(n.at)}<span className="mt-1 line-clamp-2 block text-[var(--text-secondary)]">{n.answer}</span></button></li>
          ))}</ul>
          {!data.review.negatives.length && <p className="text-sm text-[var(--text-secondary)]">Nenhuma até agora.</p>}
        </section>
        <section className={card}>
          <h2 className="mb-1 text-sm font-semibold">Últimas passagens para a equipa</h2>
          <p className="mb-3 text-xs text-[var(--text-secondary)]">O cliente carregou em «Falar com a equipa».</p>
          <ul className="space-y-2">{data.review.handoffs.map(h => (
            <li key={h.conversationId}><button type="button" onClick={() => void view(h.conversationId, `${h.client} · ${when(h.at)}`)} className="w-full rounded-lg border border-[var(--border-subtle)] p-2 text-left text-xs hover:border-[var(--accent)]">
              <span className="font-semibold">{h.client}</span> · {when(h.at)}</button></li>
          ))}</ul>
          {!data.review.handoffs.length && <p className="text-sm text-[var(--text-secondary)]">Nenhuma até agora.</p>}
        </section>
      </div>
      {panel}
      <p className="text-xs text-[var(--text-tertiary)]">Custos estimados a partir dos tokens que cada resposta usou e dos preços públicos da Anthropic (USD). A fatura da Anthropic é a referência final.</p>
    </div>
  )
}
