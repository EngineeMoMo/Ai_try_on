import { ApiError, type Job } from './api'

/** Statuses that move on by themselves. 'submission_unknown' is not one of them: it waits for a person, not for the worker. */
const WORKING = ['queued', 'running', 'cancel_requested']
export const isWorking = (job: Job): boolean => WORKING.includes(job.status)

/** Jobs that were still being worked on in the older list and are done in the newer one. */
export function finishedSince(before: Job[], after: Job[]): Job[] {
  const working = new Set(before.filter(isWorking).map((job) => job.id))
  return after.filter((job) => working.has(job.id) && !isWorking(job))
}

export interface PollerOptions {
  needed: () => boolean
  load: () => Promise<void>
  visible?: () => boolean
  every?: number
  longest?: number
}

/**
 * Asks again every few seconds for as long as there is something to wait for, and never twice at the same time. A page in the background does not ask.
 * After a failure the pause doubles, so a server that is down or busy is left alone. A refused access token ends it: repeating that would make the
 * server lock this address out.
 */
export function createPoller({ needed, load, visible = () => typeof document === 'undefined' || !document.hidden, every = 3000, longest = 30000 }: PollerOptions) {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pause = every, asking = false, stopped = false
  const plan = () => { timer = !stopped && needed() ? setTimeout(() => { void ask() }, pause) : null }
  async function ask() {
    timer = null
    if (stopped || !needed()) return
    if (visible()) {
      asking = true
      try { await load(); pause = every }
      catch (error) {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return
        pause = Math.min(longest, pause * 2)
      } finally { asking = false }
    }
    plan()
  }
  return {
    /** Call whenever the list may have changed. Does nothing while a check is already planned or running. */
    update() { if (!timer && !asking) { pause = every; plan() } },
    stop() { stopped = true; if (timer) clearTimeout(timer); timer = null },
  }
}
