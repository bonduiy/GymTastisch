import type { Exercise, WorkoutSet } from './db'

/** Built-in isometric holds: logged as seconds held instead of reps. */
const BUILTIN_HOLDS = new Set(['back_extension_hold', 'back_extension_hold_single'])

/** Built-in holds done on one leg (or arm): one set per side. */
const ONE_SIDED = new Set(['back_extension_hold_single'])

/** Held for time instead of repeated. Custom exercises choose it themselves. */
export const isHold = (e: Exercise) => e.hold ?? (!!e.builtin && BUILTIN_HOLDS.has(e.builtin))

export const isOneSided = (e: Exercise) => !!e.builtin && ONE_SIDED.has(e.builtin)

/** A set logged as a hold. */
export const isHoldSet = (s: WorkoutSet) => s.seconds !== undefined

export const DEFAULT_HOLD_SECONDS = 30

/** "45 s", or "1:30 min" from a minute on. */
export const formatSeconds = (s: number) => {
  const total = Math.round(s)
  return total < 60 ? `${total} s` : `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')} min`
}

/** Stopwatch display, e.g. "0:07" or "1:30". */
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
