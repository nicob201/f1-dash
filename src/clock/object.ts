// Dónde corre el reloj. El plan gratis corta un Worker a los 10 ms de CPU; a un Durable Object se le midieron
// ejecuciones de 575 ms sin corte (2026-11-30, ver docs/superpowers/specs/2026-11-30-reloj-design.md §12).
import { DurableObject } from 'cloudflare:workers'
import { tick, type ClockEnv } from './run'

export class Clock extends DurableObject<ClockEnv> {
  /** `tick` nunca lanza. No guarda nada propio: todo el estado está en D1. */
  run(scheduledTime: number): Promise<string | null> {
    return tick(this.env, new Date(scheduledTime))
  }
}
