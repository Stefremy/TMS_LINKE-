const test = require("node:test")
const assert = require("node:assert/strict")
const { createLoader } = require("./helpers/load-typescript.cjs")
const { fakeSupabase } = require("./helpers/fake-supabase.cjs")

test("NOT-002 PUDO configuration uses key/value schema on whatsapp_communications_config", async () => {
  const tables = {
    whatsapp_communications_config: [
      {
        key: "pudo_notifications",
        value: {
          INITIAL_PARCEL: { notified: true, updatedAt: "2026-11-10T08:00:00Z" },
        },
      },
    ],
  }
  const db = fakeSupabase(tables)

  const load = createLoader({
    "@/lib/supabase/server": { createAdminClient: () => db.client },
  })
  const { loadPudoNotifiedMap, setPudoShipmentNotified } = load(
    "lib/services/communications/shipment-sources.ts"
  )

  // Reads pre-existing notification state using key: 'pudo_notifications' and .value
  const initial = await loadPudoNotifiedMap()
  assert.equal(initial.INITIAL_PARCEL.notified, true)

  // Query checked key='pudo_notifications'
  const readQuery = db.queries.find((q) => q.table === "whatsapp_communications_config")
  assert.ok(readQuery)
  assert.deepEqual(
    readQuery.filters.find((f) => f.field === "key"),
    { field: "key", value: "pudo_notifications", kind: "eq" }
  )

  // Write new notification state
  const updated = await setPudoShipmentNotified("DA123456789PT", true)
  assert.equal(updated["DA123456789PT"].notified, true)

  // Verify upsert wrote key: 'pudo_notifications' with jsonb value
  const write = db.writes.find(
    (w) => w.table === "whatsapp_communications_config" && w.kind === "upsert"
  )
  assert.ok(write, "Expected upsert on whatsapp_communications_config")
  assert.equal(write.value.key, "pudo_notifications")
  assert.equal(write.value.value["DA123456789PT"].notified, true)
  assert.equal(write.value.value.INITIAL_PARCEL.notified, true)
})

test("NOT-003 & PERF-002 fetchUnifiedShipmentsByCategory: failed_XXX statuses do not mark shipment as notified, and queries filter by tracking_number", async () => {
  const trackingNumber = "DA999888777PT"
  const tables = {
    shipments: [
      {
        id: "ship-1",
        tracking_number: trackingNumber,
        carrier_tracking_number: trackingNumber,
        status: "em_distribuicao",
        sender_name: "Remetente",
        recipient_name: "Destinatario",
        recipient_phone: "912345678",
        created_at: "2026-11-10T08:00:00Z",
        updated_at: "2026-11-10T10:00:00Z",
      },
    ],
    whatsapp_logs: [
      {
        id: "log-1",
        tracking_number: trackingNumber,
        direction: "outbound",
        status: "failed_400", // Meta rejected template
        template_name: "order_distribuicao",
        created_at: "2026-11-10T09:00:00Z",
      },
    ],
    whatsapp_communications_config: [],
  }
  const db = fakeSupabase(tables)

  const load = createLoader({
    "@/lib/supabase/server": { createAdminClient: () => db.client },
  })
  const { fetchUnifiedShipmentsByCategory } = load(
    "lib/services/communications/shipment-sources.ts"
  )

  const result = await fetchUnifiedShipmentsByCategory("em_distribuicao", {
    sourceMode: "tms_linke",
  })

  assert.equal(result.rows.length, 1)
  const item = result.rows[0]
  // NOT-003: failed_400 must NOT mark alreadyNotified as true
  assert.equal(item.alreadyNotified, false, "Failed Meta status (failed_400) must not count as already notified")

  // PERF-002: Query inspected tracking keys specifically via .in()
  const logQueries = db.queries.filter((q) => q.table === "whatsapp_logs")
  assert.ok(logQueries.length > 0, "Expected targeted query on whatsapp_logs")
  const inFilter = logQueries[0].filters.find((f) => f.field === "tracking_number" && f.kind === "in")
  assert.ok(inFilter, "Expected whatsapp_logs query to filter by tracking_number in chunk")
  assert.ok(inFilter.value.includes(trackingNumber))

  // Now simulate successful delivery log
  tables.whatsapp_logs.unshift({
    id: "log-2",
    tracking_number: trackingNumber,
    direction: "outbound",
    status: "accepted",
    template_name: "order_distribuicao",
    created_at: "2026-11-10T11:00:00Z",
  })

  const successResult = await fetchUnifiedShipmentsByCategory("em_distribuicao", {
    sourceMode: "tms_linke",
  })
  assert.equal(successResult.rows[0].alreadyNotified, true)
})

test("NOT-004 sendGenericTemplateMessage treats successful SMS fallback as delivered", async () => {
  const fetchMock = async (url) => {
    const urlStr = String(url)
    if (urlStr.includes("graph.facebook.com")) {
      // Simulate Meta failing with HTTP 400
      return new Response(JSON.stringify({ error: { message: "Template rejected" } }), { status: 400 })
    }
    if (urlStr.includes("rest.clicksend.com")) {
      // ClickSend SMS succeeds
      return new Response(
        JSON.stringify({
          http_code: 200,
          response_code: "SUCCESS",
          response_msg: "Messages queued for delivery.",
          data: {
            messages: [{ message_id: "sms-msg-123", status: "SUCCESS" }],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }
    throw new Error(`Unexpected fetch URL: ${urlStr}`)
  }

  const tables = {
    whatsapp_logs: [],
    whatsapp_communications_config: [],
  }
  const db = fakeSupabase(tables, null, { persistInserts: true })

  const load = createLoader({
    "@/lib/supabase/server": { createAdminClient: () => db.client },
    "@supabase/supabase-js": { createClient: () => db.client },
    fetch: fetchMock,
  })

  const { sendGenericTemplateMessage } = load("lib/services/communications/whatsapp-cloud.ts")

  const res = await sendGenericTemplateMessage({
    to: "912345678",
    templateName: "order_em_transporte",
    bodyVariables: ["Cliente", "Linke", "DA123456789PT"],
    config: {
      smsSendingEnabled: true,
      autoSmsFallbackEnabled: true,
      clicksendUsername: "test-user",
      clicksendApiKey: "test-key",
      whatsappAccessToken: "test-token",
      whatsappPhoneNumberId: "test-phone-id",
    },
  })

  assert.equal(res.ok, true, "Overall delivery must be true when SMS fallback succeeded")
  assert.equal(res.delivered, true)
  assert.equal(res.channelUsed, "sms")
  assert.equal(res.status, 200)
})

test("NOT-001 Dispatch lock prevents concurrent duplicate sends and avoids overwriting sent status with failed", async () => {
  // A chave de envio inclui a data de hoje em Lisboa; calculada como no código, para o teste não depender do dia em que corre.
  const dateKey = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
  const dispatchKey = `em_distribuicao|${dateKey}|DA555666777PT|351912345678`
  const tables = {
    whatsapp_dispatch_locks: [],
  }
  const db = fakeSupabase(tables, null, { persistInserts: true })

  // Simulate existing completed send
  tables.whatsapp_dispatch_locks.push({
    dispatch_key: dispatchKey,
    notification_type: "em_distribuicao",
    parcel_id: "DA555666777PT",
    recipient_phone: "351912345678",
    source_system: "tms_linke",
    status: "sent",
    run_date_key: dateKey,
    sent_at: `${dateKey}T10:00:00Z`,
    created_at: `${dateKey}T10:00:00Z`,
    updated_at: `${dateKey}T10:00:00Z`,
  })

  let sendAttempted = false
  const load = createLoader({
    "@/lib/supabase/server": { createAdminClient: () => db.client },
    "./shipment-sources": {
      async fetchUnifiedShipmentsForAutoNotification() {
        return {
          rows: [
            {
              parcelId: "DA555666777PT",
              providerTrackingCode: "DA555666777PT",
              recipient: "Ana",
              sender: "Loja",
              finalClientPhone: "912345678",
              service: "Expresso",
              sourceSystem: "tms_linke",
            },
          ],
          sourcesUsed: ["tms_linke"],
          countsBySource: { tms_linke: 1, legacy_tms: 0, combinedDeduped: 1 },
          warnings: [],
        }
      },
    },
    "./whatsapp-cloud": {
      normalizeRecipient: (p) => (p ? `351${p}` : ""),
      async sendGenericTemplateMessage() {
        sendAttempted = true
        return { ok: true, delivered: true, channelUsed: "whatsapp", status: 200 }
      },
    },
    "./config": {
      async loadCommunicationsConfig() {
        return {
          autoNotificationEmDistribuicaoEnabled: true,
          whatsappAccessToken: "token",
          whatsappPhoneNumberId: "phone",
        }
      },
    },
  })

  const { runAutoNotificationByType } = load("lib/services/communications/auto-notifier.ts")

  const res = await runAutoNotificationByType({
    type: "em_distribuicao",
  })

  assert.equal(sendAttempted, false, "Must not attempt send if dispatch_key is already marked sent")
  assert.equal(res.sent, 0)
  assert.equal(res.skippedAlreadySent, 1)
})

test("PUDO auto-notification sends order_pick_no_ctt once per parcel and skips parcels already notified by hand", async () => {
  const db = fakeSupabase({ whatsapp_dispatch_locks: [] }, null, { persistInserts: true })
  const sends = []
  const marked = []
  const row = (code) => ({ parcelId: code, providerTrackingCode: code, recipient: "Marisa", sender: "Atelier", finalClientPhone: "914807639", service: "Expresso", sourceSystem: "tms_linke", pickupPoint: "Ponto CTT Monte da Caparica I" })
  const sources = createLoader({ "@/lib/supabase/server": { createAdminClient: () => db.client } })("lib/services/communications/shipment-sources.ts")
  const load = createLoader({
    "@/lib/supabase/server": { createAdminClient: () => db.client },
    "./shipment-sources": {
      async fetchNativePudoArrivals() { return { rows: [row("EQ429092361PT"), row("EQ000000000PT")] } },
      async fetchUnifiedShipmentsForAutoNotification() { throw new Error("PUDO must not use the broad list") },
      async loadPudoNotifiedMap() { return { EQ000000000PT: { notified: true, updatedAt: "x" } } },
      async setPudoShipmentNotified(key, value) { marked.push([key, value]) },
      pudoTemplateVariables: (...args) => sources.pudoTemplateVariables(...args),
      isPudoPickupPoint: (...args) => sources.isPudoPickupPoint(...args),
      pudoAlreadyNotified: (...args) => sources.pudoAlreadyNotified(...args),
      async loadPudoMessagesSent() { return {} },
    },
    "./whatsapp-cloud": {
      normalizeRecipient: (p) => (p ? `351${p}` : ""),
      async sendGenericTemplateMessage(input) { sends.push(input); return { ok: true, status: 200 } },
    },
    "./config": { async loadCommunicationsConfig() { return { autoPudoTemplate: "order_pick_no_ctt", autoPudoLanguage: "en_US", autoPudoMaxSendsPerRun: 50 } } },
  })
  const { runAutoNotificationByType } = load("lib/services/communications/auto-notifier.ts")

  const first = await runAutoNotificationByType({ type: "pudo" })
  assert.equal(first.sent, 1)
  assert.equal(first.skippedAlreadySent, 1)
  assert.equal(sends[0].templateName, "order_pick_no_ctt")
  assert.equal(sends[0].languageCode, "en_US")
  assert.deepEqual(sends[0].bodyVariables, ["Marisa", "EQ429092361PT", "Ponto CTT Monte da Caparica I", "."])
  assert.deepEqual(marked, [["EQ429092361PT", true]])

  const second = await runAutoNotificationByType({ type: "pudo" })
  assert.equal(second.sent, 0, "a parcel is notified once, not once a day")
  assert.equal(sends.length, 1)
})

test("instant PUDO: only the arrived shipment, only when enabled and in daytime hours", async () => {
  const db = fakeSupabase({ whatsapp_dispatch_locks: [] }, null, { persistInserts: true })
  const sends = []
  let enabled = true
  const row = (id, code) => ({ shipmentId: id, parcelId: code, providerTrackingCode: code, recipient: "Ana", sender: "Loja", finalClientPhone: "912345678", service: "Expresso", sourceSystem: "tms_linke", pickupPoint: "Ponto CTT Braga" })
  const { notifyPudoArrivalNow } = createLoader({
    "@/lib/supabase/server": { createAdminClient: () => db.client },
    "./shipment-sources": {
      async fetchNativePudoArrivals() { return { rows: [row("s1", "EQ1PT"), row("s2", "EQ2PT")] } },
      async fetchUnifiedShipmentsForAutoNotification() { throw new Error("not used") },
      async loadPudoNotifiedMap() { return {} },
      async setPudoShipmentNotified() {},
      pudoTemplateVariables: (_t, name, code, point) => [name, code, point, "."],
      isPudoPickupPoint: (point) => /Ponto CTT/.test(point || ""),
      pudoAlreadyNotified: (mark) => Boolean(mark?.notified),
      async loadPudoMessagesSent() { return {} },
    },
    "./whatsapp-cloud": { normalizeRecipient: (p) => `351${p}`, async sendGenericTemplateMessage(input) { sends.push(input); return { ok: true, status: 200 } } },
    "./config": { async loadCommunicationsConfig() { return { autoPudoEnabled: enabled, autoPudoTemplate: "order_pick_no_ctt", autoPudoLanguage: "en_US", autoPudoMaxSendsPerRun: 50 } } },
  })("lib/services/communications/auto-notifier.ts")
  const lisbon = (h) => new Date(`2026-12-10T${String(h).padStart(2, "0")}:30:00Z`) // December: Lisbon = UTC

  const res = await notifyPudoArrivalNow("s2", lisbon(14))
  assert.equal(res.sent, 1)
  assert.deepEqual(sends.map((s) => s.bodyVariables[1]), ["EQ2PT"], "only the shipment that just arrived")
  assert.equal((await notifyPudoArrivalNow("s2", lisbon(15))).sent, 0, "never twice for the same parcel")
  assert.deepEqual(await notifyPudoArrivalNow("s1", lisbon(22)), { skipped: "outside_hours" })
  assert.deepEqual(await notifyPudoArrivalNow("s1", lisbon(7)), { skipped: "outside_hours" })
  enabled = false
  assert.deepEqual(await notifyPudoArrivalNow("s1", lisbon(14)), { skipped: "disabled" })
  assert.equal(sends.length, 1)
})

test("only real pickup places count as PUDO; operations centres and unknown places do not", () => {
  const { isPudoPickupPoint, pudoPointFromDescription } = createLoader({ "@/lib/supabase/server": {} })("lib/services/communications/shipment-sources.ts")
  for (const yes of ["Ponto CTT Cabreiros", "Loja CTT Viseu", "Loja CTT Calçadas (Barcelos)", "Cacifo Locky Loja CTT Vagos", "Cacifo Locky Estação Metro Alameda", "PONTO CTT ARCA D´ÁGUA (PORTO)"])
    assert.equal(isPudoPickupPoint(yes), true, yes)
  for (const no of ["Centro Operacional de Lisboa", "C.O. PALMELA", "(CO) C.O. PALMELA", "(CO) PALMELA", "CO PALMELA", "C.O PALMELA", "(CO) Loja CTT Palmela", "C. O. Maia", "Centro de Distribuição Postal Braga", "Centro Operacional Loja CTT", "Plataforma Logística Lisboa", "Rede CTT", "", undefined])
    assert.equal(isPudoPickupPoint(no), false, String(no))
  assert.equal(pudoPointFromDescription("Chegada à Estação de Depósito (Loja CTT Calçadas (Barcelos))"), "Loja CTT Calçadas (Barcelos)")
  assert.equal(pudoPointFromDescription("Chegada à Estação de Depósito (Ponto CTT Cabreiros)"), "Ponto CTT Cabreiros")
  assert.equal(pudoPointFromDescription("Evento sem local"), undefined)
})

test("an EMW at an operations centre never sends the PUDO message", async () => {
  const db = fakeSupabase({ whatsapp_dispatch_locks: [] }, null, { persistInserts: true })
  const sends = []
  const sources = createLoader({ "@/lib/supabase/server": { createAdminClient: () => db.client } })("lib/services/communications/shipment-sources.ts")
  const row = (code, point) => ({ shipmentId: code, parcelId: code, providerTrackingCode: code, recipient: "Ana", sender: "Loja", finalClientPhone: "912345678", service: "Expresso", sourceSystem: "tms_linke", pickupPoint: point })
  const { runAutoNotificationByType } = createLoader({
    "@/lib/supabase/server": { createAdminClient: () => db.client },
    "./shipment-sources": { ...sources,
      async fetchNativePudoArrivals() { return { rows: [row("EQ1PT", "Centro Operacional de Lisboa"), row("EQ2PT", undefined), row("EQ3PT", "Loja CTT Viseu")] } },
      async loadPudoNotifiedMap() { return {} }, async setPudoShipmentNotified() {} },
    "./whatsapp-cloud": { normalizeRecipient: (p) => `351${p}`, async sendGenericTemplateMessage(input) { sends.push(input); return { ok: true, status: 200 } } },
    "./config": { async loadCommunicationsConfig() { return { autoPudoTemplate: "order_pick_no_ctt", autoPudoLanguage: "en_US", autoPudoMaxSendsPerRun: 50 } } },
  })("lib/services/communications/auto-notifier.ts")
  const res = await runAutoNotificationByType({ type: "pudo" })
  assert.equal(res.skippedNotPickupPoint, 2)
  assert.deepEqual(sends.map((s) => s.bodyVariables[1]), ["EQ3PT"])
})

test("PUDO is sent once per arrival: a new arrival after leaving the point (or a later manual mark) is handled", async () => {
  const db = fakeSupabase({ whatsapp_dispatch_locks: [] }, null, { persistInserts: true })
  const sends = []
  let marks = {}
  let arrival = "2026-12-10T10:00:00+00:00"
  const sources = createLoader({ "@/lib/supabase/server": { createAdminClient: () => db.client } })("lib/services/communications/shipment-sources.ts")
  const { runAutoNotificationByType } = createLoader({
    "@/lib/supabase/server": { createAdminClient: () => db.client },
    "./shipment-sources": { ...sources,
      async fetchNativePudoArrivals() { return { rows: [{ shipmentId: "s1", parcelId: "EQ1PT", providerTrackingCode: "EQ1PT", recipient: "Ana", sender: "Loja", finalClientPhone: "912345678", service: "Expresso", sourceSystem: "tms_linke", pickupPoint: "Ponto CTT Braga", pudoArrivalAt: arrival }] } },
      async loadPudoNotifiedMap() { return marks },
      async setPudoShipmentNotified(key) { marks = { ...marks, [key]: { notified: true, updatedAt: new Date().toISOString() } } } },
    "./whatsapp-cloud": { normalizeRecipient: (p) => `351${p}`, async sendGenericTemplateMessage(input) { sends.push(input); return { ok: true, status: 200 } } },
    "./config": { async loadCommunicationsConfig() { return { autoPudoTemplate: "order_pick_no_ctt", autoPudoLanguage: "en_US", autoPudoMaxSendsPerRun: 50 } } },
  })("lib/services/communications/auto-notifier.ts")
  const run = () => runAutoNotificationByType({ type: "pudo" })

  assert.equal((await run()).sent, 1, "first arrival")
  assert.equal((await run()).sent, 0, "same arrival read again")
  arrival = new Date(Date.now() + 60_000).toISOString() // left the point and arrived again
  assert.equal((await run()).sent, 1, "new arrival is notified again")
  assert.equal((await run()).sent, 0)
  assert.equal(sends.length, 2)

  const { pudoAlreadyNotified } = sources
  assert.equal(pudoAlreadyNotified({ notified: true, updatedAt: "2026-12-10T12:00:00Z" }, "2026-12-10T10:00:00Z"), true, "manual notice after the arrival")
  assert.equal(pudoAlreadyNotified({ notified: true, updatedAt: "2026-12-09T12:00:00Z" }, "2026-12-10T10:00:00Z"), false, "arrived again after the manual notice")
  assert.equal(pudoAlreadyNotified(undefined, "2026-12-10T10:00:00Z"), false)
  assert.equal(pudoAlreadyNotified({ notified: true, updatedAt: "2026-12-09T12:00:00Z" }, undefined), true, "unknown arrival time: keep the manual mark")
})

test("a PUDO message already in the WhatsApp log (sent by hand, table not ticked) is never sent again; a failed one is retried", async () => {
  const db = fakeSupabase({ whatsapp_dispatch_locks: [], whatsapp_logs: [
    { tracking_number: "EQ1PT", template_name: "order_pick_no_ctt", status: "read", created_at: "2026-12-09T20:25:00Z", source_system: "manual" },
    { tracking_number: "EQ2PT", template_name: "order_pick_no_ctt", status: "failed", created_at: "2026-12-09T20:25:00Z", source_system: "manual" },
    { tracking_number: "EQ3PT", template_name: "order_pick_no_ctt", status: "delivered", created_at: "2026-12-01T10:00:00Z", source_system: "manual" },
  ] }, null, { persistInserts: true })
  const sends = []
  const sources = createLoader({ "@/lib/supabase/server": { createAdminClient: () => db.client } })("lib/services/communications/shipment-sources.ts")
  const row = (code) => ({ shipmentId: code, parcelId: `LTK-${code}`, providerTrackingCode: code, recipient: "Ana", sender: "Loja", finalClientPhone: "912345678", service: "Expresso", sourceSystem: "tms_linke", pickupPoint: "Ponto CTT Braga", pudoArrivalAt: "2026-12-09T11:00:00Z" })
  const { runAutoNotificationByType } = createLoader({
    "@/lib/supabase/server": { createAdminClient: () => db.client },
    "./shipment-sources": { ...sources,
      async fetchNativePudoArrivals() { return { rows: [row("EQ1PT"), row("EQ2PT"), row("EQ3PT")] } },
      async loadPudoNotifiedMap() { return {} }, async setPudoShipmentNotified() {} },
    "./whatsapp-cloud": { normalizeRecipient: (p) => `351${p}`, async sendGenericTemplateMessage(input) { sends.push(input); return { ok: true, status: 200 } } },
    "./config": { async loadCommunicationsConfig() { return { autoPudoTemplate: "order_pick_no_ctt", autoPudoLanguage: "en_US", autoPudoMaxSendsPerRun: 50 } } },
  })("lib/services/communications/auto-notifier.ts")
  const res = await runAutoNotificationByType({ type: "pudo" })
  // EQ1: notified by hand after this arrival. EQ2: the manual try failed. EQ3: notified for an older arrival.
  assert.deepEqual(sends.map((s) => s.bodyVariables[1]).sort(), ["EQ2PT", "EQ3PT"])
  assert.equal(res.skippedAlreadySent, 1)
})

test("PUDO pickup point comes from the latest EMW tracking event", async () => {
  const db = fakeSupabase({ tracking_events: [
    { shipment_id: "s1", event_code: "EMW", description: "Chegada à Estação de Depósito (Ponto CTT Antigo)", timestamp: "2026-12-08T10:00:00Z" },
    { shipment_id: "s1", event_code: "EMW", description: "Chegada à Estação de Depósito (Ponto CTT Monte da Caparica I)", timestamp: "2026-12-09T11:17:38Z" },
    { shipment_id: "s1", event_code: "EMZ", description: "Em Distribuição (C.O. PALMELA)", timestamp: "2026-12-10T09:00:00Z" },
  ] })
  const { loadPudoPointNames, pudoTemplateVariables } = createLoader({ "@/lib/supabase/server": { createAdminClient: () => db.client } })("lib/services/communications/shipment-sources.ts")
  const points = await loadPudoPointNames(["s1", "s2"])
  assert.equal(points.get("s1"), "Ponto CTT Monte da Caparica I")
  assert.equal(points.has("s2"), false)
  assert.deepEqual(pudoTemplateVariables("order_pick_up_1", "Ana", "EQ1PT", undefined), ["Ana", "EQ1PT", "Ponto CTT"])
})
