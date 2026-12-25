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

/**
 * Two fingers pulling a picture larger, to see the cloth up close; one finger then moves it about. It never gets smaller than its frame nor
 * larger than `most` times it, and no edge of it comes inside the frame. `frame` gives where the frame is, in the same pixels as the fingers.
 * Each handler says whether the touch was taken here, so that a swipe listening on the same picture can leave it alone.
 */
export function useZoom(frame: () => { left: number, top: number, width: number, height: number } | null | undefined, most = 4) {
  const scale = ref(1), x = ref(0), y = ref(0), moving = ref(false)
  let pinch: { gap: number, mx: number, my: number, scale: number, x: number, y: number } | null = null
  let drag: { fx: number, fy: number, x: number, y: number } | null = null
  const within = (value: number, room: number) => Math.min(room, Math.max(-room, value))
  function place(nextScale: number, nextX: number, nextY: number) {
    const box = frame(), s = Math.min(most, Math.max(1, nextScale))
    scale.value = s
    x.value = box ? within(nextX, box.width * (s - 1) / 2) : 0
    y.value = box ? within(nextY, box.height * (s - 1) / 2) : 0
  }
  /** How far apart two fingers are, and where their middle is, counted from the middle of the frame. */
  function two(event: TouchLike) {
    const a = event.touches[0]!, b = event.touches[1]!, box = frame()
    return { gap: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), mx: (a.clientX + b.clientX) / 2 - (box ? box.left + box.width / 2 : 0), my: (a.clientY + b.clientY) / 2 - (box ? box.top + box.height / 2 : 0) }
  }
  function reset() { pinch = null; drag = null; moving.value = false; scale.value = 1; x.value = 0; y.value = 0 }
  function lift(event?: TouchLike): boolean {
    const taken = !!pinch || !!drag, left = event?.touches.length ?? 0, f = event?.touches[0]
    if (left < 2) pinch = null
    if (f && left === 1 && scale.value > 1) drag = { fx: f.clientX, fy: f.clientY, x: x.value, y: y.value } // The finger that stays goes on moving the picture.
    else if (!left) { drag = null; moving.value = false; if (scale.value < 1.05) reset() }
    return taken
  }
  return {
    scale, x, y, moving, reset,
    zoomed: computed(() => scale.value > 1),
    /** The button: in to two and a half times, or back out. */
    toggle() { if (scale.value > 1) reset(); else place(2.5, 0, 0) },
    /** A mouse has no second finger: the part it points at is the part that is seen. `u` and `v` run from 0 to 1 across the frame. */
    look(u: number, v: number) { const box = frame(); if (box && scale.value > 1 && !moving.value) place(scale.value, (0.5 - u) * box.width * (scale.value - 1), (0.5 - v) * box.height * (scale.value - 1)) },
    on: {
      touchstart(event: TouchLike): boolean {
        const f = event.touches[0]
        if (event.touches.length === 2) { pinch = { ...two(event), scale: scale.value, x: x.value, y: y.value }; drag = null; moving.value = true; return true }
        if (f && event.touches.length === 1 && scale.value > 1) { drag = { fx: f.clientX, fy: f.clientY, x: x.value, y: y.value }; moving.value = true; return true }
        return false
      },
      touchmove(event: TouchLike): boolean {
        const f = event.touches[0]
        if (pinch && event.touches.length >= 2) {
          const now = two(event), s = Math.min(most, Math.max(1, pinch.scale * now.gap / (pinch.gap || 1))), by = s / pinch.scale
          event.preventDefault?.() // Or the browser makes the whole page larger.
          place(s, now.mx - (pinch.mx - pinch.x) * by, now.my - (pinch.my - pinch.y) * by) // What lay between the fingers stays between them.
          return true
        }
        if (drag && f && event.touches.length === 1) { event.preventDefault?.(); place(scale.value, drag.x + f.clientX - drag.fx, drag.y + f.clientY - drag.fy); return true }
        return false
      },
      touchend: (event: TouchLike): boolean => lift(event),
      touchcancel: (): boolean => lift(),
    },
  }
}
