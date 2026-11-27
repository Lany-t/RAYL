import { EmptyState } from './EmptyState'

export function RequestState({ pending, retry }: { pending: boolean; retry: () => void }) {
  if (pending) {
    return <div className="loading-state" role="status"><span>Загрузка…</span><div aria-hidden="true" /><div aria-hidden="true" /></div>
  }
  return (
    <EmptyState title="Не удалось загрузить данные">
      <button type="button" className="action-button" onClick={retry}>Повторить</button>
    </EmptyState>
  )
}
