import { currentSeason, type SEASONS, type Settings } from './schema'
import { dateKey } from './outfits'

export interface Conditions {
  season: typeof SEASONS[number]
  /** The season was picked by hand, and that pick still counts. */
  picked: boolean
  /** Only what the person typed in for today. There is no weather service, so without it the temperature is unknown, not a made-up number. */
  temperature: number | null
  wantsOuterwear: boolean
  cold: boolean
  hot: boolean
}

const at = (day: string) => new Date(`${day}T12:00:00`)
/** December to February is one winter; the same months a year later are another one. */
const sameSeason = (a: string, b: string) => currentSeason(at(a)) === currentSeason(at(b)) && Math.abs(at(a).getTime() - at(b).getTime()) < 100 * 86_400_000

/**
 * What to dress for today. The season follows the calendar; one picked by hand counts until the calendar moves on to the next season, so a
 * forgotten choice cannot recommend autumn clothes all winter. Data saved before the pick had a date is treated as not picked.
 */
export function conditions(settings: Settings, today = dateKey()): Conditions {
  const picked = settings.seasonSetOn !== null && sameSeason(settings.seasonSetOn, today)
  const season = picked ? settings.season : currentSeason(at(today))
  const temperature = settings.temperatureSetOn === today ? settings.temperature : null
  return {
    season, picked, temperature,
    wantsOuterwear: temperature === null ? season !== '夏' : temperature <= 20,
    cold: temperature === null ? season === '冬' : temperature <= 12,
    hot: temperature === null ? season === '夏' : temperature >= 26,
  }
}
