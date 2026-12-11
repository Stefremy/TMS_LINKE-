"use client"

import { useState } from "react"
import { useFormContext } from "react-hook-form"
import { BookUser, Building2, ChevronDown, MapPin, Loader2 } from "lucide-react"
import { usePostalCodeLookup } from "@/lib/hooks/usePostalCodeLookup"
import { useRecipientAgenda } from "@/lib/hooks/useRecipientAgenda"
import { PostalAddressSuggestions } from "@/components/postal-address-suggestions"
import { FormField, FormSection, inputClass, secondaryButton } from "../fields"
import { RecipientAgendaPicker, matches } from "../RecipientAgendaPicker"
import type { Destinatario } from "@/app/ops/entidades/destinatarios/types"
import type { ShipmentFormValues } from "../schema"
import type { ShipmentQuote } from "../useShipmentQuote"

type PostalLookup = ReturnType<typeof usePostalCodeLookup>

/** The postcode no longer fills city and street by itself: a small button next to the field asks for it. */
function PostalPrefillButton({ lookup, postal, country }: { lookup: PostalLookup; postal: string; country?: string }) {
  return <button type="button" title="Preencher pelo código postal" aria-label="Preencher pelo código postal" disabled={!postal?.trim() || lookup.loading} onClick={() => lookup.search(postal, country)}
    className="absolute right-0 top-0 inline-flex cursor-pointer items-center gap-1 rounded-md border border-emerald-700 bg-emerald-700 px-2 py-0.5 text-[11px] font-semibold text-white shadow-xs transition-colors hover:border-emerald-800 hover:bg-emerald-800 hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 disabled:cursor-not-allowed disabled:border-zinc-200 disabled:bg-zinc-100 disabled:text-zinc-400 disabled:shadow-none motion-reduce:transition-none">
    {lookup.loading ? <Loader2 size={11} className="animate-spin motion-reduce:animate-none" /> : <MapPin size={11} />}Preencher
  </button>
}

function PostalPrefillStatus({ lookup }: { lookup: PostalLookup }) {
  if (lookup.loading) return <p role="status" className="text-xs text-zinc-500">A procurar localidade…</p>
  if (lookup.status === "invalid") return <p role="status" className="text-xs text-red-700">Código postal não encontrado. Preencha a morada manualmente.</p>
  return null
}

export function PartiesStep({ clientId, quote }: { clientId: string; quote: ShipmentQuote }) {
  const form = useFormContext<ShipmentFormValues>()
  const country = form.watch("recipientCountry")
  const [senderName, senderPostal, senderCity] = form.watch(["senderName", "senderPostal", "senderCity"])
  const [senderExpanded, setSenderExpanded] = useState(false)
  const senderHasErrors = ["senderName", "senderPostal", "senderCity", "senderAddress", "senderPhone"].some(name => !!form.formState.errors[name as keyof ShipmentFormValues])
  const [agendaOpen, setAgendaOpen] = useState(false)
  // Typing a name loads the agenda once and suggests matching recipients under the field.
  const [nameTyped, setNameTyped] = useState(false)
  const [nameFocused, setNameFocused] = useState(false)
  const agenda = useRecipientAgenda(clientId, agendaOpen || nameTyped)
  const recipientName = form.watch("recipientName") || ""
  const nameQuery = recipientName.trim()
  const suggestions = nameQuery.length < 2 || !nameFocused ? [] : agenda.recipients
    .filter(row => row.name !== recipientName && quote.countries.some(option => option.code === row.country.trim().toUpperCase()) && matches(row, nameQuery))
    .slice(0, 5)
  const senderLookup = usePostalCodeLookup({ country: "PT", auto: false, onFound: info => {
    form.setValue("senderCity", info.city, { shouldValidate: true })
    if (!form.getValues("senderAddress") && info.street) form.setValue("senderAddress", info.street)
  } })
  const recipientLookup = usePostalCodeLookup({ country, auto: false, onFound: info => {
    form.setValue("recipientCity", info.city, { shouldValidate: true })
    if (!form.getValues("recipientAddress") && info.street) form.setValue("recipientAddress", info.street)
  } })
  const chooseRecipient = (recipient: Destinatario) => {
    const recipientCountry = recipient.country.trim().toUpperCase()
    if (!quote.countries.some(option => option.code === recipientCountry)) {
      form.setError("recipientCountry", { message: "O país deste destinatário não tem serviços autorizados para este cliente." }); return
    }
    recipientLookup.reset()
    for (const [field, value] of Object.entries({ recipientName: recipient.name, recipientAddress: recipient.address, recipientCity: recipient.city,
      recipientPostal: recipient.postal_code, recipientCountry, recipientPhone: recipient.phone || "", recipientEmail: recipient.email || "" })) {
      form.setValue(field as keyof ShipmentFormValues, value, { shouldDirty: true, shouldValidate: true })
    }
    setAgendaOpen(false)
  }
  return <div className="space-y-3">
    <details open={senderExpanded || senderHasErrors} onToggle={event => setSenderExpanded(event.currentTarget.open)} className="group rounded-xl border border-zinc-200 bg-white shadow-xs">
      <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded-xl px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 [&::-webkit-details-marker]:hidden">
        <span className="rounded-lg border border-zinc-200 bg-zinc-50 p-1.5 text-zinc-600"><Building2 size={16} /></span>
        <span className="min-w-0 flex-1"><span className="block text-sm font-semibold tracking-tight text-zinc-900">Remetente</span><span className="block truncate text-xs text-zinc-500">{[senderName, [senderPostal, senderCity].filter(Boolean).join(" ")].filter(Boolean).join(" · ") || "Preencha os dados de expedição"}</span></span>
        <ChevronDown aria-hidden size={18} className="shrink-0 text-zinc-400 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
      </summary>
      <div className="space-y-3 border-t border-zinc-100 p-4">
      <p className="text-xs text-zinc-500">Local de expedição deste envio.</p>
      <FormField compact name="senderName" label="Nome / empresa" autoComplete="organization" />
      <div className="grid gap-3 sm:grid-cols-2"><div className="relative"><FormField compact name="senderPostal" label="Código postal" placeholder="0000-000" onValueChange={senderLookup.lookup} /><PostalPrefillButton lookup={senderLookup} postal={senderPostal} /></div><div className="min-w-0 space-y-2"><FormField compact name="senderCity" label="Localidade" />{senderLookup.info && <PostalAddressSuggestions only="city" info={senderLookup.info} onCity={value => form.setValue("senderCity", value, { shouldValidate: true })} onStreet={() => {}} />}</div></div>
      <PostalPrefillStatus lookup={senderLookup} />
      <div className="grid gap-2 sm:grid-cols-3"><div className="min-w-0 space-y-2 sm:col-span-2"><FormField compact name="senderAddress" label="Morada e número da porta" autoComplete="street-address" />{senderLookup.info && <PostalAddressSuggestions only="street" info={senderLookup.info} onCity={() => {}} onStreet={value => form.setValue("senderAddress", value)} />}</div><FormField compact name="senderPhone" label="Telefone / telemóvel" type="tel" autoComplete="tel" /></div>
      </div>
    </details>
    <FormSection dense title="Destinatário" icon={<MapPin size={16} />}>
      <div className="grid items-end gap-2 sm:grid-cols-2"><div className="relative" onFocus={() => setNameFocused(true)}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setNameFocused(false) }}><FormField compact name="recipientName" label="Nome / empresa" autoComplete="off" onValueChange={value => { if (value.trim().length >= 2) setNameTyped(true) }} />
        {!agendaOpen && suggestions.length > 0 && <ul aria-label="Sugestões da agenda" className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-lg border border-zinc-200 bg-white shadow-lg">
          {suggestions.map(row => <li key={row.id}><button type="button" onMouseDown={event => event.preventDefault()} onClick={() => { chooseRecipient(row); setNameFocused(false) }} className="block w-full px-3 py-2 text-left hover:bg-zinc-50 focus-visible:bg-zinc-50 focus-visible:outline-none">
            <span className="block truncate text-sm font-medium text-zinc-900">{row.name}</span>
            <span className="block truncate text-xs text-zinc-500">{[row.address, [row.postal_code, row.city].filter(Boolean).join(" "), row.country].filter(Boolean).join(" · ")}</span>
          </button></li>)}
        </ul>}</div><button type="button" className={`${secondaryButton} min-h-10 w-full px-3 py-2 text-xs sm:w-auto`} aria-expanded={agendaOpen} onClick={() => setAgendaOpen(value => !value)}><BookUser size={15} />Agenda de destinatários</button></div>
      {agendaOpen && <RecipientAgendaPicker recipients={agenda.recipients} loading={agenda.loading} error={agenda.error}
        allowedCountries={quote.countries.map(option => option.code)} onChoose={chooseRecipient} onClose={() => setAgendaOpen(false)} />}
      <div className="grid gap-2 sm:grid-cols-3"><label className="space-y-1 text-xs font-medium text-zinc-700">País
        <select {...form.register("recipientCountry")} value={country} aria-invalid={!!form.formState.errors.recipientCountry} className={`${inputClass.replace("py-2.5", "py-2")} min-h-11 text-xs sm:min-h-10 sm:text-sm`}
          onChange={event => { form.setValue("recipientCountry", event.target.value, { shouldDirty: true }); form.setValue("recipientPostal", ""); form.setValue("recipientCity", ""); form.setValue("serviceId", ""); form.setValue("islandTransportMode", ""); form.setValue("exportFields", {}); recipientLookup.reset() }}>
          <option value="">Selecionar país…</option>{quote.countries.map(option => <option key={option.code} value={option.code}>{option.name}</option>)}
        </select>{form.formState.errors.recipientCountry && <span role="alert" className="block text-xs text-red-700">{form.formState.errors.recipientCountry.message}</span>}
      </label><div className="relative"><FormField compact name="recipientPostal" label="Código postal" autoComplete="shipping postal-code" onValueChange={recipientLookup.lookup} /><PostalPrefillButton lookup={recipientLookup} postal={form.watch("recipientPostal")} country={country} /></div><div className="min-w-0 space-y-2"><FormField compact name="recipientCity" label="Localidade" autoComplete="shipping address-level2" />{recipientLookup.info && <PostalAddressSuggestions only="city" info={recipientLookup.info} onCity={value => form.setValue("recipientCity", value, { shouldValidate: true })} onStreet={() => {}} />}</div></div>
      <PostalPrefillStatus lookup={recipientLookup} />
      <div className="grid gap-2 sm:grid-cols-3"><div className="min-w-0 space-y-2 sm:col-span-2"><FormField compact name="recipientAddress" label="Morada e número da porta" autoComplete="shipping street-address" />{recipientLookup.info && <PostalAddressSuggestions only="street" info={recipientLookup.info} onCity={() => {}} onStreet={value => form.setValue("recipientAddress", value)} />}</div><FormField compact name="recipientPhone" label="Telefone / telemóvel" type="tel" autoComplete="shipping tel" /></div>
      <div className="grid items-end gap-2 sm:grid-cols-3"><div className="sm:col-span-2"><FormField compact name="recipientEmail" label="Email" type="email" autoComplete="shipping email" /></div>
      <div className="space-y-1"><label className="flex min-h-10 items-center gap-2 text-xs text-zinc-700"><input type="checkbox" {...form.register("saveToAgenda")} className="size-4 shrink-0 rounded border-zinc-300 accent-emerald-700" />Guardar na agenda</label><p className="text-[10px] leading-tight text-zinc-500">Indique pelo menos um contacto; alguns serviços exigem campos específicos.</p></div></div>
    </FormSection>
  </div>
}
