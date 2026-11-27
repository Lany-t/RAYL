import type { ReactNode } from 'react'

type Props = { title: string; children: ReactNode; heading?: 'h1' | 'h2' | 'h3'; className?: string }

export function EmptyState({ title, children, heading: Heading = 'h2', className = '' }: Props) {
  return (
    <section className={`empty-state ${className}`.trimEnd()}>
      <Heading>{title}</Heading>
      {children}
    </section>
  )
}
