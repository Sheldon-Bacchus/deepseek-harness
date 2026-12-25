import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { DEFAULT_IDLE_TIMEOUT_MS, DEFAULT_MAX_IDLE_WORKERS } from '../src/configuration.ts'
import { resolveIdleLimits } from '../src/config.ts'
import { mountRuntime } from './setup.ts'

const delay = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

function trackStateLost(ctx: Context): object[] {
  const lost: object[] = []
  ctx.on('ptc-runtime/state-lost', ({ owner }) => { lost.push(owner) })
  return lost
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`)
    await delay(25)
  }
}

describe('idle limits configuration', () => {
  it('falls back to configuration.ts defaults when omitted', () => {
    expect(resolveIdleLimits({})).toEqual({
      idleTimeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
      maxIdleWorkers: DEFAULT_MAX_IDLE_WORKERS,
    })
    expect(resolveIdleLimits({ idleTimeoutMs: 5_000, maxIdleWorkers: 3 })).toEqual({
      idleTimeoutMs: 5_000,
      maxIdleWorkers: 3,
    })
  })

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_TIMER_DELAY_MS + 1])(
    'rejects invalid idleTimeoutMs %s',
    async (idleTimeoutMs) => {
      await expect(mountRuntime(new Context(), { idleTimeoutMs })).rejects.toThrow('idleTimeoutMs')
    },
  )

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid maxIdleWorkers %s',
    async (maxIdleWorkers) => {
      await expect(mountRuntime(new Context(), { maxIdleWorkers })).rejects.toThrow('maxIdleWorkers')
    },
  )
})

describe('idle worker eviction', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('releases a retained worker after idleTimeoutMs expires', async () => {
    const ctx = new Context()
    const lost = trackStateLost(ctx)
    const { runtime, fiber } = await mountRuntime(ctx, { executionMode: 'persistent-in-memory', idleTimeoutMs: 500 })
    const owner = {}
    const run = (program: string) => runtime.run(runtime.resolve({ program, bindings: [], stateOwner: owner }))
    try {
      expect((await run('let kept = 42; kept')).value).toBe(42)
      await delay(150)
      expect(lost).toHaveLength(0)
      await waitFor(() => lost.includes(owner))
      // state-lost fires synchronously as termination begins; await cleanup before starting a fresh run.
      await runtime.release(owner)
      expect((await run('typeof kept')).value).toBe('undefined')
    } finally {
      await fiber.dispose()
    }
  })

  it('resets the idle timer when a retained worker is reused before expiry', async () => {
    const ctx = new Context()
    const lost = trackStateLost(ctx)
    const { runtime, fiber } = await mountRuntime(ctx, { executionMode: 'persistent-in-memory', idleTimeoutMs: 650 })
    const owner = {}
    const run = (program: string) => runtime.run(runtime.resolve({ program, bindings: [], stateOwner: owner }))
    try {
      expect((await run('let kept = 99; kept')).value).toBe(99)
      await delay(350)
      expect(lost).toHaveLength(0)
      // Reuse resets the countdown so the original 650ms mark must not evict.
      expect((await run('kept')).value).toBe(99)
      await delay(350)
      expect(lost).toHaveLength(0)
      await waitFor(() => lost.includes(owner))
      await runtime.release(owner)
      expect((await run('typeof kept')).value).toBe('undefined')
    } finally {
      await fiber.dispose()
    }
  })

  it('evicts the least recently used idle worker when maxIdleWorkers is exceeded', async () => {
    const ctx = new Context()
    const lost = trackStateLost(ctx)
    const { runtime, fiber } = await mountRuntime(ctx, { executionMode: 'persistent-in-memory', maxIdleWorkers: 2 })
    const a = {}
    const b = {}
    const c = {}
    const d = {}
    const run = (owner: object, program: string) => runtime.run(runtime.resolve({ program, bindings: [], stateOwner: owner }))
    try {
      expect((await run(a, 'let v = "a"; v')).value).toBe('a')
      expect((await run(b, 'let v = "b"; v')).value).toBe('b')
      expect((await run(c, 'let v = "c"; v')).value).toBe('c')
      await waitFor(() => lost.includes(a))
      expect(lost).not.toContain(b)
      expect(lost).not.toContain(c)

      // Reusing b moves b to most-recently-used, so adding d must evict c (not b).
      expect((await run(b, 'v')).value).toBe('b')
      expect((await run(d, 'let v = "d"; v')).value).toBe('d')
      await waitFor(() => lost.includes(c))
      expect(lost).not.toContain(b)
      expect(lost).not.toContain(d)
    } finally {
      await fiber.dispose()
    }
  }, 15_000)

  it('cancels pending idle timers on explicit release and runtime disposal', async () => {
    const ctx = new Context()
    const lost = trackStateLost(ctx)
    const { runtime, fiber } = await mountRuntime(ctx, { executionMode: 'persistent-in-memory', idleTimeoutMs: 400 })
    const released = {}
    const disposed = {}
    const run = (owner: object, program: string) => runtime.run(runtime.resolve({ program, bindings: [], stateOwner: owner }))
    await run(released, 'let v = 1; v')
    await runtime.release(released)
    await run(disposed, 'let v = 2; v')
    const warn = vi.spyOn(ctx.logger, 'warn')
    await fiber.dispose()
    await delay(550)
    expect(warn).not.toHaveBeenCalled()
    expect(lost.filter(owner => owner === released).length).toBeLessThanOrEqual(1)
  })
})
