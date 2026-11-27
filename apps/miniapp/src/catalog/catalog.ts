import { buyerText } from '@rayl/shared'
import type { CatalogFilters, ListingCard } from '@rayl/shared'

export const categories = [
  { id: 'all', label: 'Все' },
  { id: 'clothing', label: 'Одежда' },
  { id: 'shoes', label: 'Обувь' },
  { id: 'accessories', label: 'Аксессуары' },
] as const

export type Category = (typeof categories)[number]['id']

export type DemoProduct = {
  slug: string
  name: string
  brand: string
  category: Exclude<Category, 'all'>
  price: number
  size: string
  condition: string
  city: string
  tags: readonly string[]
  seller: string
  description: string
  image: string
  imageDescription: string
}

export type CatalogProduct = Omit<DemoProduct, 'seller' | 'description' | 'image' | 'price' | 'category'> & {
  image: string | null
  price: number | null
  currency?: string
  availability?: ListingCard['availability']
  category: string | null
}

export function toProduct(listing: ListingCard): CatalogProduct {
  const { id, model, brand, category, priceKopecks, currency, availability, size, condition, city, tags, image } = listing
  return {
    slug: id, name: model || 'Товар', brand: brand ?? '', category,
    price: priceKopecks === null ? null : priceKopecks / 100, currency, availability,
    size: size ?? '', condition: condition ?? '', city: city ?? '', tags, image, imageDescription: model ?? 'Фото товара',
  }
}

export function selectedCategory(value: string | null): Category {
  return categories.find(({ id }) => id === value)?.id ?? 'all'
}

export function filterProducts(products: readonly DemoProduct[], category: Category, query: string) {
  const terms = query.normalize('NFKC').toLocaleLowerCase('ru').trim().split(/\s+/u).filter(Boolean)

  return products.filter((product) => {
    if (category !== 'all' && product.category !== category) return false
    const categoryName = categories.find(({ id }) => id === product.category)?.label
    const description = [product.name, product.brand, categoryName, product.size, product.condition, product.city, ...product.tags]
      .join(' ').normalize('NFKC').toLocaleLowerCase('ru')
    return terms.every((term) => description.includes(term))
  })
}

export function catalogFilters(params: URLSearchParams): CatalogFilters {
  const category = selectedCategory(params.get('category'))
  return {
    category: category === 'all' ? undefined : category,
    q: params.get('q')?.trim() || undefined,
    brand: params.get('brand')?.trim() || undefined,
    size: params.get('size')?.trim() || undefined,
  }
}

export function searchUrl(filters: CatalogFilters) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value) params.set(key, value)
  }
  return '/?' + params
}

export function matchesFilters(product: DemoProduct, filters: CatalogFilters) {
  return (!filters.brand || buyerText(product.brand) === buyerText(filters.brand))
    && (!filters.size || buyerText(product.size) === buyerText(filters.size))
    && filterProducts([product], filters.category ?? 'all', filters.q ?? '').length > 0
}

export function formatPrice(price: number, currency = 'RUB') {
  return new Intl.NumberFormat('ru-RU', {
    style: 'currency', currency, minimumFractionDigits: 0, maximumFractionDigits: 2,
  }).format(price)
}

