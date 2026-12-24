import { computed, ref } from 'vue'

interface Finger { clientX: number, clientY: number }
export type TouchLike = { touches: ArrayLike<Finger>, changedTouches: ArrayLike<Finger>, /** In the browser. */ preventDefault?: () => void }

/** A short buzz where the phone has one. */
export function tick(): void { try { uni.vibrateShort({ type: 'light', fail: () => undefined }) } catch { /* Not every device can. */ } }

/**
 * A finger pulling something sideways. The page still scrolls up and down (the element needs `touch-action: pan-y`), and until it is clear
 * which way the finger goes nothing moves. Letting go far enough, or quickly enough, calls `go` with the direction to move on to.
 */
export function useSwipe(go: (step: 1 | -1) => void, options: { far?: number, can?: (step: 1 | -1) => boolean } = {}) {
  const pull = ref(0), pulling = ref(false)
  let start: Finger & { time: number } | null = null, way: '' | 'across' | 'along' = ''
  const far = options.far ?? 64, can = options.can ?? (() => true)
  return {
    pull, pulling,
    moved: computed(() => pulling.value || pull.value !== 0),
    on: {
      touchstart(event: TouchLike) { const f = event.touches[0]; way = ''; start = f && event.touches.length === 1 ? { clientX: f.clientX, clientY: f.clientY, time: Date.now() } : null },
      touchmove(event: TouchLike) {
        const f = event.touches[0]
        if (!start || !f) return
        const x = f.clientX - start.clientX, y = f.clientY - start.clientY
        if (!way && Math.hypot(x, y) > 8) way = Math.abs(x) > Math.abs(y) * 1.2 ? 'across' : 'along'
        if (way !== 'across') return
        event.preventDefault?.() // Or the browser takes it for a flick of the page, and swallows a tap that follows at once.
        pulling.value = true
        pull.value = can(x < 0 ? 1 : -1) ? x : x / 4 // Nothing there: it gives a little and comes back.
      },
      touchend() {
        if (start && way === 'across') {
          const x = pull.value, step = x < 0 ? 1 : -1, quick = Math.abs(x) > 24 && Date.now() - start.time < 260
          if (can(step) && (Math.abs(x) > far || quick)) go(step)
        }
        start = null; way = ''; pulling.value = false; pull.value = 0
      },
      touchcancel() { start = null; way = ''; pulling.value = false; pull.value = 0 },
    },
  }
}
