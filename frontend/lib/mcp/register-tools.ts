import { z } from "zod"
import type { createMcpHandler } from "mcp-handler"
import { fetchArticleHtml } from "@/lib/db/trips-repo"
import { loadFavoriteReferences, loadProfile } from "@/lib/db/profile-repo"
import { isSourceSuggestEnabled, suggestSources } from "@/lib/source-suggest"
import { filterUnusedHits } from "@/lib/trip-source-suggestions"
import {
  COUNTRY_TASKS_FETCH_TIMEOUT_MS,
  fetchCountryTasksWithToken,
} from "@/lib/country-tasks"
import {
  asStringList,
  listTripsLoadFailure,
  loadAccessibleTrip,
  loadSourcesByIds,
  readLoadFailure,
  sourceRowsOrEmpty,
  tripLoadFailure,
} from "./trip-access"
import {
  listTripsContent,
  listTripsOutput,
  listTripsResult,
  MCP_TRIP_COLUMNS,
  type McpTripRow,
} from "./list-trips"
import {
  attachGetTripQuotes,
  getTripInput,
  getTripOutput,
  getTripText,
  mapGetTrip,
  MCP_GET_TRIP_COLUMNS,
  type McpGetTripRow,
} from "./get-trip"
import {
  listTripSourcesInput,
  listTripSourcesOutput,
  listTripSourcesResult,
  MCP_LIST_SOURCES_TRIP_COLUMNS,
  MCP_SOURCE_META_COLUMNS,
  type McpListSourcesTripRow,
  type McpSourceMetaRow,
} from "./list-trip-sources"
import {
  attachSearchQuotes,
  MCP_SEARCH_SOURCE_COLUMNS,
  MCP_SEARCH_SOURCES_TRIP_COLUMNS,
  searchSources,
  searchSourcesInput,
  type SearchSourceRow,
  type SearchTripRow,
} from "./search-sources"
import {
  needsSourceSuggest,
  rankSuggestionsByFavoriteHosts,
  resolveSearchLayer,
  SEARCH_SUGGEST_LIMIT,
  SEARCH_SUGGEST_TIMEOUT_MS,
  searchSourcesToolOutput,
  searchSourcesToolText,
  searchTravelerFrom,
  suggestQueryForSearch,
} from "./search-layers"
import {
  mapReviewTrip,
  MCP_REVIEW_TRIP_COLUMNS,
  reviewTripInput,
  reviewTripOutput,
  reviewTripText,
  type McpReviewTripRow,
} from "./review-trip"
import {
  getTripBudgetInput,
  getTripBudgetOutput,
  mapGetTripBudget,
  MCP_GET_TRIP_BUDGET_COLUMNS,
  type McpBudgetRow,
} from "./get-trip-budget"
import {
  countryCodesForMcpTrip,
  countryTasksFetchErrorText,
  countryTasksText,
  extraTaskIdsFromRow,
  getCountryTasksInput,
  getCountryTasksOutput,
  mapCountryTasks,
  MCP_COUNTRY_TASKS_SOURCE_COLUMNS,
  MCP_COUNTRY_TASKS_TRIP_COLUMNS,
  type McpCountryTasksSourceRow,
  type McpCountryTasksTripRow,
} from "./get-country-tasks"
import { MCP_INSTRUCTIONS } from "./instructions"
import { applyMcpAffiliateGate } from "./affiliate-gate"
import { mcpNoSession, mcpOk, mcpReadFailed, mcpTextError, tokenFromCtx, userIdFromCtx } from "./result"
import { createUserSupabase } from "./supabase"
import { MCP_WIDGET_MIME, MCP_WIDGET_URI, widgetResourceMeta, widgetToolMeta } from "./ui/resource"

type McpServer = Parameters<Parameters<typeof createMcpHandler>[0]>[0]

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
} as const

export { MCP_INSTRUCTIONS }

export function registerWanderplannerTools(server: McpServer): void {
  server.registerResource(
    "wanderplanner-widgets",
    MCP_WIDGET_URI,
    {
      mimeType: MCP_WIDGET_MIME,
      description: "Tarjeta de fuente, día, auditoría y presupuesto de WanderPlanner.",
      // También en el listado: no está claro si el host lee los metadatos del
      // widget de `resources/list` o de la lectura, así que van en los dos.
      _meta: widgetResourceMeta(),
    },
    async () => {
      const { MCP_WIDGET_HTML } = await import("./ui/widget-html")
      return {
        contents: [
          {
            uri: MCP_WIDGET_URI,
            mimeType: MCP_WIDGET_MIME,
            text: MCP_WIDGET_HTML,
            _meta: widgetResourceMeta(),
          },
        ],
      }
    },
  )

  server.registerTool(
    "list_trips",
    {
      title: "Listar viajes",
      description:
        "Lista los viajes del usuario en WanderPlanner (activos y archivados): nombre, fechas y número de días. trips[].id es el tripId que piden las demás tools.",
      inputSchema: z.object({}),
      outputSchema: listTripsOutput,
      annotations: READ_ONLY,
    },
    async (_args, ctx) => {
      const token = tokenFromCtx(ctx)
      if (!token) return mcpNoSession()
      const supabase = createUserSupabase(token)
      const { data, error, status } = await supabase
        .from("trips")
        .select(MCP_TRIP_COLUMNS)
        .order("archived", { ascending: true })
      if (error) return listTripsLoadFailure(status)
      const result = listTripsResult((data ?? []) as McpTripRow[])
      const payload = { trips: result.trips }
      return mcpOk(listTripsContent(result), payload)
    },
  )

  server.registerTool(
    "get_trip",
    {
      title: "Ver un viaje",
      description:
        "Plan del viaje: sin `days` devuelve un resumen (una línea por día). Con `days` (números 1-based, hasta 7) detalla ítems, rutas, el artículo de cada fuente (título, URL y cita) y enlaces de esas jornadas. Una sola llamada por pregunta: si preguntan por un día, pasa `days` en esa llamada y no hagas antes un resumen. No incluye coordenadas ni el texto de Compartir.",
      inputSchema: getTripInput,
      outputSchema: getTripOutput,
      annotations: READ_ONLY,
      _meta: widgetToolMeta(),
    },
    async (args, ctx) => {
      const token = tokenFromCtx(ctx)
      if (!token) return mcpNoSession()
      const { tripId, days } = args as z.infer<typeof getTripInput>
      const supabase = createUserSupabase(token)
      const loaded = await loadAccessibleTrip<McpGetTripRow>(
        supabase,
        tripId,
        MCP_GET_TRIP_COLUMNS,
      )
      if (!loaded.ok) return tripLoadFailure(loaded)
      let sources: McpSourceMetaRow[] = []
      const sourceIds = asStringList(loaded.row.source_ids)
      if ((days?.length ?? 0) > 0 && sourceIds.length > 0) {
        const loadedSources = await loadSourcesByIds<McpSourceMetaRow>(
          supabase,
          sourceIds,
          MCP_SOURCE_META_COLUMNS,
        )
        if (!loadedSources.ok) {
          if (loadedSources.reason === "unauthorized") return readLoadFailure(loadedSources)
          console.warn("[mcp] get_trip: no se pudieron leer las fuentes; el plan se entrega igual")
        }
        sources = sourceRowsOrEmpty(loadedSources)
      }
      const mapped = mapGetTrip(loaded.row, days, sources)
      let result = mapped.result
      if (result.mode === "detail" && mapped.quoteTargets.length > 0) {
        result = await attachGetTripQuotes(result, mapped.quoteTargets, (sourceId, signal) =>
          fetchArticleHtml(supabase, sourceId, signal),
        )
      }
      const gated = applyMcpAffiliateGate(result)
      return mcpOk(getTripText(gated), gated, widgetToolMeta())
    },
  )

  server.registerTool(
    "list_trip_sources",
    {
      title: "Listar fuentes del viaje",
      description:
        "Fuentes de inspiración del viaje: autor, título, área, días que declara el artículo y URL. Sin el HTML del artículo.",
      inputSchema: listTripSourcesInput,
      outputSchema: listTripSourcesOutput,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const token = tokenFromCtx(ctx)
      if (!token) return mcpNoSession()
      const { tripId } = args as z.infer<typeof listTripSourcesInput>
      const supabase = createUserSupabase(token)
      const loaded = await loadAccessibleTrip<McpListSourcesTripRow>(
        supabase,
        tripId,
        MCP_LIST_SOURCES_TRIP_COLUMNS,
      )
      if (!loaded.ok) return tripLoadFailure(loaded)
      const ids = asStringList(loaded.row.source_ids)
      const sources = await loadSourcesByIds<McpSourceMetaRow>(
        supabase,
        ids,
        MCP_SOURCE_META_COLUMNS,
      )
      if (!sources.ok) return readLoadFailure(sources)
      const mapped = listTripSourcesResult(loaded.row, sources.rows)
      return mcpOk(mapped.text, mapped.result)
    },
  )

  server.registerTool(
    "review_trip",
    {
      title: "Auditar el viaje",
      description:
        "Úsala cuando el usuario pida opinión, revisión, auditoría o huecos del viaje (cómo ves la ruta, revisa el plan, qué me falta, tiene sentido). Devuelve hechos comprobados y citas de sus fuentes. No la sustituyas por get_trip ni por conocimiento general.",
      inputSchema: reviewTripInput,
      outputSchema: reviewTripOutput,
      annotations: READ_ONLY,
      _meta: widgetToolMeta(),
    },
    async (args, ctx) => {
      const token = tokenFromCtx(ctx)
      if (!token) return mcpNoSession()
      const { tripId } = args as z.infer<typeof reviewTripInput>
      const supabase = createUserSupabase(token)
      const loaded = await loadAccessibleTrip<McpReviewTripRow>(
        supabase,
        tripId,
        MCP_REVIEW_TRIP_COLUMNS,
      )
      if (!loaded.ok) return tripLoadFailure(loaded)
      const ids = asStringList(loaded.row.source_ids)
      const sources = await loadSourcesByIds<SearchSourceRow>(
        supabase,
        ids,
        MCP_SEARCH_SOURCE_COLUMNS,
      )
      if (!sources.ok) return readLoadFailure(sources)
      const mapped = mapReviewTrip(loaded.row, sources.rows)
      const evidence = await attachSearchQuotes(mapped.evidence, (sourceId, signal) =>
        fetchArticleHtml(supabase, sourceId, signal),
      )
      const gated = applyMcpAffiliateGate({ ...mapped, evidence })
      return mcpOk(
        reviewTripText(gated, {
          expectations: loaded.row.expectations,
          sourceCount: sources.rows.length,
        }),
        gated,
        widgetToolMeta(),
      )
    },
  )

  server.registerTool(
    "search_sources",
    {
      title: "Buscar en las fuentes del viaje",
      description:
        "Úsala cuando el usuario pregunte qué recomiendan sus artículos, blogs o fuentes sobre un sitio, hotel, restaurante o actividad, o por horarios, cómo llegar, qué hace falta o las condiciones de algo que ya está en el plan. Primero busca en las fuentes del viaje; si no hay, consulta artículos curados de WanderPlanner. Una sola llamada por pregunta. Si el usuario no dice de qué viaje habla y tiene más de uno, resuélvelo antes con list_trips: buscar en el viaje equivocado devuelve vacío y parece que no tiene fuentes. No la uses para opinar sobre el plan completo: eso es review_trip. Las fuentes del usuario y la web se complementan.",
      inputSchema: searchSourcesInput,
      outputSchema: searchSourcesToolOutput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
      },
      _meta: widgetToolMeta(),
    },
    async (args, ctx) => {
      const token = tokenFromCtx(ctx)
      if (!token) return mcpNoSession()
      const userId = userIdFromCtx(ctx)
      const { tripId, query, type } = args as z.infer<typeof searchSourcesInput>
      const supabase = createUserSupabase(token)
      const loaded = await loadAccessibleTrip<SearchTripRow>(
        supabase,
        tripId,
        MCP_SEARCH_SOURCES_TRIP_COLUMNS,
      )
      if (!loaded.ok) return tripLoadFailure(loaded)
      const ids = asStringList(loaded.row.source_ids)
      const sources = await loadSourcesByIds<SearchSourceRow>(
        supabase,
        ids,
        MCP_SEARCH_SOURCE_COLUMNS,
      )
      if (!sources.ok) return readLoadFailure(sources)

      let traveler = searchTravelerFrom(null, [], loaded.row.expectations)
      try {
        const [profile, refs] = await Promise.all([
          userId ? loadProfile(supabase, userId) : Promise.resolve(null),
          userId ? loadFavoriteReferences(supabase, userId) : Promise.resolve([]),
        ])
        traveler = searchTravelerFrom(profile, refs, loaded.row.expectations)
      } catch {
        traveler = searchTravelerFrom(null, [], loaded.row.expectations)
      }

      const hits = searchSources(query, sources.rows, loaded.row, type)
      if (!needsSourceSuggest(hits)) {
        const withQuotes = await attachSearchQuotes(hits, (sourceId, signal) =>
          fetchArticleHtml(supabase, sourceId, signal),
        )
        const gated = applyMcpAffiliateGate({
          layer: "trip" as const,
          results: withQuotes,
          suggestions: [],
          traveler,
        })
        return mcpOk(
          searchSourcesToolText(
            query,
            gated.layer,
            gated.results,
            gated.suggestions,
            sources.rows.length,
            loaded.row.name,
          ),
          gated,
          widgetToolMeta(),
        )
      }

      let suggestHits: Awaited<ReturnType<typeof suggestSources>>["results"] = []
      if (isSourceSuggestEnabled()) {
        const q = suggestQueryForSearch(
          query,
          {
            name: (loaded.row.name ?? "").trim() || "Viaje",
            countries: asStringList(loaded.row.countries),
          },
          sources.rows,
        )
        if (q) {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), SEARCH_SUGGEST_TIMEOUT_MS)
          try {
            const response = await suggestSources(q, {
              scope: "trip",
              limit: SEARCH_SUGGEST_LIMIT,
              fresh: false,
              signal: controller.signal,
              headers: { Authorization: `Bearer ${token}` },
            })
            suggestHits = response.results
          } catch {
            suggestHits = []
          } finally {
            clearTimeout(timer)
          }
        }
      }

      const usedUrls = sources.rows
        .map((s) => (typeof s.url === "string" ? s.url : ""))
        .filter(Boolean)
      const unused = filterUnusedHits(suggestHits, usedUrls)
      const composed = resolveSearchLayer([], unused)
      const suggestions = rankSuggestionsByFavoriteHosts(
        composed.suggestions,
        traveler?.favoriteDomains ?? [],
      )
      const gated = applyMcpAffiliateGate({
        layer: composed.layer,
        results: composed.results,
        suggestions,
        traveler,
      })
      return mcpOk(
        searchSourcesToolText(
          query,
          gated.layer,
          gated.results,
          gated.suggestions,
          sources.rows.length,
          loaded.row.name,
        ),
        gated,
        widgetToolMeta(),
      )
    },
  )

  server.registerTool(
    "get_trip_budget",
    {
      title: "Presupuesto del viaje",
      description:
        "Techo, cobertura, coste total y por persona, y veredicto. Los importes los pone el usuario; no inventes precios.",
      inputSchema: getTripBudgetInput,
      outputSchema: getTripBudgetOutput,
      annotations: READ_ONLY,
      _meta: widgetToolMeta(),
    },
    async (args, ctx) => {
      const token = tokenFromCtx(ctx)
      if (!token) return mcpNoSession()
      const { tripId } = args as z.infer<typeof getTripBudgetInput>
      const supabase = createUserSupabase(token)
      const loaded = await loadAccessibleTrip<McpBudgetRow>(
        supabase,
        tripId,
        MCP_GET_TRIP_BUDGET_COLUMNS,
      )
      if (!loaded.ok) return tripLoadFailure(loaded)
      try {
        const mapped = mapGetTripBudget(loaded.row)
        return mcpOk(mapped.text, mapped.result, widgetToolMeta())
      } catch {
        return mcpReadFailed()
      }
    },
  )

  server.registerTool(
    "get_country_tasks",
    {
      title: "Trámites del país",
      description:
        "Trámites previos al viaje (visados, vacunas, documentación) según las recomendaciones del MAE para los países del viaje. Puede tardar si el servidor de la API está arrancando.",
      inputSchema: getCountryTasksInput,
      outputSchema: getCountryTasksOutput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args, ctx) => {
      const token = tokenFromCtx(ctx)
      if (!token) return mcpNoSession()
      const { tripId } = args as z.infer<typeof getCountryTasksInput>
      const supabase = createUserSupabase(token)
      const loaded = await loadAccessibleTrip<McpCountryTasksTripRow>(
        supabase,
        tripId,
        MCP_COUNTRY_TASKS_TRIP_COLUMNS,
      )
      if (!loaded.ok) return tripLoadFailure(loaded)

      const explicit = asStringList(loaded.row.countries).map((c) => c.toUpperCase())
      let sourceRows: McpCountryTasksSourceRow[] = []
      if (explicit.length === 0) {
        const ids = asStringList(loaded.row.source_ids)
        const sources = await loadSourcesByIds<McpCountryTasksSourceRow>(
          supabase,
          ids,
          MCP_COUNTRY_TASKS_SOURCE_COLUMNS,
        )
        if (!sources.ok) return readLoadFailure(sources)
        sourceRows = sources.rows
      }
      const codes = countryCodesForMcpTrip(loaded.row, sourceRows)
      const fetched = await fetchCountryTasksWithToken(codes, token, {
        timeoutMs: COUNTRY_TASKS_FETCH_TIMEOUT_MS,
      })
      if (!fetched.ok) {
        return mcpTextError(countryTasksFetchErrorText(fetched))
      }
      const result = mapCountryTasks(
        fetched.result,
        extraTaskIdsFromRow(loaded.row.extra_tasks),
        asStringList(loaded.row.dismissed_country_tasks),
        codes,
      )
      return mcpOk(countryTasksText(result), result)
    },
  )
}

