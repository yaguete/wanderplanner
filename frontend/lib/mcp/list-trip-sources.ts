import { z } from "zod"
import { fitModelText, MCP_MODEL_TEXT_NOTICE } from "./model-text"
import { asStringList, orderBySourceIds } from "./trip-access"

/** Metadatos de fuente para MCP. No reutiliza SOURCE_COLUMNS del repo (trae items/user_id). */
export const MCP_SOURCE_META_COLUMNS = "id, url, author, title, area, total_days" as const

export const MCP_LIST_SOURCES_TRIP_COLUMNS = "id, source_ids" as const

export type McpSourceMetaRow = {
  id: string
  url: string | null
  author: string | null
  title: string | null
  area: string | null
  total_days: number | null
}

export type McpListSourcesTripRow = {
  id: string
  source_ids: unknown
}

export const listTripSourcesOutput = z.object({
  sources: z.array(
    z.object({
      id: z.string(),
      url: z.string(),
      author: z.string(),
      title: z.string(),
      area: z.string().nullable(),
      totalDays: z.number().nullable(),
    }),
  ),
})

export type ListTripSourcesResult = z.infer<typeof listTripSourcesOutput>

export const listTripSourcesInput = z.object({
  tripId: z.string().uuid(),
})

export function mapSourceMeta(row: McpSourceMetaRow): ListTripSourcesResult["sources"][number] {
  return {
    id: row.id,
    url: (row.url ?? "").trim(),
    author: (row.author ?? "").trim(),
    title: (row.title ?? "").trim() || "Artículo sin título",
    area: typeof row.area === "string" && row.area.trim() ? row.area.trim() : null,
    totalDays: typeof row.total_days === "number" ? row.total_days : null,
  }
}

export function listTripSourcesResult(
  trip: McpListSourcesTripRow,
  rows: readonly McpSourceMetaRow[],
): { result: ListTripSourcesResult; text: string } {
  const sourceIds = asStringList(trip.source_ids)
  const ordered = orderBySourceIds(sourceIds, rows)
  const sources = ordered.map(mapSourceMeta)
  const text = fitModelText(sources, (rows) => {
    if (rows.length === 0) {
      return sources.length === 0
        ? "Este viaje no tiene fuentes todavía. Añade un artículo en WanderPlanner y vuelve a consultar."
        : "Fuentes de este viaje:"
    }
    const lines = rows.map((source) => {
      const bits = [source.title]
      if (source.author) bits.push(`vía ${source.author}`)
      if (source.area) bits.push(source.area)
      if (source.totalDays != null) bits.push(`${source.totalDays} día${source.totalDays === 1 ? "" : "s"}`)
      if (source.url) bits.push(`<${source.url}>`)
      return `- ${bits.join(" · ")}`
    })
    return `Fuentes de este viaje:\n${lines.join("\n")}`
  }, {
    limitQuotes: (rows) => rows,
    quoteLength: () => 0,
    unitCount: (rows) => rows.length,
    dropUnits: (rows, count) => rows.slice(0, Math.max(0, rows.length - count)),
    notice: (_fitted, info) => (info.dropped > 0 ? MCP_MODEL_TEXT_NOTICE : ""),
  })
  return { result: { sources }, text }
}
