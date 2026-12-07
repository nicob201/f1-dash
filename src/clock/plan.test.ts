import calendar from '../sources/__fixtures__/calendar-2026.json'
import { parseCalendar } from '../sources/jolpica'
import { planDownloads } from './plan'

// Abu Dabi: clasificación 2026-12-05T14:00Z, carrera 2026-12-06T13:00Z.
const sessions = parseCalendar(calendar).sessions
  .filter((s) => s.round === 23)
  .map((s) => (s.kind === 'quali' ? { ...s, openf1Key: 11432 } : s))

const synced = (now: Date) => new Map([[2026, now], [2027, now]])
const plan = (iso: string, have: string[] = [], over: Partial<Parameters<typeof planDownloads>[0]> = {}) => {
  const now = new Date(iso)
  // Los tiempos de la clasificación se dan por completos: tienen sus propios tests abajo.
  return planDownloads({ sessions, have: new Set([...have, '2026:23:quali-times']), calendarSyncedAt: synced(now), now, ...over })
}
const jobs = (iso: string, have: string[] = [], over: Partial<Parameters<typeof planDownloads>[0]> = {}) =>
  plan(iso, have, over).jobs.map((j) => `${j.source}:${j.dataset}:${'round' in j ? j.round : j.season}`)

const QUALI = '2026:23:quali'
const CHAIN = ['race', 'standings-drivers', 'standings-constructors', 'pit-stops']

it('la clasificación se pide desde su fin nominal, cada 2 minutos', () => {
  expect(jobs('2026-12-05T14:59:00Z')).toEqual([])
  expect(jobs('2026-12-05T15:00:00Z')).toEqual(['jolpica:quali:23'])
  expect(jobs('2026-12-05T15:01:00Z')).toEqual([])
  expect(jobs('2026-12-05T15:02:00Z')).toEqual(['jolpica:quali:23'])
  expect(jobs('2026-12-05T15:00:00Z', [QUALI])).toEqual([])
})
it('el turno no depende de los segundos del cron', () => {
  expect(jobs('2026-12-05T15:02:41Z')).toEqual(['jolpica:quali:23'])
})
it('pasadas 6 h, cada 30; a las 72 h del inicio, nunca más', () => {
  expect(jobs('2026-12-05T21:02:00Z')).toEqual([])
  expect(jobs('2026-12-05T21:30:00Z')).toEqual(['jolpica:quali:23'])
  const raceDone = CHAIN.map((d) => `2026:23:${d}`) // si no, la carrera le gana el cupo
  expect(jobs('2026-12-08T13:30:00Z', raceDone)).toEqual(['jolpica:quali:23'])
  expect(jobs('2026-12-08T14:00:00Z', raceDone)).toEqual([])
})
it('la carrera va en fila', () => {
  const have = [QUALI]
  for (const dataset of CHAIN) {
    expect(jobs('2026-12-06T15:00:00Z', have)).toEqual([`jolpica:${dataset}:23`])
    have.push(`2026:23:${dataset}`)
  }
  expect(jobs('2026-12-06T15:00:00Z', have)).toEqual([])
})
it('la grilla: de 3 h antes a la largada, cada 5 minutos, con la clave de la clasificación', () => {
  expect(jobs('2026-12-06T09:55:00Z', [QUALI])).toEqual([])
  expect(plan('2026-12-06T10:00:00Z', [QUALI]).jobs).toEqual([
    { source: 'openf1', dataset: 'grid', season: 2026, round: 23, sessionKey: 11432 },
  ])
  expect(jobs('2026-12-06T10:02:00Z', [QUALI])).toEqual([])
  expect(jobs('2026-12-06T10:05:00Z', [QUALI])).toEqual(['openf1:grid:23'])
  expect(jobs('2026-12-06T13:00:00Z', [QUALI])).toEqual([])
  expect(jobs('2026-12-06T10:00:00Z', [QUALI, '2026:23:grid'])).toEqual([])
})
it('sin openf1Key no hay grilla', () => {
  const keyless = sessions.map((s) => ({ ...s, openf1Key: null }))
  expect(jobs('2026-12-06T10:00:00Z', [QUALI], { sessions: keyless })).toEqual([])
})
it('grilla y clasificación atrasada salen en el mismo minuto: una por fuente', () => {
  expect(jobs('2026-12-06T10:00:00Z').sort()).toEqual(['jolpica:quali:23', 'openf1:grid:23'])
})
it('en Jolpica gana la sesión que empezó más tarde', () => {
  expect(jobs('2026-12-06T15:00:00Z')).toEqual(['jolpica:race:23'])
})

describe('las paradas van últimas entre los datos de sesión', () => {
  const RACE_DONE = ['race', 'standings-drivers', 'standings-constructors'].map((d) => `2026:23:${d}`)

  it('una clasificación muy atrasada no espera a las paradas', () => {
    expect(jobs('2026-12-06T15:00:00Z', RACE_DONE)).toEqual(['jolpica:quali:23'])
  })
  it('fuera de ese turno, las paradas se piden igual', () => {
    expect(jobs('2026-12-06T15:02:00Z', RACE_DONE)).toEqual(['jolpica:pit-stops:23'])
  })
  it('pero le siguen ganando al calendario', () => {
    expect(jobs('2026-12-06T15:00:00Z', [QUALI, ...RACE_DONE], { calendarSyncedAt: new Map() })).toEqual(['jolpica:pit-stops:23'])
  })
})

describe('calendario', () => {
  const never = { calendarSyncedAt: new Map<number, Date>(), sessions: [] }

  it('cada 24 h, en minutos múltiplos de 10, primero el año en curso', () => {
    expect(jobs('2026-12-01T12:10:00Z', [], never)).toEqual(['jolpica:calendar:2026'])
    expect(jobs('2026-12-01T12:11:00Z', [], never)).toEqual([])
    const current = new Map([[2026, new Date('2026-12-01T12:10:00Z')]])
    expect(jobs('2026-12-01T12:20:00Z', [], { ...never, calendarSyncedAt: current })).toEqual(['jolpica:calendar:2027'])
  })
  it('vuelve a las 24 h', () => {
    const at = new Date('2026-12-01T12:10:00Z')
    const both = { ...never, calendarSyncedAt: synced(at) }
    expect(jobs('2026-12-02T12:00:00Z', [], both)).toEqual([])
    expect(jobs('2026-12-02T12:10:00Z', [], both)).toEqual(['jolpica:calendar:2026'])
  })
  it('un dato de sesión le gana', () => {
    expect(jobs('2026-12-05T15:00:00Z', [], { calendarSyncedAt: new Map() })).toEqual(['jolpica:quali:23'])
  })
})

describe('atrasados', () => {
  const late = (iso: string, have: string[] = []) => plan(iso, have).late.map((l) => `${l.round}:${l.dataset}`)

  it('la clasificación, pasadas 6 h de su fin nominal', () => {
    expect(late('2026-12-05T20:59:00Z')).toEqual([])
    expect(plan('2026-12-05T21:00:00Z').late).toEqual([
      { dataset: 'quali', season: 2026, round: 23, until: new Date('2026-12-08T14:00:00Z'), gaveUp: false },
    ])
    expect(late('2026-12-05T21:00:00Z', [QUALI])).toEqual([])
  })
  it('de la carrera, solo el primero de la fila que falta', () => {
    expect(late('2026-12-06T21:00:00Z', [QUALI])).toEqual(['23:race'])
    expect(late('2026-12-06T21:01:00Z', [QUALI, '2026:23:race'])).toEqual(['23:standings-drivers'])
    expect(late('2026-12-06T21:00:00Z', [QUALI, '2026:23:race', '2026:23:standings-drivers'])).toEqual(['23:standings-constructors'])
  })
  it('las paradas nunca', () => {
    const have = [QUALI, '2026:23:race', '2026:23:standings-drivers', '2026:23:standings-constructors']
    expect(late('2026-12-06T21:00:00Z', have)).toEqual([])
  })
  it('a las 72 h del inicio, el atraso pasa a abandono', () => {
    const at = (iso: string) => plan(iso, [QUALI]).late.map((l) => `${l.dataset}:${l.gaveUp}`)
    expect(at('2026-12-09T12:59:00Z')).toEqual(['race:false'])
    expect(at('2026-12-09T13:00:00Z')).toEqual(['race:true'])
    expect(plan('2026-12-09T13:00:00Z', [QUALI]).late[0]!.until).toEqual(new Date('2026-12-09T13:00:00Z'))
  })
})

describe('los tiempos que Jolpica no trajo', () => {
  const run = (iso: string, have: string[] = ['2026:23:quali']) => {
    const now = new Date(iso)
    return planDownloads({ sessions, have: new Set(have), calendarSyncedAt: synced(now), now })
  }
  const times = (iso: string, have?: string[]) => run(iso, have).jobs.filter((j) => j.dataset === 'quali-times')

  it('se le piden a OpenF1, cada 5 minutos, con la clave de la clasificación', () => {
    expect(times('2026-12-05T15:00:00Z')).toEqual([
      { source: 'openf1', dataset: 'quali-times', season: 2026, round: 23, sessionKey: 11432 },
    ])
    expect(times('2026-12-05T15:02:00Z')).toEqual([])
    expect(times('2026-12-05T15:05:00Z')).toHaveLength(1)
  })
  it('pasadas 6 h, cada 30; a las 72 h, nunca más', () => {
    expect(times('2026-12-05T21:05:00Z')).toEqual([])
    expect(times('2026-12-05T21:30:00Z')).toHaveLength(1)
    expect(times('2026-12-08T14:00:00Z')).toEqual([])
  })
  it('solo si la clasificación ya está y le faltan', () => {
    expect(times('2026-12-05T15:00:00Z', [])).toEqual([])
    expect(times('2026-12-05T15:00:00Z', ['2026:23:quali', '2026:23:quali-times'])).toEqual([])
  })
  it('la grilla les gana el turno de OpenF1', () => {
    expect(run('2026-12-06T10:00:00Z').jobs.filter((j) => j.source === 'openf1').map((j) => j.dataset)).toEqual(['grid'])
  })
  it('pasadas 6 h son un atraso', () => {
    expect(run('2026-12-05T20:59:00Z').late).toEqual([])
    expect(run('2026-12-05T21:00:00Z').late).toEqual([
      { dataset: 'quali-times', season: 2026, round: 23, until: new Date('2026-12-08T14:00:00Z'), gaveUp: false },
    ])
  })
  it('a las 72 h, abandono', () => {
    const times = (iso: string) => run(iso).late.filter((l) => l.dataset === 'quali-times').map((l) => l.gaveUp)
    expect(times('2026-12-08T13:59:00Z')).toEqual([false])
    expect(times('2026-12-08T14:00:00Z')).toEqual([true])
  })
})

describe('la sprint', () => {
  // Ronda 17: clasif. sprint 10-09 12:30Z, sprint 10-10 09:00Z, carrera 10-11 12:00Z.
  const weekend = parseCalendar(calendar).sessions
    .filter((s) => s.round === 17)
    .map((s) => (s.kind === 'sprint_quali' ? { ...s, openf1Key: 11379 } : s))
  const run = (iso: string, have: string[] = [], list = weekend) => {
    const now = new Date(iso)
    return planDownloads({ sessions: list, have: new Set(have.map((d) => `2026:17:${d}`)), calendarSyncedAt: synced(now), now })
  }
  const of = (dataset: string, iso: string, have?: string[], list?: typeof weekend) =>
    run(iso, have, list).jobs.filter((j) => j.dataset === dataset)
  const asked = (dataset: string, iso: string, have?: string[]) => of(dataset, iso, have).length > 0

  it('la clasificación sprint: desde su fin nominal, cada 5 minutos', () => {
    expect(asked('sprint-quali', '2026-10-09T13:14:00Z')).toBe(false)
    expect(of('sprint-quali', '2026-10-09T13:15:00Z')).toEqual([
      { source: 'openf1', dataset: 'sprint-quali', season: 2026, round: 17, sessionKey: 11379 },
    ])
    expect(asked('sprint-quali', '2026-10-09T13:17:00Z')).toBe(false)
    expect(asked('sprint-quali', '2026-10-09T13:20:00Z')).toBe(true)
  })
  it('pasadas 6 h, cada 30; a las 72 h, nunca más', () => {
    expect(asked('sprint-quali', '2026-10-09T19:20:00Z')).toBe(false)
    expect(asked('sprint-quali', '2026-10-09T19:45:00Z')).toBe(true)
    // Le toca a los :15 y :45; las 72 h se cumplen a las 12:30.
    expect(asked('sprint-quali', '2026-10-12T12:15:00Z')).toBe(true)
    expect(asked('sprint-quali', '2026-10-12T12:45:00Z')).toBe(false)
  })
  it('ni si ya está ni sin la clave', () => {
    expect(asked('sprint-quali', '2026-10-09T13:15:00Z', ['sprint-quali'])).toBe(false)
    const keyless = weekend.map((s) => ({ ...s, openf1Key: null }))
    expect(of('sprint-quali', '2026-10-09T13:15:00Z', [], keyless)).toEqual([])
    expect(of('sprint-grid', '2026-10-10T06:01:00Z', [], keyless)).toEqual([])
  })
  it('la grilla: de 3 h antes de la sprint a su inicio, un minuto corrida', () => {
    expect(of('sprint-grid', '2026-10-10T06:01:00Z')).toEqual([
      { source: 'openf1', dataset: 'sprint-grid', season: 2026, round: 17, sessionKey: 11379 },
    ])
    expect(asked('sprint-grid', '2026-10-10T06:00:00Z')).toBe(false)
    expect(asked('sprint-grid', '2026-10-10T06:05:00Z')).toBe(false)
    expect(asked('sprint-grid', '2026-10-10T06:06:00Z')).toBe(true)
    expect(asked('sprint-grid', '2026-10-10T08:56:00Z')).toBe(true)
    expect(asked('sprint-grid', '2026-10-10T09:01:00Z')).toBe(false)
    expect(asked('sprint-grid', '2026-10-10T06:01:00Z', ['sprint-grid'])).toBe(false)
  })
  it('la grilla y la clasificación sprint no se pisan', () => {
    const turns: Record<string, number> = {}
    for (let t = Date.parse('2026-10-10T06:00:00Z'); t < Date.parse('2026-10-10T09:00:00Z'); t += 60_000) {
      for (const j of run(new Date(t).toISOString()).jobs.filter((x) => x.source === 'openf1')) {
        turns[j.dataset] = (turns[j.dataset] ?? 0) + 1
      }
    }
    expect(turns).toEqual({ 'sprint-quali': 6, 'sprint-grid': 36 })
  })
  it('el resultado: de Jolpica, desde su fin nominal, cada 2 minutos', () => {
    expect(asked('sprint', '2026-10-10T09:59:00Z')).toBe(false)
    expect(of('sprint', '2026-10-10T10:00:00Z')).toEqual([{ source: 'jolpica', dataset: 'sprint', season: 2026, round: 17 }])
    expect(asked('sprint', '2026-10-10T10:02:00Z')).toBe(true)
    expect(asked('sprint', '2026-10-10T10:00:00Z', ['sprint'])).toBe(false)
  })
  it('sin la sprint, las tablas se piden igual: una sprint cancelada no frena la carrera', () => {
    // 14:02 le toca a la carrera y no a la sprint, que ya va cada 30 minutos.
    expect(asked('standings-drivers', '2026-10-11T14:02:00Z', ['quali', 'race'])).toBe(true)
    expect(asked('standings-drivers', '2026-10-11T14:02:00Z', ['quali', 'race', 'sprint'])).toBe(true)
  })
  it('la sprint le gana el turno a las tablas: es lo que les falta para cerrar', () => {
    for (const iso of ['2026-10-11T14:30:00Z', '2026-10-11T18:00:00Z']) {
      expect(run(iso, ['quali', 'race']).jobs.map((j) => j.dataset)).toEqual(['sprint'])
    }
    expect(run('2026-10-11T20:00:00Z', ['quali', 'race']).late.map((l) => l.dataset)).toContain('standings-drivers')
  })
  it('la clasificación sprint y el resultado se atrasan a las 6 h; la grilla no avisa', () => {
    const late = (iso: string, have: string[] = []) => run(iso, have).late.map((l) => l.dataset)
    expect(late('2026-10-09T19:14:00Z')).toEqual([])
    expect(late('2026-10-09T19:15:00Z')).toEqual(['sprint-quali'])
    expect(late('2026-10-10T15:59:00Z', ['sprint-quali'])).toEqual([])
    expect(late('2026-10-10T16:00:00Z', ['sprint-quali'])).toEqual(['sprint'])
  })
  it('la clasificación sprint se abandona a las 72 h de su inicio', () => {
    const quali = (iso: string) => run(iso, ['sprint']).late.filter((l) => l.dataset === 'sprint-quali').map((l) => l.gaveUp)
    expect(quali('2026-10-12T12:29:00Z')).toEqual([false])
    expect(quali('2026-10-12T12:30:00Z')).toEqual([true])
  })
})
