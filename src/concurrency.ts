import { DEFAULT_FILE_READ_CONCURRENCY } from './fileReader'

export const DEFAULT_DIRECTORY_READ_CONCURRENCY = DEFAULT_FILE_READ_CONCURRENCY

export interface ConcurrencyLimiter {
  run: <T>(fn: () => Promise<T>) => Promise<T>
}

export function createConcurrencyLimiter(concurrency: number = DEFAULT_DIRECTORY_READ_CONCURRENCY): ConcurrencyLimiter {
  const limit = Math.max(1, Math.floor(Number.isFinite(concurrency) ? concurrency : DEFAULT_DIRECTORY_READ_CONCURRENCY))
  let active = 0
  const queue: Array<() => void> = []

  const acquire = (): Promise<void> => {
    if (active < limit) {
      active++
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      queue.push(() => {
        active++
        resolve()
      })
    })
  }

  const release = (): void => {
    active--
    const next = queue.shift()
    if (next) {
      next()
    }
  }

  return {
    run: async <T>(fn: () => Promise<T>): Promise<T> => {
      await acquire()
      try {
        return await fn()
      } finally {
        release()
      }
    }
  }
}
