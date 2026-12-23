import { ref } from 'vue'
import { dateKey } from '../domain/outfits'

/** Today's date as state: an app that stays open overnight, or comes back from the background days later, moves on with the calendar. */
export const today = ref(dateKey())
const check = () => { today.value = dateKey() }
setInterval(check, 60_000)
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', check) // the App has no document; there the timer is enough
