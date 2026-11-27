import { z } from 'zod'
import { catalogFiltersSchema, catalogQueryLength, listingCardSchema } from './catalog.js'

export const buyerLimits = { history: 30, compare: 4, hidden: 100, prices: 30, follows: 30, searches: 20 }
const key = z.string().trim().min(1).max(catalogQueryLength).refine((value) => !value.includes('\0'))
const price = z.number().int().positive().max(100_000_000_000)
const currency = z.string().regex(/^[A-Z]{3}$/)
const followKind = z.enum(['seller', 'brand', 'size'])
const filters = catalogFiltersSchema.refine((value) => Object.values(value).some(Boolean))
const followSchema = z.strictObject({
  kind: followKind, value: key, label: z.string().trim().min(1).max(257),
})
const priceWatchSchema = z.strictObject({ id: key, price, currency })

export const buyerStateSchema = z.strictObject({
  history: z.array(key).max(buyerLimits.history),
  compare: z.array(key).max(buyerLimits.compare),
  hidden: z.array(key).max(buyerLimits.hidden),
  prices: z.array(priceWatchSchema).max(buyerLimits.prices),
  follows: z.array(followSchema).max(buyerLimits.follows),
  searches: z.array(filters).max(buyerLimits.searches),
})

export const buyerCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('view'), id: key }),
  z.strictObject({ type: z.literal('clear_history') }),
  z.strictObject({ type: z.literal('compare'), id: key, enabled: z.boolean() }),
  z.strictObject({ type: z.literal('hidden'), id: key, enabled: z.boolean() }),
  z.strictObject({ type: z.literal('price'), id: key, enabled: z.boolean() }),
  z.strictObject({ type: z.literal('follow'), kind: followKind, value: key, enabled: z.boolean() }),
  z.strictObject({ type: z.literal('search'), filters, enabled: z.boolean() }),
])

export const buyerLibrarySchema = z.strictObject({
  state: buyerStateSchema,
  items: z.array(listingCardSchema),
})

export type BuyerState = z.infer<typeof buyerStateSchema>
export type BuyerCommand = z.infer<typeof buyerCommandSchema>
export type BuyerFollow = z.infer<typeof followSchema>
export type CatalogFilters = z.infer<typeof catalogFiltersSchema>
type PriceWatch = z.infer<typeof priceWatchSchema>

export function emptyBuyerState(): BuyerState {
  return { history: [], compare: [], hidden: [], prices: [], follows: [], searches: [] }
}

export function buyerText(value: string) {
  return value.trim().normalize('NFKC').toLocaleLowerCase('ru')
}

export function searchKey(value: CatalogFilters) {
  return JSON.stringify([value.category ?? '', buyerText(value.q ?? ''),
    buyerText(value.brand ?? ''), buyerText(value.size ?? '')])
}

function membership<T>(items: T[], matches: (item: T) => boolean, value: T, enabled: boolean, limit: number) {
  if (!enabled) return items.filter((item) => !matches(item))
  if (items.some(matches)) return items
  return items.length < limit ? [...items, value] : null
}

export function changeBuyerState(state: BuyerState, command: BuyerCommand,
  details: { price?: PriceWatch; sellerLabel?: string } = {}): BuyerState | null {
  switch (command.type) {
    case 'view':
      return { ...state, history: [command.id, ...state.history.filter((id) => id !== command.id)].slice(0, buyerLimits.history) }
    case 'clear_history':
      return { ...state, history: [] }
    case 'compare':
    case 'hidden': {
      const field = command.type
      const items = membership(state[field], (id) => id === command.id, command.id, command.enabled, buyerLimits[field])
      return items && { ...state, [field]: items }
    }
    case 'price': {
      if (command.enabled && !details.price) return null
      const prices = command.enabled && details.price
        ? membership(state.prices, (watch) => watch.id === command.id, details.price, true, buyerLimits.prices)
        : state.prices.filter(({ id }) => id !== command.id)
      return prices && { ...state, prices }
    }
    case 'follow': {
      const { kind, value } = command
      const follows = membership(state.follows, (entry) => entry.kind === kind && buyerText(entry.value) === buyerText(value),
        { kind, value, label: details.sellerLabel ?? value }, command.enabled, buyerLimits.follows)
      return follows && { ...state, follows }
    }
    case 'search': {
      const searches = membership(state.searches, (entry) => searchKey(entry) === searchKey(command.filters),
        command.filters, command.enabled, buyerLimits.searches)
      return searches && { ...state, searches }
    }
  }
}
