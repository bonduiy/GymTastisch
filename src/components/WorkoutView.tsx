import { useLiveQuery } from 'dexie-react-hooks'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  activeWorkout,
  dayKey,
  db,
  estimate1RM,
  lastSessionSets,
  uid,
  workoutNow,
  type Exercise,
  type Workout,
  type WorkoutSet,
} from '../db'
import { beep, setKeepAwake, unlockAudio } from '../device'
import { clock, DEFAULT_HOLD_SECONDS, formatSeconds, isHold, isHoldSet, isOneSided } from '../hold'
import { useI18n } from '../i18n'
import { scrollToTop, useNav } from '../nav'
import { exerciseName } from '../seed'
import { isBodyweight, judgeFirstSet, nextWeight, stepFor, usesProgression, type Verdict } from '../progression'
import { formatWeight, fromUnit, offPoundGrid, snapToStep, toUnit, unitFor, type WeightUnit } from '../units'
import { useSettings } from '../settings'
import { ask } from './Dialog'
import { ExercisePicker } from './ExercisePicker'
import { Icon } from './Icon'
import { StartScreen } from './Plans'
import { WorkoutComplete } from './Summary'
import { useRest } from './RestTimer'
import { TipsChip } from './Tips'
import { ExerciseThumb, fmt, setLabel, setText, Sheet, Stepper, WeightStepper } from './ui'
import { cardioMetric, DEFAULT_MINUTES, isCardio, isTimed, METRIC_INFO } from '../cardio'

export function WorkoutView() {
  const { t } = useI18n()
  const { settings } = useSettings()
  const { stop } = useRest()
  const workout = useLiveQuery(activeWorkout, [], null)
  const plan = useLiveQuery(async () => (workout?.planId ? db.plans.get(workout.planId) : undefined), [workout?.planId])
  const [picking, setPicking] = useState(false)
  const [summaryId, setSummaryId] = useState<string>()
  const [focusId, setFocusId] = useState<string>()
  const doneIds = useLiveQuery(
    async () =>
      workout ? new Set((await db.sets.where('workoutId').equals(workout.id).toArray()).map((s) => s.exerciseId)) : undefined,
    [workout?.id],
  )

  useEffect(() => {
    setKeepAwake(!!workout && settings.keepAwake)
  }, [workout, settings.keepAwake])

  // A fresh workout goes straight to picking the first exercise.
  const autoOpened = useRef<string>(undefined)
  useEffect(() => {
    if (workout && !workout.exerciseIds.length && autoOpened.current !== workout.id) {
      autoOpened.current = workout.id
      if (Date.now() - (workout.trackedAt ?? workout.startedAt) < 5000) setPicking(true)
    }
  }, [workout])

  if (workout === null) return null // loading

  const summary = summaryId && <WorkoutComplete workoutId={summaryId} onClose={() => setSummaryId(undefined)} />

  if (!workout)
    return (
      <>
        <StartScreen />
        {summary}
      </>
    )

  const addExercise = async (id: string) => {
    setPicking(false)
    if (!workout.exerciseIds.includes(id)) {
      await db.workouts.update(workout.id, { exerciseIds: [...workout.exerciseIds, id] })
    }
  }

  const open = (id?: string) => {
    setFocusId(id)
    scrollToTop()
  }

  if (focusId && workout.exerciseIds.includes(focusId)) {
    return <ExerciseFocus key={focusId} workout={workout} exerciseId={focusId} onBack={() => open(undefined)} />
  }

  const finish = async () => {
    const count = await db.sets.where('workoutId').equals(workout.id).count()
    // Nothing added at all: drop it. Exercises without sets are kept so weights can be added later.
    if (!count && !workout.exerciseIds.length) {
      await db.workouts.delete(workout.id)
    } else {
      if (!(await ask(t('finishConfirm'), { confirmLabel: t('finish') }))) return
      await db.transaction('rw', db.workouts, db.restdays, async () => {
        await db.workouts.update(workout.id, { endedAt: workoutNow(workout) })
        // One workout per day: it replaces an entry logged for the same day, or a rest day.
        await db.restdays.delete(dayKey(new Date(workout.startedAt)))
        const day = new Date(workout.startedAt)
        const from = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()
        const to = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime()
        await db.workouts
          .where('startedAt')
          .between(from, to)
          .filter((w) => !!w.logged)
          .delete()
      })
      if (count) setSummaryId(workout.id)
      scrollToTop()
    }
    stop()
  }

  const discard = async () => {
    if (!(await ask(t('discardConfirm'), { confirmLabel: t('delete'), danger: true }))) return
    await db.transaction('rw', db.workouts, db.sets, async () => {
      await db.sets.where('workoutId').equals(workout.id).delete()
      await db.workouts.delete(workout.id)
    })
    stop()
  }

  return (
    <div className="page">
      <header className="page-head workout-head">
        <div className="min0">
          {workout.trackedAt ? <DayLabel date={workout.startedAt} /> : <Elapsed since={workout.startedAt} />}
          <h1 className="clamp">{plan?.name ?? t('freeWorkout')}</h1>
        </div>
        <button className="btn primary small" onClick={finish}>
          <Icon name="check" size={18} /> {t('finish')}
        </button>
      </header>

      {workout.exerciseIds.length > 0 && (
        <>
          <WorkoutProgress
            done={workout.exerciseIds.filter((id) => doneIds?.has(id)).length}
            total={workout.exerciseIds.length}
          />
          {!doneIds?.size && <p className="muted small overview-hint">{t('overviewHint')}</p>}
          <ul className="list">
            {workout.exerciseIds.map((id) => (
              <ExerciseRow key={id} workout={workout} exerciseId={id} onOpen={() => open(id)} />
            ))}
          </ul>
        </>
      )}

      {workout.exerciseIds.length > 0 && workout.exerciseIds.every((id) => doneIds?.has(id)) && (
        <section className="all-done">
          <span className="done-dot">
            <Icon name="check" size={16} />
          </span>
          <strong className="grow">{t('allDone')}</strong>
          <button className="btn primary small" onClick={finish}>
            {t('finish')}
          </button>
        </section>
      )}

      <button className="btn secondary full add-ex" onClick={() => setPicking(true)}>
        <Icon name="plus" size={18} /> {t('addExercise')}
      </button>
      <button className="btn ghost full danger-text" onClick={discard}>
        {t('discardWorkout')}
      </button>

      {picking && (
        <Sheet title={t('addExercise')} onClose={() => setPicking(false)}>
          <ExercisePicker selected={workout.exerciseIds} onPick={addExercise} />
        </Sheet>
      )}
    </div>
  )
}

function WorkoutProgress({ done, total }: { done: number; total: number }) {
  const { t } = useI18n()
  return (
    <div className="workout-progress">
      <div
        className="workout-progress-bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        aria-label={t('exercisesDone', { done, total })}
      >
        <span style={{ width: `${(done / total) * 100}%` }} />
      </div>
      <span className="small muted">{t('exercisesDone', { done, total })}</span>
    </div>
  )
}

function DayLabel({ date }: { date: number }) {
  const { lang } = useI18n()
  return (
    <span className="eyebrow">
      <Icon name="calendar" size={14} />{' '}
      {new Date(date).toLocaleDateString(lang === 'de' ? 'de-DE' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}
    </span>
  )
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  // Running clock: m:ss, from one hour on h:mm:ss.
  const total = Math.max(0, Math.floor((now - since) / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const sec = String(total % 60).padStart(2, '0')
  return (
    <span className="eyebrow elapsed">
      <Icon name="clock" size={14} /> {h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`}
    </span>
  )
}

/** One line per exercise in the workout overview; tap to open it. */
function ExerciseRow({ workout, exerciseId, onOpen }: { workout: Workout; exerciseId: string; onOpen: () => void }) {
  const { t, lang } = useI18n()
  const exercise = useLiveQuery(() => db.exercises.get(exerciseId), [exerciseId])
  const sets = useLiveQuery(
    () => db.sets.where({ workoutId: workout.id, exerciseId }).sortBy('createdAt'),
    [workout.id, exerciseId],
  )
  if (!exercise || !sets) return null
  const bw = isBodyweight(exercise)
  const weight = sets.at(-1)?.weight ?? exercise.workingWeight
  const cardio = isCardio(exercise)
  const hold = isHold(exercise)
  const unit = unitFor(exercise)
  const weightText = cardio || hold
    ? undefined
    : weight === undefined
      ? undefined
      : weight > 0
        ? formatWeight(weight, unit, lang)
        : bw
          ? t('bodyweightShort')
          : '0 kg'
  const done = sets.length > 0

  return (
    <li>
      <button className={`list-item ex-row ${done ? 'done' : ''}`} onClick={onOpen}>
        <ExerciseThumb exercise={exercise} />
        <span className="grow min0">
          <span className="clamp block ex-row-name">{exerciseName(exercise, t)}</span>
          <span className="muted small">
            {!done
              ? t('notStarted')
              : cardio || hold
                ? sets.map((s) => setLabel(s, exercise, t, lang)).join(' · ')
                : sets.length === 1
                  ? t('oneSet')
                  : t('nSets', { n: sets.length })}
            {weightText && ` · ${weightText}`}
          </span>
        </span>
        {done ? (
          <span className="done-dot">
            <Icon name="check" size={16} />
          </span>
        ) : (
          <Icon name="chevronRight" size={18} className="chev" />
        )}
      </button>
    </li>
  )
}

interface FocusProps {
  workout: Workout
  exerciseId: string
  onBack: () => void
}

/** Focused page for one exercise: cardio logs time, holds seconds, everything else weight and reps. */
function ExerciseFocus(props: FocusProps) {
  const exercise = useLiveQuery(() => db.exercises.get(props.exerciseId), [props.exerciseId])
  if (!exercise) return null
  if (isCardio(exercise)) return <CardioFocus {...props} exercise={exercise} />
  if (isHold(exercise)) return <HoldFocus {...props} exercise={exercise} />
  return <StrengthFocus {...props} exercise={exercise} />
}

/** Wraps handlers so each runs once at a time: a quick double tap does not save the same set twice. */
function useGuard() {
  const busy = useRef(false)
  return useCallback(
    <A extends unknown[]>(fn: (...args: A) => Promise<void>) =>
      async (...args: A) => {
        if (busy.current) return
        busy.current = true
        try {
          await fn(...args)
        } finally {
          busy.current = false
        }
      },
    [],
  )
}

/** Removes the exercise and its sets from the workout. */
async function removeFromWorkout(
  workout: Workout,
  exerciseId: string,
  hasSets: boolean,
  confirmText: string,
  confirmLabel: string,
) {
  if (hasSets && !(await ask(confirmText, { confirmLabel: confirmLabel, danger: true }))) return false
  await db.transaction('rw', db.workouts, db.sets, async () => {
    await db.sets.where({ workoutId: workout.id, exerciseId }).delete()
    await db.workouts.update(workout.id, { exerciseIds: workout.exerciseIds.filter((x) => x !== exerciseId) })
  })
  return true
}

function FocusHeader({ exerciseId, onBack }: { exerciseId: string; onBack: () => void }) {
  const { t } = useI18n()
  const { openExercise } = useNav()
  return (
    <header className="page-head">
      <button className="btn ghost small back" onClick={onBack}>
        <Icon name="chevronLeft" size={20} /> {t('workoutOverview')}
      </button>
      <button className="icon-btn muted" onClick={() => openExercise(exerciseId)} aria-label={t('progress')}>
        <Icon name="chart" size={20} />
      </button>
    </header>
  )
}

/** Weight is set once, then each set only asks for reps. */
function StrengthFocus({ workout, exerciseId, onBack, exercise }: FocusProps & { exercise: Exercise }) {
  const { t, lang } = useI18n()
  const { settings } = useSettings()
  const rest = useRest()
  const sets = useLiveQuery(
    () => db.sets.where({ workoutId: workout.id, exerciseId }).sortBy('createdAt'),
    [workout.id, exerciseId],
  )
  // For an earlier day, compare with the session before that day.
  const before = workout.trackedAt ? workout.startedAt : undefined
  const previous = useLiveQuery(() => lastSessionSets(exerciseId, workout.id, before), [exerciseId, workout.id, before])

  const [weight, setWeight] = useState<number>()
  const [reps, setReps] = useState<number>()
  const [editingWeight, setEditingWeight] = useState(false)
  const [editing, setEditing] = useState<WorkoutSet>()
  const [pr, setPr] = useState(false)
  const [beat, setBeat] = useState<string>()
  const [suggestion, setSuggestion] = useState<{ verdict: Verdict; reps: number; weight: number; next: number }>()
  const guard = useGuard()

  // Weight: today's last set, else the saved working weight, else last time.
  useEffect(() => {
    if (!sets || !previous || !exercise || weight !== undefined) return
    const unit = unitFor(exercise)
    const w = sets.at(-1)?.weight ?? exercise.workingWeight ?? previous[0]?.weight ?? (isBodyweight(exercise) ? 0 : 20)
    // A kg weight from before the exercise used pounds goes to the nearest stack position.
    setWeight(
      unit === 'lb' && offPoundGrid(w)
        ? fromUnit(snapToStep(toUnit(w, unit), stepFor(exercise, settings.weightStep)), unit)
        : w,
    )
  }, [sets, previous, exercise, weight, settings.weightStep])

  // Reps: what you did in the same set last time, else today's last set, else the bottom of the range.
  const setIndex = sets?.length ?? 0
  useEffect(() => {
    if (!sets || !previous) return
    setReps(previous[setIndex]?.reps ?? sets.at(-1)?.reps ?? previous.at(-1)?.reps ?? settings.repMin)
  }, [setIndex, sets, previous, settings.repMin])

  if (!sets || !previous || weight === undefined || reps === undefined) return null
  const progression = usesProgression(exercise)
  const step = stepFor(exercise, settings.weightStep)
  const bw = isBodyweight(exercise)
  const unit = unitFor(exercise)
  const label = (w: number, r: number) => setText(w, r, lang, bw ? t('bodyweightShort') : '0 kg', unit)
  // First time ever: ask for the weight once, nothing else.
  const needsWeight = progression && !bw && exercise.workingWeight === undefined && !sets.length && !previous.length

  const saveSet = guard(async () => {
    unlockAudio()
    const best = await bestEstimate(exerciseId)
    const isFirst = sets.length === 0
    const createdAt = workoutNow(workout)
    await db.sets.add({ id: uid(), workoutId: workout.id, exerciseId, weight, reps, createdAt })
    if (!workout.trackedAt) rest.start(exercise.restSeconds ?? settings.defaultRest)
    setEditingWeight(false)
    // A workout for an earlier day only sets next time's weight if nothing newer was logged since.
    const newer = workout.trackedAt
      ? await db.sets
          .where('[exerciseId+createdAt]')
          .between([exerciseId, createdAt], [exerciseId, Infinity], false)
          .filter((s) => s.workoutId !== workout.id)
          .count()
      : 0
    if (isFirst && progression && !newer) {
      // Only the first set decides the weight for next time.
      // The suggestion is saved right away, so it holds even if the prompt is closed or the page is left.
      const verdict = judgeFirstSet(reps, settings.repMin, settings.repMax)
      const next = nextWeight(exercise, weight, verdict, settings.weightStep)
      const adjusts = verdict !== 'keep' && !(bw && weight === 0)
      await db.exercises.update(exerciseId, { workingWeight: adjusts ? next : weight })
      setSuggestion({ verdict, reps, weight, next })
    }
    if (best > 0 && weight > 0 && estimate1RM(weight, reps) > best) {
      setPr(true)
      setTimeout(() => setPr(false), 4000)
    } else {
      // Small wins count: compare with the same set last time.
      const prev = previous[sets.length]
      const msg = !prev
        ? undefined
        : weight > prev.weight
          ? t('beatWeight', { kg: formatWeight(weight - prev.weight, unit, lang) })
          : weight === prev.weight && reps > prev.reps
            ? t('beatReps', { n: reps - prev.reps })
            : undefined
      if (msg) {
        setBeat(msg)
        setTimeout(() => setBeat(undefined), 3500)
      }
    }
  })

  const remove = async () => {
    if (await removeFromWorkout(workout, exerciseId, sets.length > 0, t('removeExerciseConfirm'), t('remove'))) onBack()
  }

  return (
    <div className="page focus">
      <FocusHeader exerciseId={exerciseId} onBack={onBack} />

      <div className="focus-hero">
        <ExerciseThumb exercise={exercise} className="focus-img" />
        <div className="min0">
          <h1 className="focus-title">{exerciseName(exercise, t)}</h1>
          <div className="meta-row">
            {progression && (
              <span className="meta-chip goal">
                <Icon name="target" size={15} /> {t('goal')} {settings.repMin}–{settings.repMax} {t('reps')}
              </span>
            )}
            <TipsChip exercise={exercise} />
          </div>
        </div>
      </div>
      {exercise.notes && <p className="muted small">{exercise.notes}</p>}

      {needsWeight ? (
        <section className="card focus-card">
          <h2 className="focus-q">{t('startWeightTitle')}</h2>
          <p className="muted small">{t('startWeightHint')}</p>
          <WeightStepper exercise={exercise} label={t('weight')} value={weight} onChange={setWeight} step={step} />
          <button
            className="btn primary full big"
            onClick={() => db.exercises.update(exerciseId, { workingWeight: weight })}
          >
            {t('continue')} <Icon name="chevronRight" size={18} />
          </button>
        </section>
      ) : (
        <section className="card focus-card">
          <div className="set-head">
            <h2 className="focus-q">{t('setN', { n: sets.length + 1 })}</h2>
            <button className="weight-pill" onClick={() => setEditingWeight(!editingWeight)}>
              {weight > 0 ? formatWeight(weight, unit, lang) : bw ? t('bodyweightShort') : '0 kg'}
              {unit === 'lb' && weight > 0 && (
                <span className="weight-pill-alt">{fmt(toUnit(weight, unit), lang)} lb</span>
              )}
              <span className="weight-pill-action">
                <Icon name="pencil" size={13} /> {t('change')}
              </span>
            </button>
          </div>
          {editingWeight && (
            <WeightStepper
              exercise={exercise}
              label={t(bw ? 'addedWeight' : 'weight')}
              value={weight}
              onChange={setWeight}
              step={step}
            />
          )}
          <Stepper label={t('repsQuestion')} value={reps} onChange={setReps} step={1} />
          <button className="btn primary full big" onClick={saveSet}>
            <Icon name="check" size={20} /> {t('saveSetN', { n: sets.length + 1 })}
          </button>

          {pr && (
            <div className="pr-badge">
              <Icon name="trophy" size={18} /> {t('newPR')}
            </div>
          )}
          {beat && (
            <div className="beat-badge">
              <Icon name="trendUp" size={18} /> {beat}
            </div>
          )}
          {suggestion && (
            <ProgressionPrompt
              {...suggestion}
              step={step}
              bodyweight={bw}
              exercise={exercise}
              onDone={async (next) => {
                if (next !== undefined) await db.exercises.update(exerciseId, { workingWeight: next })
                setSuggestion(undefined)
              }}
            />
          )}
        </section>
      )}

      {!!sets.length && (
        <ol className="sets">
          {sets.map((s, i) => (
            <li key={s.id}>
              <button onClick={() => setEditing(s)}>
                <span className="set-no">{i + 1}</span>
                <span className="grow">{label(s.weight, s.reps)}</span>
                <Icon name="check" size={18} className="set-check" />
              </button>
            </li>
          ))}
        </ol>
      )}

      <p className="muted small last-time">
        <Icon name="history" size={15} />
        {previous.length
          ? `${t('lastTime')}: ${previous.map((s) => label(s.weight, s.reps)).join(' · ')}`
          : t('firstTime')}
      </p>

      {!!sets.length && (
        <button className="btn secondary full" onClick={onBack}>
          <Icon name="check" size={18} /> {t('exerciseDone')}
        </button>
      )}
      <button className="btn ghost full danger-text" onClick={remove}>
        {t('removeFromWorkout')}
      </button>

      {editing && <EditSetSheet set={editing} exercise={exercise} onClose={() => setEditing(undefined)} />}
    </div>
  )
}

/** Cardio: how long, plus one value that fits the machine (speed, incline, level or distance). */
function CardioFocus({ workout, exerciseId, onBack, exercise }: FocusProps & { exercise: Exercise }) {
  const { t, lang } = useI18n()
  const sets = useLiveQuery(
    () => db.sets.where({ workoutId: workout.id, exerciseId }).sortBy('createdAt'),
    [workout.id, exerciseId],
  )
  const before = workout.trackedAt ? workout.startedAt : undefined
  const previous = useLiveQuery(() => lastSessionSets(exerciseId, workout.id, before), [exerciseId, workout.id, before])
  const metric = cardioMetric(exercise)
  const info = metric && METRIC_INFO[metric]

  const [minutes, setMinutes] = useState<number>()
  const [value, setValue] = useState<number>()
  const [editing, setEditing] = useState<WorkoutSet>()
  const [beat, setBeat] = useState<string>()
  const guard = useGuard()

  // Start from the same round last time, else today's last round, else a sensible default.
  const setIndex = sets?.length ?? 0
  useEffect(() => {
    if (!sets || !previous) return
    const prev = previous.filter(isTimed)
    const from = prev[setIndex] ?? sets.at(-1) ?? prev.at(-1)
    setMinutes(from?.minutes ?? DEFAULT_MINUTES)
    setValue(from?.value ?? info?.start ?? 0)
  }, [setIndex, sets, previous, info])

  if (!sets || !previous || minutes === undefined || value === undefined) return null
  const prevTimed = previous.filter(isTimed)

  const save = guard(async () => {
    await db.sets.add({
      id: uid(),
      workoutId: workout.id,
      exerciseId,
      weight: 0,
      reps: 0,
      minutes,
      value: metric ? value : undefined,
      createdAt: workoutNow(workout),
    })
    const prev = prevTimed[sets.length]
    if (prev?.minutes !== undefined && minutes > prev.minutes) {
      setBeat(t('beatMinutes', { n: fmt(minutes - prev.minutes, lang) }))
      setTimeout(() => setBeat(undefined), 3500)
    }
  })

  const remove = async () => {
    if (await removeFromWorkout(workout, exerciseId, sets.length > 0, t('removeExerciseConfirm'), t('remove'))) onBack()
  }

  return (
    <div className="page focus">
      <FocusHeader exerciseId={exerciseId} onBack={onBack} />

      <div className="focus-hero">
        <ExerciseThumb exercise={exercise} className="focus-img" />
        <div className="min0">
          <h1 className="focus-title">{exerciseName(exercise, t)}</h1>
          <div className="meta-row">
            <TipsChip exercise={exercise} />
          </div>
        </div>
      </div>
      {exercise.notes && <p className="muted small">{exercise.notes}</p>}

      <section className="card focus-card">
        <h2 className="focus-q">{t(sets.length ? 'cardioMore' : 'cardioLog')}</h2>
        <Stepper label={t('durationMin')} value={minutes} onChange={setMinutes} step={1} />
        {metric && info && (
          <Stepper
            label={`${t(`metric_${metric}`)}${info.unit ? ` (${info.unit})` : ''}`}
            value={value}
            onChange={setValue}
            step={info.step}
          />
        )}
        <button className="btn primary full big" onClick={save} disabled={minutes <= 0}>
          <Icon name="check" size={20} /> {t('save')}
        </button>
        {beat && (
          <div className="beat-badge">
            <Icon name="trendUp" size={18} /> {beat}
          </div>
        )}
      </section>

      {!!sets.length && (
        <ol className="sets">
          {sets.map((s, i) => (
            <li key={s.id}>
              <button onClick={() => setEditing(s)}>
                <span className="set-no">{i + 1}</span>
                <span className="grow">{setLabel(s, exercise, t, lang)}</span>
                <Icon name="check" size={18} className="set-check" />
              </button>
            </li>
          ))}
        </ol>
      )}

      <p className="muted small last-time">
        <Icon name="history" size={15} />
        {previous.length
          ? `${t('lastTime')}: ${previous.map((s) => setLabel(s, exercise, t, lang)).join(' · ')}`
          : t('firstTime')}
      </p>

      {!!sets.length && (
        <button className="btn secondary full" onClick={onBack}>
          <Icon name="check" size={18} /> {t('exerciseDone')}
        </button>
      )}
      <button className="btn ghost full danger-text" onClick={remove}>
        {t('removeFromWorkout')}
      </button>

      {editing && <EditSetSheet set={editing} exercise={exercise} onClose={() => setEditing(undefined)} />}
    </div>
  )
}

const holdKey = (workoutId: string, exerciseId: string) => `gymtastisch.hold.${workoutId}.${exerciseId}`

/** Start time of a running hold, kept so the stopwatch survives leaving the page or a reload. */
function loadHoldStart(key: string) {
  try {
    const v = Number(localStorage.getItem(key))
    return v > 0 ? v : undefined
  } catch {
    return undefined
  }
}

function saveHoldStart(key: string, at?: number) {
  try {
    if (at) localStorage.setItem(key, String(at))
    else localStorage.removeItem(key)
  } catch {
    // ignore
  }
}

/** Isometric hold: a stopwatch measures how long you hold, with optional extra weight. */
function HoldFocus({ workout, exerciseId, onBack, exercise }: FocusProps & { exercise: Exercise }) {
  const { t, lang } = useI18n()
  const { settings } = useSettings()
  const rest = useRest()
  const sets = useLiveQuery(
    () => db.sets.where({ workoutId: workout.id, exerciseId }).sortBy('createdAt'),
    [workout.id, exerciseId],
  )
  const before = workout.trackedAt ? workout.startedAt : undefined
  const previous = useLiveQuery(() => lastSessionSets(exerciseId, workout.id, before), [exerciseId, workout.id, before])

  const key = holdKey(workout.id, exerciseId)
  const [startedAt, setStartedAt] = useState(() => loadHoldStart(key))
  const [now, setNow] = useState(Date.now())
  const [weight, setWeight] = useState<number>()
  const [seconds, setSeconds] = useState<number>()
  const [editingWeight, setEditingWeight] = useState(false)
  // A workout for an earlier day can't be timed live.
  const [manual, setManual] = useState(!!workout.trackedAt)
  const [editing, setEditing] = useState<WorkoutSet>()
  const [beat, setBeat] = useState<string>()
  const beeped = useRef(false)
  const guard = useGuard()

  // Extra weight: today's last set, else the saved weight, else last time, else none.
  useEffect(() => {
    if (!sets || !previous || weight !== undefined) return
    setWeight(sets.at(-1)?.weight ?? exercise.workingWeight ?? previous[0]?.weight ?? 0)
  }, [sets, previous, exercise, weight])

  const setIndex = sets?.length ?? 0
  const prevHolds = previous?.filter(isHoldSet) ?? []
  // The same set last time is the time to beat.
  const target = prevHolds[setIndex]?.seconds ?? prevHolds.at(-1)?.seconds
  useEffect(() => {
    if (!sets || !previous) return
    setSeconds(target ?? sets.at(-1)?.seconds ?? DEFAULT_HOLD_SECONDS)
  }, [setIndex, sets, previous, target])

  const elapsed = startedAt ? Math.max(0, (now - startedAt) / 1000) : 0
  useEffect(() => {
    if (!startedAt) return
    beeped.current = false
    const id = setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(id)
  }, [startedAt])
  // One beep when you hold longer than last time.
  useEffect(() => {
    if (startedAt && target && elapsed >= target && !beeped.current) {
      beeped.current = true
      beep()
    }
  }, [startedAt, target, elapsed])

  if (!sets || !previous || weight === undefined || seconds === undefined) return null
  const step = stepFor(exercise, settings.weightStep)
  const unit = unitFor(exercise)
  const running = !!startedAt

  const save = guard(async (secs: number) => {
    unlockAudio()
    await db.sets.add({
      id: uid(),
      workoutId: workout.id,
      exerciseId,
      weight,
      reps: 0,
      seconds: secs,
      createdAt: workoutNow(workout),
    })
    // Next time starts with the same extra weight.
    if (weight !== exercise.workingWeight) await db.exercises.update(exerciseId, { workingWeight: weight })
    if (!workout.trackedAt) rest.start(exercise.restSeconds ?? settings.defaultRest)
    setEditingWeight(false)
    const prev = prevHolds[sets.length]
    if (prev?.seconds !== undefined && prev.weight <= weight && secs > prev.seconds) {
      setBeat(t('beatSeconds', { n: secs - prev.seconds }))
      setTimeout(() => setBeat(undefined), 3500)
    } else if (prev && weight > prev.weight) {
      setBeat(t('beatWeight', { kg: formatWeight(weight - prev.weight, unit, lang) }))
      setTimeout(() => setBeat(undefined), 3500)
    }
  })

  const start = () => {
    unlockAudio()
    rest.stop()
    const at = Date.now()
    saveHoldStart(key, at)
    setNow(at)
    setStartedAt(at)
  }

  const stopAndSave = async () => {
    const secs = Math.round((Date.now() - (startedAt ?? Date.now())) / 1000)
    saveHoldStart(key)
    setStartedAt(undefined)
    if (secs > 0) await save(secs)
  }

  const cancel = () => {
    saveHoldStart(key)
    setStartedAt(undefined)
  }

  const remove = async () => {
    saveHoldStart(key)
    if (await removeFromWorkout(workout, exerciseId, sets.length > 0, t('removeExerciseConfirm'), t('remove'))) onBack()
  }

  return (
    <div className="page focus">
      <FocusHeader exerciseId={exerciseId} onBack={onBack} />

      <div className="focus-hero">
        <ExerciseThumb exercise={exercise} className="focus-img" />
        <div className="min0">
          <h1 className="focus-title">{exerciseName(exercise, t)}</h1>
          <div className="meta-row">
            {isOneSided(exercise) && (
              <span className="meta-chip goal">
                <Icon name="target" size={15} /> {t('holdOneSide')}
              </span>
            )}
            <TipsChip exercise={exercise} />
          </div>
        </div>
      </div>
      {exercise.notes && <p className="muted small">{exercise.notes}</p>}

      <section className="card focus-card">
        <div className="set-head">
          <h2 className="focus-q">{t('setN', { n: sets.length + 1 })}</h2>
          <button className="weight-pill" onClick={() => setEditingWeight(!editingWeight)}>
            {weight > 0 ? formatWeight(weight, unit, lang) : t('bodyweightShort')}
            {unit === 'lb' && weight > 0 && <span className="weight-pill-alt">{fmt(toUnit(weight, unit), lang)} lb</span>}
            <span className="weight-pill-action">
              <Icon name="pencil" size={13} /> {t('change')}
            </span>
          </button>
        </div>
        {editingWeight && (
          <WeightStepper exercise={exercise} label={t('addedWeight')} value={weight} onChange={setWeight} step={step} />
        )}

        {manual ? (
          <>
            <Stepper label={t('holdSeconds')} value={seconds} onChange={setSeconds} step={5} />
            <button className="btn primary full big" onClick={() => save(seconds)} disabled={seconds <= 0}>
              <Icon name="check" size={20} /> {t('saveSetN', { n: sets.length + 1 })}
            </button>
          </>
        ) : (
          <>
            <div className={`hold-clock ${running ? 'running' : ''} ${target && elapsed >= target ? 'beaten' : ''}`}>
              {clock(elapsed)}
            </div>
            <p className="muted small hold-target">
              {target && elapsed >= target ? t('holdBeaten') : target ? t('holdTarget', { time: formatSeconds(target) }) : ' '}
            </p>
            {running ? (
              <>
                <button className="btn primary full big" onClick={stopAndSave}>
                  <Icon name="check" size={20} /> {t('holdStop')}
                </button>
                <button className="btn ghost full" onClick={cancel}>
                  {t('cancel')}
                </button>
              </>
            ) : (
              <>
                <button className="btn primary full big" onClick={start}>
                  <Icon name="clock" size={20} /> {t('holdStart')}
                </button>
                <button className="btn ghost full" onClick={() => setManual(true)}>
                  <Icon name="pencil" size={16} /> {t('holdManual')}
                </button>
              </>
            )}
          </>
        )}
        {beat && (
          <div className="beat-badge">
            <Icon name="trendUp" size={18} /> {beat}
          </div>
        )}
      </section>

      {!!sets.length && (
        <ol className="sets">
          {sets.map((s, i) => (
            <li key={s.id}>
              <button onClick={() => setEditing(s)}>
                <span className="set-no">{i + 1}</span>
                <span className="grow">{setLabel(s, exercise, t, lang)}</span>
                <Icon name="check" size={18} className="set-check" />
              </button>
            </li>
          ))}
        </ol>
      )}

      <p className="muted small last-time">
        <Icon name="history" size={15} />
        {previous.length
          ? `${t('lastTime')}: ${previous.map((s) => setLabel(s, exercise, t, lang)).join(' · ')}`
          : t('firstTime')}
      </p>

      {!!sets.length && !running && (
        <button className="btn secondary full" onClick={onBack}>
          <Icon name="check" size={18} /> {t('exerciseDone')}
        </button>
      )}
      <button className="btn ghost full danger-text" onClick={remove}>
        {t('removeFromWorkout')}
      </button>

      {editing && <EditSetSheet set={editing} exercise={exercise} onClose={() => setEditing(undefined)} />}
    </div>
  )
}

/**
 * Shown after the first set. The suggested weight for the next workout (never this one) is already saved;
 * closing the prompt keeps what it shows, only "keep" goes back to today's weight.
 */
function ProgressionPrompt({
  verdict,
  reps,
  weight,
  next,
  step,
  bodyweight,
  exercise,
  onDone,
}: {
  verdict: Verdict
  reps: number
  weight: number
  next: number
  step: number
  bodyweight: boolean
  exercise: Exercise
  onDone: (next?: number) => void
}) {
  const { t, lang } = useI18n()
  const { settings } = useSettings()
  const unit: WeightUnit = unitFor(exercise)
  const w = (kg: number) => formatWeight(kg, unit, lang)
  const [value, setValue] = useState(next)
  const done = useRef(onDone)
  useEffect(() => {
    done.current = onDone
  })
  // Without extra weight there is nothing to adjust: just say how it went.
  const infoOnly = verdict === 'keep' || (bodyweight && weight === 0)

  useEffect(() => {
    if (!infoOnly) return
    const id = setTimeout(() => done.current(), verdict === 'keep' ? 6000 : 10000)
    return () => clearTimeout(id)
  }, [infoOnly, verdict])

  if (infoOnly) {
    const text =
      verdict === 'keep'
        ? bodyweight && weight === 0
          ? t('progKeepBw', { reps })
          : t('progKeep', { reps, weight: w(weight) })
        : t(verdict === 'up' ? 'bwUp' : 'bwDown', { reps })
    return (
      <button className={`prog prog-keep ${verdict === 'keep' ? '' : `prog-${verdict}`}`} onClick={() => onDone()}>
        {text}
      </button>
    )
  }
  const up = verdict === 'up'
  return (
    <Sheet title={t(up ? 'progUpTitle' : 'progDownTitle')} onClose={() => onDone(value)}>
      <p className="muted">{t(up ? 'progUpWhy' : 'progDownWhy', { reps, min: settings.repMin, max: settings.repMax })}</p>
      <div className={`prog-compare prog-${verdict}`}>
        <div className="prog-col">
          <span className="prog-when">{t('progToday')}</span>
          <strong className="prog-num">{w(weight)}</strong>
          {unit === 'lb' && <span className="prog-alt">{fmt(toUnit(weight, 'lb'), lang)} lb</span>}
        </div>
        <span className="prog-arrow">
          <Icon name={up ? 'trendUp' : 'trendDown'} size={22} />
        </span>
        <div className="prog-col next">
          <span className="prog-when">{t('progNext')}</span>
          <strong className="prog-num">{w(value)}</strong>
          {unit === 'lb' && <span className="prog-alt">{fmt(toUnit(value, 'lb'), lang)} lb</span>}
        </div>
      </div>
      <p className="prog-note">
        <Icon name="clock" size={16} />
        {t('progStays', { weight: w(weight) })}
      </p>
      <WeightStepper exercise={exercise} label={t('progAdjust')} value={value} onChange={setValue} step={step} />
      <button className="btn primary full big" onClick={() => onDone(value)}>
        {t('applyNext', { weight: w(value) })}
      </button>
      <button className="btn ghost full" onClick={() => onDone(weight)}>
        {t('keepWeight', { weight: w(weight) })}
      </button>
    </Sheet>
  )
}

async function bestEstimate(exerciseId: string) {
  const all = await db.sets.where('exerciseId').equals(exerciseId).toArray()
  return all.reduce((m, s) => Math.max(m, estimate1RM(s.weight, s.reps)), 0)
}

export function EditSetSheet({ set, exercise, onClose }: { set: WorkoutSet; exercise?: Exercise; onClose: () => void }) {
  const { t } = useI18n()
  const { settings } = useSettings()
  const [weight, setWeight] = useState(set.weight)
  const [reps, setReps] = useState(set.reps)
  const [minutes, setMinutes] = useState(set.minutes ?? 0)
  const [value, setValue] = useState(set.value ?? 0)
  const [seconds, setSeconds] = useState(set.seconds ?? 0)
  const timed = isTimed(set)
  const hold = isHoldSet(set)
  const metric = exercise && cardioMetric(exercise)
  return (
    <Sheet title={`${t('editSet')}${exercise ? ` · ${exerciseName(exercise, t)}` : ''}`} onClose={onClose}>
      {timed ? (
        <div className="entry">
          <Stepper label={t('durationMin')} value={minutes} onChange={setMinutes} step={1} />
          {metric && (
            <Stepper
              label={`${t(`metric_${metric}`)}${METRIC_INFO[metric].unit ? ` (${METRIC_INFO[metric].unit})` : ''}`}
              value={value}
              onChange={setValue}
              step={METRIC_INFO[metric].step}
            />
          )}
        </div>
      ) : (
        <div className="entry">
          <WeightStepper
            exercise={exercise}
            label={t(hold || (exercise && isBodyweight(exercise)) ? 'addedWeight' : 'weight')}
            value={weight}
            onChange={setWeight}
            step={exercise ? stepFor(exercise, settings.weightStep) : settings.weightStep}
          />
          {hold ? (
            <Stepper label={t('holdSeconds')} value={seconds} onChange={setSeconds} step={5} />
          ) : (
            <Stepper label={t('reps')} value={reps} onChange={setReps} step={1} />
          )}
        </div>
      )}
      <button
        className="btn primary full"
        onClick={async () => {
          await db.sets.update(
            set.id,
            timed ? { minutes, value: metric ? value : set.value } : hold ? { weight, seconds } : { weight, reps },
          )
          onClose()
        }}
      >
        {t('save')}
      </button>
      <button
        className="btn ghost full danger-text"
        onClick={async () => {
          await db.sets.delete(set.id)
          onClose()
        }}
      >
        {t('deleteSet')}
      </button>
    </Sheet>
  )
}
