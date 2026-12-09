import assert from "node:assert/strict"
import { SignJWT } from "jose"
import { taskKeyForItem } from "@/lib/trip-tasks"
import type { UserDayItem } from "@/types/itinerary"
import { applyMcpAffiliateGate } from "./affiliate-gate"
import { getTripOutput, getTripText, type GetTripResult } from "./get-trip"
import { listTripSourcesOutput, listTripSourcesResult } from "./list-trip-sources"
import { listTripsContent, listTripsOutput, listTripsResult, type McpTripRow } from "./list-trips"
import { MCP_GET_TRIP_TEXT_NOTICE, MCP_MODEL_TEXT_MAX, MCP_MODEL_TEXT_NOTICE } from "./model-text"
import { collectJsonSchemaPropertyKeys, jsonSchemaOf, MCP_PRIVACY_TOOLS } from "./privacy-inventory"
import { MCP_TRIP_UNAVAILABLE } from "./result"
import { reviewTripOutput, reviewTripText, type ReviewTripResult } from "./review-trip"
import {
  SEARCH_QUOTE_MAX,
  searchSourcesOutput,
  searchSourcesText,
  type SearchHit,
} from "./search-sources"
import {
  searchSourcesToolOutput,
  searchSourcesToolText,
  type SearchSuggestion,
} from "./search-layers"

const AFFILIATE = "https://www.getyourguide.com/escocia-no-sale"
const NOTES = "localizador secreto"
const TRAVELER_NOTES = "notas de perfil que no salen"
const ACTIVE_ID = "11111111-1111-4111-8111-111111111111"
const OTHER_ID = "22222222-2222-4222-8222-222222222222"
const QUOTE = "El Castillo de Edimburgo abre al amanecer."

function urlsIn(text: string): string[] {
  return text.match(/https?:\/\/[^\s<>)»"]+/g) ?? []
}

function assertUrlsWithin(text: string, structured: unknown): void {
  const blob = JSON.stringify(structured)
  for (const url of urlsIn(text)) assert.ok(blob.includes(url), url)
}

/** Cada «cita» del texto está en el resultado o es un valor de un campo declarado (nombre, consulta). */
function assertQuotesWithin(text: string, structured: unknown, extras: readonly string[] = []): void {
  const blob = JSON.stringify(structured)
  for (const match of text.matchAll(/«([^»]*)»/g)) {
    const quoted = match[1] ?? ""
    if (!quoted) continue
    assert.ok(blob.includes(quoted) || extras.includes(quoted), quoted.slice(0, 80))
  }
}

function quoteOf(day: number, item: number): string {
  return `Cita ${day}-${item} del artículo.`.padEnd(SEARCH_QUOTE_MAX, "x").slice(0, SEARCH_QUOTE_MAX)
}

function scotlandDetail(quoteLength = SEARCH_QUOTE_MAX): GetTripResult {
  const days = []
  const tasks: Extract<GetTripResult, { mode: "detail" }>["tasks"] = {}
  for (let day = 1; day <= 7; day++) {
    const items = []
    for (let item = 1; item <= 12; item++) {
      const quote = quoteOf(day, item).slice(0, quoteLength).padEnd(quoteLength, "x")
      const mapped = {
        id: `item-${day}-${item}`,
        type: "activity" as const,
        name: `Lugar ${day}-${item}`,
        detail: "Detalle del lugar",
        sourceAuthor: "Ana",
        sourceTitle: "Guía de Escocia",
        sourceUrl: `https://blog.example/escocia/${day}-${item}`,
        quote,
        affiliateUrl: AFFILIATE,
        region: "Edimburgo",
        spanDays: null,
        route: {
          from: { label: "Edimburgo", kind: "city" as const },
          to: { label: "Glasgow", kind: "city" as const },
          mode: "train",
          leg: null,
        },
      }
      items.push(mapped)
      const key = taskKeyForItem({
        id: mapped.id,
        type: mapped.type,
        name: mapped.name,
        route: mapped.route as unknown as UserDayItem["route"],
      })
      tasks[key] = { status: "booked", cost: 42, notes: NOTES }
    }
    days.push({ index: day, label: "Edimburgo", items })
  }
  return {
    mode: "detail",
    id: ACTIVE_ID,
    name: "Escocia en Navidades",
    archived: false,
    startDate: "2026-12-28",
    endDate: "2027-01-09",
    numDays: 13,
    countries: ["GB"],
    expectations: "Navidad en las Highlands",
    sourceIds: ["src-1"],
    wanderplannerUrl: `https://wanderplanner.ai/trips/${ACTIVE_ID}?tab=itinerary`,
    numTravelers: 2,
    currency: "EUR",
    origin: { label: "Madrid", countryCode: "ES" },
    budget: { total: 2000, byCategory: { accommodation: 800 } },
    basics: [],
    extraTasks: [],
    dismissedCountryTasks: [],
    taskCounts: { pending: 0, booked: 84, paid: 0, notNeeded: 0 },
    requestedDays: [1, 2, 3, 4, 5, 6, 7],
    days,
    tasks,
  }
}

function scotlandReview(): ReviewTripResult {
  const evidence = Array.from({ length: 15 }, (_, index) => {
    const n = index + 1
    const hit: SearchHit = {
      kind: "item",
      name: `Sitio ${n}`,
      type: "activity",
      days: [n],
      consolidated: true,
      sourceId: "src-1",
      sourceAuthor: "Ana",
      sourceTitle: "Guía de Escocia",
      sourceUrl: `https://blog.example/escocia/cita-${n}`,
      wanderplannerUrl: null,
      affiliateUrl: AFFILIATE,
      quote: `Cita del artículo ${n}.`.padEnd(SEARCH_QUOTE_MAX, "y").slice(0, SEARCH_QUOTE_MAX),
    }
    return hit
  })
  return {
    name: "Escocia en Navidades",
    wanderplannerUrl: `https://wanderplanner.ai/trips/${ACTIVE_ID}?tab=itinerary`,
    checks: [
      {
        id: "empty_days",
        severity: "ok",
        days: [],
        summary: "Todos los días tienen ítems o ecos de estancia.",
      },
      {
        id: "unconsolidated_items",
        severity: "info",
        days: [],
        summary: "99 recomendaciones de las fuentes no están en el plan.",
        items: Array.from({ length: 20 }, (_, index) => ({
          name: `Recomendación ${index + 1}`,
          type: "activity",
          sourceAuthor: "Ana",
        })),
        shown: 20,
        total: 99,
      },
      {
        id: "stay_coverage",
        severity: "warning",
        days: [4],
        summary: "Noches sin alojamiento: día 4.",
      },
      {
        id: "budget_coverage",
        severity: "info",
        days: [],
        summary: "Precio en 9 de 33 gestiones · 24 sin valorar.",
        coverage: { priced: 9, total: 33 },
        unpriced: Array.from({ length: 12 }, (_, index) => `Gasto ${index + 1}`),
      },
      {
        id: "missing_legs",
        severity: "warning",
        days: [],
        summary: "Faltan los tramos de ida y vuelta.",
      },
    ],
    evidence,
  }
}

function assertNoAffiliate(text: string): void {
  assert.equal(text.includes(AFFILIATE), false)
  assert.equal(text.includes("getyourguide"), false)
}

async function main() {
  {
    const summary = getTripText({
      ...scotlandDetail(),
      mode: "summary",
      days: [
        { index: 1, label: "Llegada", itemCount: 3, itemNames: ["Castillo de Edimburgo", "Hotel"] },
        { index: 2, label: "", itemCount: 0, itemNames: [] },
      ],
    })
    assert.match(summary, /Día 1 · Llegada: Castillo de Edimburgo, Hotel \(\+1 más\)/)
    assert.match(summary, /Día 2 · sin ítems/)
    assert.match(summary, /Pasa days/)
    getTripOutput.parse({
      ...scotlandDetail(),
      mode: "summary",
      days: [{ index: 1, label: "Llegada", itemCount: 1, itemNames: ["Castillo de Edimburgo"] }],
    })
  }

  const detail = applyMcpAffiliateGate(scotlandDetail(), false)
  getTripOutput.parse(detail)
  const detailText = getTripText(detail)
  assert.match(detailText, /\[activity\] Lugar 2-3 — Detalle del lugar · Edimburgo/)
  assert.match(detailText, /Edimburgo → Glasgow \(train\)/)
  assert.match(detailText, /Reservado · 42 EUR/)
  assert.match(detailText, /Fuente: Ana, «Guía de Escocia» <https:\/\/blog\.example\/escocia\/2-3> — «/)
  assert.ok(detailText.includes(quoteOf(2, 3)))
  assert.equal(detailText.includes(NOTES), false)
  assertNoAffiliate(detailText)
  assert.equal(detailText.includes(MCP_GET_TRIP_TEXT_NOTICE), false)
  assertUrlsWithin(detailText, detail)
  assertQuotesWithin(detailText, detail)

  const openAffiliate = getTripText(applyMcpAffiliateGate(scotlandDetail(), true))
  assert.match(openAffiliate, /Reserva: <https:\/\/www\.getyourguide\.com\/escocia-no-sale>/)
  assert.doesNotMatch(openAffiliate, /Fuente:.*getyourguide/)

  const review = applyMcpAffiliateGate(scotlandReview(), false)
  reviewTripOutput.parse(review)
  const reviewText = reviewTripText(review, {
    expectations: "Navidad en las Highlands",
    sourceCount: 2,
  })
  assert.match(reviewText, /Expectativas: Navidad en las Highlands/)
  assert.match(reviewText, /99 recomendaciones/)
  assert.match(reviewText, /Recomendación 1 \(activity\) · Ana/)
  assert.match(reviewText, /y 79 más/)
  assert.match(reviewText, /Sin valorar: Gasto 1/)
  assert.match(reviewText, /Sitio 1 \(día 1\) — Ana, «Guía de Escocia» <https:\/\/blog\.example\/escocia\/cita-1>: «/)
  assert.ok(reviewText.includes(review.evidence[0]?.quote ?? "falta la cita"))
  assert.doesNotMatch(reviewText, /Todos los días tienen ítems/)
  assertNoAffiliate(reviewText)
  assert.equal(reviewText.includes(MCP_MODEL_TEXT_NOTICE), false)
  assertUrlsWithin(reviewText, review)
  assertQuotesWithin(reviewText, review)
  assert.match(reviewText, /Navidad en las Highlands/)

  const declared = new Set(
    MCP_PRIVACY_TOOLS.flatMap((tool) => collectJsonSchemaPropertyKeys(jsonSchemaOf(tool.schema))),
  )
  for (const field of ["name", "expectations", "quote", "sourceTitle", "sourceUrl", "spanDays", "leg"]) {
    assert.ok(declared.has(field), field)
  }
  assert.equal(declared.has("travelerNotes"), false)

  assert.ok(detailText.length <= MCP_MODEL_TEXT_MAX)
  assert.ok(reviewText.length <= MCP_MODEL_TEXT_MAX)

  const oversized = getTripText(applyMcpAffiliateGate(scotlandDetail(2_000), false))
  assert.ok(oversized.length <= MCP_MODEL_TEXT_MAX)
  assert.match(oversized, /pide menos días/)
  assert.ok(oversized.includes("«Guía de Escocia»"))
  assert.match(oversized, /Lugar 1-1/)
  assert.match(oversized, /Lugar 7-12/)
  assert.equal(oversized.includes(NOTES), false)
  assertNoAffiliate(oversized)
  const visibleQuote = /«(Cita 1-1[^»]*)»/.exec(oversized)?.[1] ?? ""
  assert.ok(visibleQuote.length > 0)
  assert.ok(quoteOf(1, 1).padEnd(2_000, "x").startsWith(visibleQuote))

  const hit: SearchHit = {
    kind: "item",
    name: "Castillo de Edimburgo",
    type: "activity",
    days: [2],
    consolidated: true,
    sourceId: "src-1",
    sourceAuthor: "Ana",
    sourceTitle: "Guía de Escocia",
    sourceUrl: "https://blog.example/escocia",
    wanderplannerUrl: `https://wanderplanner.ai/trips/${ACTIVE_ID}?tab=activities`,
    affiliateUrl: AFFILIATE,
    quote: QUOTE,
  }
  const searchText = searchSourcesText("castillo", [hit], 1, "Escocia")
  assert.match(searchText, /Castillo de Edimburgo/)
  assert.match(searchText, /día 2/)
  assert.match(searchText, /<https:\/\/blog\.example\/escocia>/)
  assert.ok(searchText.includes(QUOTE))
  assert.match(searchText, /«Escocia»/)
  assertNoAffiliate(searchText)
  assert.equal(searchText.includes(TRAVELER_NOTES), false)
  assertUrlsWithin(searchText, { results: [applyMcpAffiliateGate(hit, false)] })
  assertQuotesWithin(searchText, { results: [hit] }, ["castillo", "Escocia"])
  searchSourcesOutput.parse({ results: [hit] })

  const suggestion: SearchSuggestion = {
    url: "https://blog.example/web",
    title: "Escocia en diez días",
    host: "blog.example",
    origin: "web",
    destination: "Escocia",
    totalDays: 10,
  }
  const webText = searchSourcesToolText("castillo", "web", [], [suggestion], 1, "Escocia")
  assert.match(webText, /<https:\/\/blog\.example\/web>/)
  assert.equal(webText.includes(TRAVELER_NOTES), false)
  searchSourcesToolOutput.parse({
    layer: "web",
    results: [],
    suggestions: [suggestion],
    traveler: {
      travelerTypes: ["slow"],
      notes: TRAVELER_NOTES,
      favoriteDomains: ["blog.example"],
      expectations: null,
    },
  })
  assertUrlsWithin(webText, { suggestions: [suggestion] })

  const none = searchSourcesToolText("castillo", "none", [], [], 2, "Escocia")
  assert.match(none, /list_trips/)
  assert.match(none, /Escocia/)

  const longTitle = "Escocia, descubriendo las Highlands. De Edimburgo a isla Lewis."
  const crowded = Array.from({ length: 80 }, (_, index) => ({
    ...hit,
    name: `Sitio ${index + 1}`,
    sourceTitle: longTitle,
    quote: `Cita larga ${index}. ${"y".repeat(800)}`,
  }))
  const crowdedText = searchSourcesText("castillo", crowded, 1, "Escocia en Navidades")
  assert.ok(crowdedText.includes("«castillo»"))
  assert.ok(crowdedText.includes("«Escocia en Navidades»"))
  assert.ok(crowdedText.includes("Sitio 1"))
  assert.doesNotMatch(crowdedText, /y{800}/)
  assert.match(crowdedText, /\(recortado\)$/)
  assert.doesNotMatch(crowdedText, /pide menos días/)

  const titled = reviewTripText(
    {
      ...scotlandReview(),
      evidence: scotlandReview().evidence.map((item) => ({
        ...item,
        sourceTitle: longTitle,
        quote: `${item.quote}${"y".repeat(4_000)}`,
      })),
    },
    { sourceCount: 2 },
  )
  assert.ok(titled.includes(longTitle))
  assert.doesNotMatch(titled, /Highla»/)
  assert.match(titled, /\(recortado\)$/)
  assert.doesNotMatch(titled, /pide menos días/)

  const dropped = getTripText(scotlandDetail(), 900)
  assert.match(dropped, /faltan los días/)
  assert.match(dropped, /pídelos aparte/)
  for (const url of urlsIn(dropped)) assert.ok(dropped.includes(`<${url}>`), url)

  const sources = listTripSourcesResult(
    { id: ACTIVE_ID, source_ids: ["src-1"] },
    [
      {
        id: "src-1",
        url: "https://blog.example/escocia",
        author: "Ana",
        title: "Guía de Escocia",
        area: "Escocia",
        total_days: 13,
      },
    ],
  )
  listTripSourcesOutput.parse(sources.result)
  assert.match(sources.text, /Guía de Escocia/)
  assert.match(sources.text, /vía Ana/)
  assert.match(sources.text, /Escocia/)
  assert.match(sources.text, /13 días/)
  assert.match(sources.text, /<https:\/\/blog\.example\/escocia>/)
  assertUrlsWithin(sources.text, sources.result)

  const listed = listTripsResult([
    {
      id: ACTIVE_ID,
      name: "Escocia",
      archived: false,
      start_date: "2026-12-28",
      end_date: "2027-01-09",
      num_days: 13,
      countries: ["GB"],
    },
    {
      id: OTHER_ID,
      name: "Escocia",
      archived: true,
      start_date: null,
      end_date: null,
      num_days: 4,
      countries: ["GB"],
    },
  ] satisfies McpTripRow[])
  listTripsOutput.parse({ trips: listed.trips })
  const [json] = listTripsContent(listed)
  assert.deepEqual(JSON.parse(json), { trips: listed.trips })

  await assertWireChain()
  console.log("mcp-content-channel: ok")
}

async function assertWireChain(): Promise<void> {
  const secret = "content-channel-hs256-secret-value"
  const supabase = "https://supabase.example.test"
  const origin = "https://mcp.example.test"
  process.env.MCP_ENABLED = "true"
  process.env.MCP_RESOURCE_URL = origin
  process.env.NEXT_PUBLIC_SUPABASE_URL = supabase
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "public-fixture-key"
  process.env.MCP_JWT_HS256_SECRET = secret
  process.env.MCP_AFFILIATE_LINKS_ENABLED = "false"

  const castle = {
    id: "item-castle",
    sourceItemId: "si-castle",
    sourceId: "src-1",
    type: "activity",
    name: "Castillo de Edimburgo",
    detail: "Al amanecer",
    sourceAuthor: "Ana",
    region: "Edimburgo",
    affiliateUrl: AFFILIATE,
  }
  const active = {
    id: ACTIVE_ID,
    name: "Escocia en Navidades",
    archived: false,
    start_date: "2026-12-28",
    end_date: "2027-01-09",
    num_days: 13,
    countries: ["GB"],
    expectations: "Navidad en las Highlands",
    source_ids: ["src-1"],
    days: Array.from({ length: 13 }, (_, index) => ({
      id: `d${index + 1}`,
      label: index === 1 ? "Edimburgo" : "",
      items: index === 1 ? [castle] : [],
    })),
    basics: [],
    tasks: { "activity:castillo de edimburgo": { status: "booked", cost: 20, notes: NOTES } },
    extra_tasks: [],
    dismissed_country_tasks: [],
    num_travelers: 2,
    currency: "EUR",
    origin: { label: "Madrid", countryCode: "ES" },
    budget: null,
  }
  const archived = {
    ...active,
    id: OTHER_ID,
    archived: true,
    start_date: null,
    end_date: null,
    num_days: 4,
    days: [],
    source_ids: [],
  }
  const source = {
    id: "src-1",
    url: "https://blog.example/escocia",
    author: "Ana",
    title: "Guía de Escocia",
    area: "Escocia",
    total_days: 13,
    items: [
      {
        id: "si-castle",
        type: "activity",
        name: "Castillo de Edimburgo",
        affiliateUrl: AFFILIATE,
      },
    ],
    basics: [],
    article_html: `<p>${QUOTE} Conviene llegar pronto.</p>`,
  }

  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    assert.equal(url.origin, supabase)
    assert.equal(request.method, "GET")
    const table = url.pathname.split("/").pop()
    const idFilter = url.searchParams.get("id")
    const ids = !idFilter
      ? null
      : idFilter.startsWith("eq.")
        ? [idFilter.slice(3)]
        : idFilter.startsWith("in.(")
          ? idFilter.slice(4, -1).split(",").filter(Boolean)
          : []
    const objectMode = (request.headers.get("accept") ?? "").includes("vnd.pgrst.object")
    const one = (row: unknown) => (objectMode ? Response.json(row) : Response.json([row]))
    if (table === "trips") {
      if (!ids) return Response.json([active, archived])
      const row = [active, archived].find((trip) => ids.includes(trip.id))
      if (!row) return objectMode ? new Response(null, { status: 406 }) : Response.json([])
      return one(row)
    }
    if (table === "sources") {
      const select = url.searchParams.get("select") ?? ""
      if (select.includes("article_html")) return one({ article_html: source.article_html })
      const rows = ids ? [source].filter((row) => ids.includes(row.id)) : [source]
      return Response.json(rows)
    }
    return Response.json([])
  }

  const token = await new SignJWT({ client_id: "content-channel" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(`${supabase}/auth/v1`)
    .setSubject("33333333-3333-4333-8333-333333333333")
    .setAudience("authenticated")
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(secret))
  const { POST } = await import("../../app/mcp/route")

  let id = 0
  async function send(
    version: string,
    method: string,
    params: Record<string, unknown>,
    bearer: string | null = token,
  ) {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    }
    if (bearer) headers.authorization = `Bearer ${bearer}`
    if (method !== "initialize") headers["mcp-protocol-version"] = version
    if (version === "2026-07-28") {
      headers["mcp-method"] = method
      if (typeof params.name === "string") headers["mcp-name"] = params.name
      params = {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientInfo": { name: "content-channel", version: "1" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      }
    }
    const message = {
      jsonrpc: "2.0",
      ...(method.startsWith("notifications/") ? {} : { id: ++id }),
      method,
      params,
    }
    const response = await POST(
      new Request(`${origin}/mcp`, { method: "POST", headers, body: JSON.stringify(message) }),
    )
    const body = await response.text()
    assert.ok(response.status === 200 || response.status === 202, body.slice(0, 400))
    if (response.status === 202) return undefined
    const contentType = response.headers.get("content-type") ?? ""
    const frame = contentType.includes("text/event-stream")
      ? body
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => JSON.parse(line.slice(6)) as { id?: number; result?: ToolResult })
          .find((entry) => entry.id === message.id)
      : (JSON.parse(body) as { id?: number; result?: ToolResult })
    return frame?.result
  }

  for (const version of ["2025-11-25", "2026-07-28"]) {
    if (version === "2025-11-25") {
      const init = await send(version, "initialize", {
        protocolVersion: version,
        capabilities: {},
        clientInfo: { name: "content-channel", version: "1" },
      })
      assert.equal(init?.protocolVersion, version)
      await send(version, "notifications/initialized", {})
    }
    const listedTools = await send(version, "tools/list", {})
    const tools = listedTools?.tools ?? []
    const listTrips = tools.find((tool) => tool.name === "list_trips")
    assert.match(listTrips?.description ?? "", /tripId/)
    for (const name of [
      "get_trip",
      "get_trip_budget",
      "list_trip_sources",
      "search_sources",
      "review_trip",
      "get_country_tasks",
    ]) {
      const tool = tools.find((entry) => entry.name === name)
      assert.ok(tool?.inputSchema.required?.includes("tripId"), name)
      assert.equal(tool?.inputSchema.properties?.tripId?.format, "uuid", name)
    }

    const listed = await send(version, "tools/call", { name: "list_trips", arguments: {} })
    assert.equal(listed?.isError, undefined)
    const blocks = (listed?.content ?? []).map((block) => block.text)
    const parsed = JSON.parse(blocks[0] ?? "{}") as { trips: Array<{ id: string; startDate: string | null }> }
    assert.deepEqual(parsed, listed?.structuredContent)
    const tripId = parsed.trips.find((trip) => trip.startDate === "2026-12-28")?.id
    assert.equal(tripId, ACTIVE_ID)
    assert.equal(blocks[0]?.includes(OTHER_ID), true)

    const detail = await send(version, "tools/call", {
      name: "get_trip",
      arguments: { tripId, days: [2] },
    })
    const detailText = (detail?.content ?? []).map((block) => block.text).join("\n")
    assert.match(detailText, /Castillo de Edimburgo/)
    assert.match(detailText, /Al amanecer/)
    assert.match(detailText, /Edimburgo/)
    assert.ok(detailText.includes(QUOTE))
    assert.match(detailText, /<https:\/\/blog\.example\/escocia>/)
    assert.equal(detailText.includes(NOTES), false)
    assertNoAffiliate(detailText)
    assert.equal(detail?.structuredContent?.id, ACTIVE_ID)

    const review = await send(version, "tools/call", {
      name: "review_trip",
      arguments: { tripId },
    })
    const reviewText = (review?.content ?? []).map((block) => block.text).join("\n")
    assert.ok(reviewText.includes(QUOTE), reviewText)
    assertNoAffiliate(reviewText)

    const missing = await send(version, "tools/call", {
      name: "get_trip",
      arguments: { tripId: "99999999-9999-4999-8999-999999999999" },
    })
    const missingText = (missing?.content ?? []).map((block) => block.text).join("\n")
    assert.equal(missingText, MCP_TRIP_UNAVAILABLE)
    assert.equal(missingText.includes("Escocia"), false)
    assert.equal(missingText.includes(QUOTE), false)
    assert.equal(missing?.isError, true)
  }
}

type ToolResult = {
  protocolVersion?: string
  isError?: boolean
  content?: Array<{ type: string; text: string }>
  structuredContent?: { id?: string; trips?: unknown }
  tools?: Array<{
    name: string
    description?: string
    inputSchema: {
      required?: string[]
      properties?: { tripId?: { format?: string } }
    }
  }>
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
