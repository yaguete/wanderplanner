/**
 * Tope del texto que lee el modelo. Decisión: 35 454 caracteres, unos 9 k
 * tokens. En ChatGPT ese texto se suma al `structuredContent` que el modelo
 * ya ve. El viaje sintético a escala de Escocia (7 días × 12 ítems con cita
 * de 240, y la auditoría con 15 citas) cabe debajo. El viaje real se mide al
 * verificar y, si queda muy por debajo, el tope puede bajar.
 */
export const MCP_MODEL_TEXT_MAX = 35_454

/** Solo `get_trip`: el modelo puede volver a pedir menos días. */
export const MCP_GET_TRIP_TEXT_NOTICE = "(recortado: pide menos días)"

/** El resto de tools: no hay un parámetro `days` que recortar. */
export const MCP_MODEL_TEXT_NOTICE = "(recortado)"

export function clipQuote(quote: string | null, limit: number): string | null {
  if (!quote) return null
  if (limit <= 0) return null
  if (quote.length <= limit) return quote
  return quote.slice(0, limit)
}

export function longestQuote(quotes: readonly (string | null | undefined)[]): number {
  let max = 0
  for (const quote of quotes) {
    if (quote && quote.length > max) max = quote.length
  }
  return max
}

type FitInfo = { quotesCut: boolean; dropped: number }

type FitSpec<T> = {
  max?: number
  limitQuotes: (data: T, limit: number) => T
  quoteLength: (data: T) => number
  unitCount: (data: T) => number
  dropUnits: (data: T, count: number) => T
  notice: (fitted: T, info: FitInfo) => string
}

/**
 * Acorta `quote` en una copia de los datos y vuelve a formatear. Si ni así
 * cabe, quita unidades enteras del final (días, citas, fuentes) y lo dice.
 * No corta una línea ni una URL por la mitad, ni toca títulos ni consultas.
 */
export function fitModelText<T>(
  data: T,
  format: (data: T) => string,
  spec: FitSpec<T>,
): string {
  const max = spec.max ?? MCP_MODEL_TEXT_MAX
  const render = (fitted: T, info: FitInfo) => {
    const body = format(fitted)
    const note = spec.notice(fitted, info)
    return note ? `${body}\n${note}` : body
  }
  if (format(data).length <= max) return format(data)

  const cap = spec.quoteLength(data)
  let chosen = -1
  let lo = 0
  let hi = cap
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const fitted = spec.limitQuotes(data, mid)
    if (render(fitted, { quotesCut: mid < cap, dropped: 0 }).length <= max) {
      chosen = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  if (chosen >= 0) {
    return render(spec.limitQuotes(data, chosen), { quotesCut: chosen < cap, dropped: 0 })
  }

  const emptied = spec.limitQuotes(data, 0)
  const total = spec.unitCount(emptied)
  for (let dropped = 1; dropped <= total; dropped++) {
    const fitted = spec.dropUnits(emptied, dropped)
    const info = { quotesCut: cap > 0, dropped }
    if (render(fitted, info).length <= max) return render(fitted, info)
  }
  return render(spec.dropUnits(emptied, total), { quotesCut: cap > 0, dropped: total })
}
