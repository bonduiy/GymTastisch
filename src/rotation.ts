import type { Exercise, Plan, Workout, WorkoutSet } from './db'
import { exerciseMuscles, MUSCLE_AREAS, MUSCLE_TREE, type Muscle, type MuscleArea } from './muscles'

/**
 * Sessions have a saved order, independent of the weekday: the next one in that order
 * is the one after the last session finished before `before` (default: ever). Plans
 * must be sorted by `order`.
 */
export function nextInRotation(plans: Plan[], workouts: Workout[], before = Infinity) {
  if (!plans.length) return undefined
  const ids = new Set(plans.map((p) => p.id))
  let last: Workout | undefined
  for (const w of workouts) {
    if (!w.endedAt || !w.planId || !ids.has(w.planId) || w.startedAt >= before) continue
    if (!last || w.startedAt > last.startedAt) last = w
  }
  const i = last ? plans.findIndex((p) => p.id === last.planId) : -1
  return plans[(i + 1) % plans.length]
}

/** All plans in rotation order, starting with `first`. */
export function rotateFrom(plans: Plan[], first?: Plan) {
  const i = first ? plans.indexOf(first) : 0
  return i <= 0 ? plans : [...plans.slice(i), ...plans.slice(0, i)]
}

/** Hours a muscle needs after being trained as target or strong synergist before it counts as recovered. */
export const RECOVERY_HOURS = 72

export interface Suggestion {
  plan: Plan
  /** 0 = all its main muscles were just trained, 1 = all fully rested. */
  recovery: number
  /** Muscle areas of this session that are fully rested, biggest share first. */
  rested: MuscleArea[]
}

/**
 * Suggests the session whose main muscles have rested longest, so you can train in
 * any order and skip or swap sessions. Close calls (within 10 %) and sessions without
 * history follow your saved order, starting after the last finished session.
 */
export function suggestNext(
  plans: Plan[],
  workouts: Workout[],
  recentSets: WorkoutSet[],
  exercises: Map<string, Exercise>,
  now = Date.now(),
): Suggestion | undefined {
  if (!plans.length) return undefined
  // When each muscle was last worked hard (target or strong synergist).
  const lastHit = new Map<Muscle, number>()
  for (const s of recentSets) {
    const e = exercises.get(s.exerciseId)
    if (!e) continue
    for (const [m, share] of Object.entries(exerciseMuscles(e)) as [Muscle, number][]) {
      if (share >= 0.5 && s.createdAt > (lastHit.get(m) ?? 0)) lastHit.set(m, s.createdAt)
    }
  }
  const rested = (m: Muscle) => {
    const at = lastHit.get(m)
    return at === undefined ? 1 : Math.min(1, Math.max(0, (now - at) / 3_600_000 / RECOVERY_HOURS))
  }

  const order = rotateFrom(plans, nextInRotation(plans, workouts))
  let best: Suggestion | undefined
  for (const plan of order) {
    const shares = new Map<Muscle, number>()
    for (const id of plan.exerciseIds) {
      const e = exercises.get(id)
      if (!e) continue
      for (const [m, share] of Object.entries(exerciseMuscles(e)) as [Muscle, number][]) {
        if (share >= 0.5) shares.set(m, Math.max(shares.get(m) ?? 0, share))
      }
    }
    let sum = 0
    let weight = 0
    const areaShare = new Map<MuscleArea, number>()
    for (const [m, share] of shares) {
      sum += share * rested(m)
      weight += share
      const area = MUSCLE_AREAS.find((a) => (MUSCLE_TREE[a] as readonly Muscle[]).includes(m))!
      if (rested(m) >= 1) areaShare.set(area, (areaShare.get(area) ?? 0) + share)
    }
    const recovery = weight ? sum / weight : 1
    const restedAreas = [...areaShare].sort((a, b) => b[1] - a[1]).map(([a]) => a)
    // Earlier in the saved order wins unless clearly less rested.
    if (!best || recovery > best.recovery + 0.1) best = { plan, recovery, rested: restedAreas }
  }
  return best
}
