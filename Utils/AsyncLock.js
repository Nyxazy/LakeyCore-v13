'use strict'
const { AsyncLocalStorage } = require('async_hooks')

class AsyncLock {
  constructor () {
    this._tail = Promise.resolve()
  }

  run (fn) {
    const result = this._tail.then(() => fn())
    this._tail = result.then(() => undefined, () => undefined)
    return result
  }
}

class AccountLocks {
  constructor () {
    this._locks = new Map()
    this._storage = new AsyncLocalStorage()
    this._active = new Map()
  }

  busy (lowId) {
    return (this._active.get(this._keyFor(lowId)) || 0) > 0
  }

  held (lowId) {
    const store = this._storage.getStore()
    return Boolean(store && store.get(this._keyFor(lowId))?.active)
  }

  _keyFor (lowId) {
    return Number.parseInt(lowId || 0, 10) || 0
  }

  acquire (lowId) {
    const key = this._keyFor(lowId)
    const manager = this
    return {
      key,
      run (fn) {
        return manager.run(key, fn)
      }
    }
  }

  run (lowIds, fn) {
    const input = Array.isArray(lowIds) ? lowIds : [lowIds]
    const keys = [...new Set(input.map((value) => this._keyFor(value)))].sort((a, b) => a - b)
    const step = (index) => {
      if (index >= keys.length) return fn()
      const key = keys[index]
      const held = this._storage.getStore() || new Map()
      if (held.get(key)?.active) return step(index + 1)

      let lock = this._locks.get(key)
      if (!lock) {
        lock = { tail: Promise.resolve() }
        this._locks.set(key, lock)
      }

      let release
      const next = new Promise((resolve) => { release = resolve })
      const previous = lock.tail
      let lease
      lock.tail = next
      this._active.set(key, (this._active.get(key) || 0) + 1)

      return previous.then(() => {
        lease = { active: true }
        const nextHeld = new Map(held)
        nextHeld.set(key, lease)
        return this._storage.run(nextHeld, () => step(index + 1))
      }).finally(() => {
        if (lease) lease.active = false
        const count = (this._active.get(key) || 1) - 1
        if (count > 0) this._active.set(key, count)
        else {
          this._active.delete(key)
          if (this._locks.get(key) === lock) this._locks.delete(key)
        }
        release()
      })
    }

    return step(0)
  }
}

module.exports = { AsyncLock, AccountLocks }
