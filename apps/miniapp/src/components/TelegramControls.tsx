import { Maximize, Minimize, Smartphone } from 'lucide-react'
import { useTelegramDisplayControls } from '../telegram'

export function TelegramControls() {
  const { fullscreen, failed, toggleFullscreen, addShortcut } = useTelegramDisplayControls()
  if (!toggleFullscreen && !addShortcut) return null
  return <details className="buyer-product-more telegram-controls">
    <summary>Настройки Telegram</summary>
    <div className="buyer-tools">
      {toggleFullscreen && <button type="button" className="buyer-button" aria-pressed={fullscreen} onClick={toggleFullscreen}>
        {fullscreen ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}На весь экран
      </button>}
      {addShortcut && <button type="button" className="buyer-button" onClick={addShortcut}>
        <Smartphone aria-hidden="true" />Добавить на главный экран
      </button>}
    </div>
    {failed && <p className="buyer-caption" role="status">Telegram не смог изменить полноэкранный режим.</p>}
  </details>
}
