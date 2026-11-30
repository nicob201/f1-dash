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
    expect(plan('2026-12-05T21:00:00Z').late).toEqual([{ dataset: 'quali', season: 2026, round: 23 }])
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
  it('a las 72 h deja de avisar', () => {
    expect(late('2026-12-09T13:00:00Z', [])).toEqual([])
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
    expect(run('2026-12-05T21:00:00Z').late).toEqual([{ dataset: 'quali-times', season: 2026, round: 23 }])
  })
})
