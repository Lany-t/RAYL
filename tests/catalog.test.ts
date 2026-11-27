import { describe, expect, it } from 'vitest'
import { selectedCategory } from '../apps/miniapp/src/catalog/catalog'
import { buyerLimits, changeBuyerState, emptyBuyerState } from '../packages/shared/src/buyer'

describe('catalog URL categories', () => {
  it('recognizes a supported category', () => {
    expect(selectedCategory('shoes')).toBe('shoes')
  })

  it('falls back to all products for missing or unknown categories', () => {
    expect(selectedCategory(null)).toBe('all')
    expect(selectedCategory('unknown')).toBe('all')
  })
})

describe('buyer library preferences', () => {
  it('keeps one saved search for equivalent filters and removes it across variations', () => {
    const first = changeBuyerState(emptyBuyerState(), { type: 'search', filters: { brand: ' FIELD ' }, enabled: true })!
    const second = changeBuyerState(first, { type: 'search', filters: { brand: 'Ｆｉｅｌｄ' }, enabled: true })!
    expect(second.searches).toHaveLength(1)
    expect(changeBuyerState(second, { type: 'search', filters: { brand: 'field' }, enabled: false })?.searches).toEqual([])
  })

  it('retains the initial watched price and refuses a comparison that would evict a product', () => {
    const price = { id: 'shell', price: 10000, currency: 'RUB' }
    const command = { type: 'price', id: price.id, enabled: true } as const
    const state = changeBuyerState(emptyBuyerState(), command, { price })!
    const retried = changeBuyerState(state, command, { price: { ...price, price: 9000 } })
    expect(retried?.prices).toEqual([price])
    const full = { ...state, compare: Array.from({ length: buyerLimits.compare }, (_, index) => String(index)) }
    expect(changeBuyerState(full, { type: 'compare', id: price.id, enabled: true })).toBeNull()
    expect(changeBuyerState(full, { type: 'compare', id: '0', enabled: true })).toEqual(full)
  })
})
