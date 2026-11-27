import bag from '../assets/demo-bag.jpg'
import cargo from '../assets/demo-cargo.jpg'
import shell from '../assets/demo-shell.jpg'
import sneaker from '../assets/demo-sneaker.jpg'
import type { DemoProduct } from './catalog'

export const demoProducts: readonly DemoProduct[] = [
  {
    slug: 'terrain-shell', name: 'Terrain Shell', brand: 'Field Index', category: 'clothing',
    price: 24900, size: 'M', condition: 'Отличное', city: 'Москва',
    tags: ['Носили 2–3 раза', 'Бирки сохранены'], seller: 'demo_field',
    description: 'Оливковая куртка с капюшоном и диагональными карманами. Бирки сохранены.',
    image: shell, imageDescription: 'Оливковая куртка с капюшоном и диагональными карманами',
  },
  {
    slug: 'mesh-runner', name: 'Mesh Runner', brand: 'Common Track', category: 'shoes',
    price: 14200, size: 'EU 42', condition: 'Почти новое', city: 'Санкт-Петербург',
    tags: ['Оригинальная коробка'], seller: 'demo_track',
    description: 'Серебристо-кремовые кроссовки из сетки. Коробка в комплекте.',
    image: sneaker, imageDescription: 'Серебристо-кремовый сетчатый кроссовок, вид сбоку',
  },
  {
    slug: 'utility-sling', name: 'Utility Sling', brand: 'Field Index', category: 'accessories',
    price: 7900, size: 'One size', condition: 'Отличное', city: 'Москва',
    tags: ['Полный комплект'], seller: 'demo_field',
    description: 'Чёрная нейлоновая сумка с регулируемым плечевым ремнём.',
    image: bag, imageDescription: 'Чёрная нейлоновая сумка с плечевым ремнём',
  },
  {
    slug: 'service-cargo', name: 'Service Cargo', brand: 'Ground Studio', category: 'clothing',
    price: 11500, size: 'W30', condition: 'Хорошее', city: 'Казань',
    tags: ['Без дефектов'], seller: 'demo_ground',
    description: 'Оливковые брюки карго с накладными карманами на бёдрах.',
    image: cargo, imageDescription: 'Оливковые брюки карго с накладными боковыми карманами',
  },
]
