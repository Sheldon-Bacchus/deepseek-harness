/** Pure configuration changes for Node PTC profile editors. */
import type { PtcProgramFormat } from '@deepseek-ai/dsh-ptc-runtime'
import type { Config } from './config.ts'
import { assertNever } from '@deepseek-ai/dsh-util-values'

/** `replScoped` written for retained function bodies and REPL statements; the Node provider also uses it when `replScoped` is omitted. */
const SCOPED_REPL_BY_DEFAULT: boolean = true

/**
 * Default idle eviction delay in milliseconds for retained workers; `undefined` keeps them until explicit release.
 * Set a positive integer here (e.g. `300_000` for 5 min, `1_800_000` for 30 min) or override `idleTimeoutMs` in config.
 */
export const DEFAULT_IDLE_TIMEOUT_MS: number | undefined = undefined

/**
 * Default cap on idle retained workers per runtime; `undefined` disables count-based LRU eviction.
 * Set a positive integer here or override `maxIdleWorkers` in config to bound idle worker count.
 */
export const DEFAULT_MAX_IDLE_WORKERS: number | undefined = undefined

/**
 * Select retained Node execution while preserving Script and scoped REPL syntax.
 * @param programFormat - Effective syntax; omission selects function bodies.
 * @returns All three settings to merge into the profile atomically, replacing stale values; function bodies and REPL statements
 * switch to `persistent-in-memory` with `SCOPED_REPL_BY_DEFAULT`, which is also the default when `replScoped` is omitted.
 */
export function resolvePersistentExecution(
  programFormat: PtcProgramFormat = 'function-body',
): Pick<Required<Config>, 'executionMode' | 'scriptPersistence' | 'replScoped'> {
  switch (programFormat) {
    case 'script': return { executionMode: 'vm-script', scriptPersistence: true, replScoped: false }
    case 'function-body':
    case 'repl': return { executionMode: 'persistent-in-memory', scriptPersistence: false, replScoped: SCOPED_REPL_BY_DEFAULT }
    case 'scoped-repl': return { executionMode: 'persistent-in-memory', scriptPersistence: false, replScoped: true }
    /* v8 ignore next -- The runtime supplies the closed, typed program-format union. */
    default: return assertNever(programFormat)
  }
}
