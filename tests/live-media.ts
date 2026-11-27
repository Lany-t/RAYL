import { expect, type Page } from '@playwright/test'

export async function checkPlayback(page: Page, label: string) {
  const video = page.locator(`video[aria-label="${label}"]`)
  await expect.poll(() => video.evaluate((player: HTMLVideoElement) => player.readyState)).toBeGreaterThanOrEqual(1)
  await video.evaluate(async (player: HTMLVideoElement) => {
    player.muted = true
    await player.play()
  })
  await expect.poll(() => video.evaluate((player: HTMLVideoElement) => player.currentTime)).toBeGreaterThan(0)
  const path = await video.evaluate(async (player: HTMLVideoElement) => {
    player.pause()
    const target = player.duration / 2
    const seeked = new Promise<void>((resolve) => player.addEventListener('seeked', () => resolve(), { once: true }))
    player.currentTime = target
    await seeked
    if (Math.abs(player.currentTime - target) > 0.1) throw new Error('Video did not seek to its midpoint')
    return new URL(player.currentSrc).pathname
  })
  const range = await page.request.get(path, { headers: { Range: 'bytes=128-255' } })
  expect(range.status()).toBe(206)
  expect(range.headers()['content-range']).toMatch(/^bytes 128-255\/\d+$/)
  expect((await range.body()).length).toBe(128)
  return path
}
