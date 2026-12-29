'use strict'

function coerceInfo (info) {
  if (info && typeof info === 'object') {
    if (typeof info.lastInsertRowid === 'bigint') {
      info.lastInsertRowid = Number(info.lastInsertRowid)
    }
    if (typeof info.changes === 'bigint') {
      info.changes = Number(info.changes)
    }
  }
  return info
}

function adaptStatement (stmt) {
  const run = stmt.run.bind(stmt)
  stmt.run = (...args) => coerceInfo(run(...args))
  stmt.raw = () => ({
    all: (...args) => stmt.all(...args).map((row) => (Array.isArray(row) ? row : Object.values(row))),
    get: (...args) => {
      const row = stmt.get(...args)
      if (row === undefined) return undefined
      return Array.isArray(row) ? row : Object.values(row)
    },
    run: (...args) => coerceInfo(run(...args)),
    iterate: (...args) => {
      const iterator = typeof stmt.iterate === 'function' ? stmt.iterate(...args) : stmt.all(...args)
      return (function * () {
        for (const row of iterator) {
          yield Array.isArray(row) ? row : Object.values(row)
        }
      })()
    }
  })
  return stmt
}

function adaptDatabase (db) {
  const prepare = db.prepare.bind(db)
  db.prepare = (sql) => adaptStatement(prepare(sql))

  if (!('inTransaction' in db)) {
    if ('isTransaction' in db) {
      Object.defineProperty(db, 'inTransaction', {
        configurable: true,
        enumerable: false,
        get () { return this.isTransaction }
      })
    } else {
      let inTransaction = false
      const exec = db.exec.bind(db)
      db.exec = (sql) => {
        const keyword = /^\s*(BEGIN(?:\s+\w+)?|COMMIT|ROLLBACK|END)\b/i.exec(sql)
        const result = exec(sql)
        if (keyword) {
          if (/^BEGIN/i.test(keyword[1])) inTransaction = true
          else inTransaction = false
        }
        return result
      }
      Object.defineProperty(db, 'inTransaction', {
        configurable: true,
        enumerable: false,
        get () { return inTransaction }
      })
    }
  }

  if (typeof db.pragma !== 'function') {
    db.pragma = function (sql) {
      try {
        return db.prepare('PRAGMA ' + sql).all()
      } catch (_) {
        return []
      }
    }
  }

  if (typeof db.transaction !== 'function') {
    db.transaction = function (fn) {
      return function (...args) {
        if (db.inTransaction) return fn(...args)
        db.exec('BEGIN')
        try {
          const res = fn(...args)
          db.exec('COMMIT')
          return res
        } catch (e) {
          try { db.exec('ROLLBACK') } catch (_) {}
          throw e
        }
      }
    }
  }

  return db
}

function createKoffiDriver () {
  const koffi = require('koffi')
  const candidates = [
    '/usr/lib/x86_64-linux-gnu/libsqlite3.so',
    '/usr/lib/libsqlite3.so',
    '/usr/lib64/libsqlite3.so',
    '/data/data/com.termux/files/usr/lib/libsqlite3.so',
    '/system/lib64/libsqlite.so',
    'libsqlite3.so.0',
    'libsqlite3.so',
    'sqlite3'
  ]
  let lib = null
  for (const c of candidates) {
    try {
      lib = koffi.load(c)
      if (lib) break
    } catch (_) {}
  }
  if (!lib) {
    throw new Error('Could not load libsqlite3 library via koffi')
  }

  const sqlite3_open_v2 = lib.func('int sqlite3_open_v2(const char *filename, _Out_ void **ppDb, int flags, const char *zVfs)')
  const sqlite3_close_v2 = lib.func('int sqlite3_close_v2(void *db)')
  const sqlite3_prepare_v2 = lib.func('int sqlite3_prepare_v2(void *db, const char *zSql, int nByte, _Out_ void **ppStmt, _Out_ const char **pzTail)')
  const sqlite3_step = lib.func('int sqlite3_step(void *stmt)')
  const sqlite3_reset = lib.func('int sqlite3_reset(void *stmt)')
  const sqlite3_clear_bindings = lib.func('int sqlite3_clear_bindings(void *stmt)')
  const sqlite3_bind_int64 = lib.func('int sqlite3_bind_int64(void *stmt, int iCol, int64_t val)')
  const sqlite3_bind_double = lib.func('int sqlite3_bind_double(void *stmt, int iCol, double val)')
  const sqlite3_bind_text = lib.func('int sqlite3_bind_text(void *stmt, int iCol, const char *val, int nByte, intptr_t destructor)')
  const sqlite3_bind_null = lib.func('int sqlite3_bind_null(void *stmt, int iCol)')
  const sqlite3_bind_blob = lib.func('int sqlite3_bind_blob(void *stmt, int iCol, const void *val, int nByte, intptr_t destructor)')
  const sqlite3_bind_parameter_index = lib.func('int sqlite3_bind_parameter_index(void *stmt, const char *zName)')
  const sqlite3_column_count = lib.func('int sqlite3_column_count(void *stmt)')
  const sqlite3_column_name = lib.func('const char *sqlite3_column_name(void *stmt, int N)')
  const sqlite3_column_type = lib.func('int sqlite3_column_type(void *stmt, int iCol)')
  const sqlite3_column_int64 = lib.func('int64_t sqlite3_column_int64(void *stmt, int iCol)')
  const sqlite3_column_double = lib.func('double sqlite3_column_double(void *stmt, int iCol)')
  const sqlite3_column_text = lib.func('const char *sqlite3_column_text(void *stmt, int iCol)')
  const sqlite3_column_blob = lib.func('const void *sqlite3_column_blob(void *stmt, int iCol)')
  const sqlite3_column_bytes = lib.func('int sqlite3_column_bytes(void *stmt, int iCol)')
  const sqlite3_finalize = lib.func('int sqlite3_finalize(void *stmt)')
  const sqlite3_last_insert_rowid = lib.func('int64_t sqlite3_last_insert_rowid(void *db)')
  const sqlite3_changes = lib.func('int sqlite3_changes(void *db)')
  const sqlite3_exec = lib.func('int sqlite3_exec(void *db, const char *sql, void *callback, void *arg, _Out_ char **errmsg)')
  const sqlite3_errmsg = lib.func('const char *sqlite3_errmsg(void *db)')

  function bindValue (stmtHandle, idx, val) {
    if (val === null || val === undefined) {
      sqlite3_bind_null(stmtHandle, idx)
    } else if (typeof val === 'number') {
      if (Number.isInteger(val)) sqlite3_bind_int64(stmtHandle, idx, BigInt(val))
      else sqlite3_bind_double(stmtHandle, idx, val)
    } else if (typeof val === 'bigint') {
      sqlite3_bind_int64(stmtHandle, idx, val)
    } else if (Buffer.isBuffer(val)) {
      sqlite3_bind_blob(stmtHandle, idx, val, val.length, -1)
    } else {
      const str = String(val)
      sqlite3_bind_text(stmtHandle, idx, str, -1, -1)
    }
  }

  function bindArgs (stmtHandle, args) {
    sqlite3_reset(stmtHandle)
    sqlite3_clear_bindings(stmtHandle)
    if (!args || args.length === 0) return
    if (args.length === 1 && typeof args[0] === 'object' && args[0] !== null && !Array.isArray(args[0]) && !Buffer.isBuffer(args[0])) {
      const obj = args[0]
      for (const [k, v] of Object.entries(obj)) {
        for (const prefix of ['', ':', '@', '$']) {
          const idx = sqlite3_bind_parameter_index(stmtHandle, prefix + k)
          if (idx > 0) {
            bindValue(stmtHandle, idx, v)
            break
          }
        }
      }
    } else {
      for (let i = 0; i < args.length; i++) {
        bindValue(stmtHandle, i + 1, args[i])
      }
    }
  }

  function readRow (stmtHandle, colCount, names, asArray = false) {
    const row = asArray ? new Array(colCount) : {}
    for (let i = 0; i < colCount; i++) {
      const type = sqlite3_column_type(stmtHandle, i)
      let val = null
      if (type === 1) {
        const num = sqlite3_column_int64(stmtHandle, i)
        val = (num >= -9007199254740991n && num <= 9007199254740991n) ? Number(num) : num
      } else if (type === 2) {
        val = sqlite3_column_double(stmtHandle, i)
      } else if (type === 3) {
        val = sqlite3_column_text(stmtHandle, i)
      } else if (type === 4) {
        const len = sqlite3_column_bytes(stmtHandle, i)
        const ptr = sqlite3_column_blob(stmtHandle, i)
        val = ptr ? Buffer.from(koffi.decode(ptr, 'uint8_t', len)) : Buffer.alloc(0)
      }
      if (asArray) row[i] = val
      else row[names[i]] = val
    }
    return row
  }

  class Statement {
    constructor (db, sql) {
      this.db = db
      this.sql = sql
      const ppStmt = [null]
      const pzTail = [null]
      const rc = sqlite3_prepare_v2(db.handle, sql, -1, ppStmt, pzTail)
      if (rc !== 0) {
        throw new Error(`SQLite prepare error: ${sqlite3_errmsg(db.handle)} (SQL: ${sql})`)
      }
      this.handle = ppStmt[0]
      this.colCount = sqlite3_column_count(this.handle)
      this.names = []
      for (let i = 0; i < this.colCount; i++) {
        this.names.push(sqlite3_column_name(this.handle, i))
      }
    }

    get (...args) {
      bindArgs(this.handle, args)
      const stepRc = sqlite3_step(this.handle)
      let result = undefined
      if (stepRc === 100) {
        result = readRow(this.handle, this.colCount, this.names, false)
      }
      sqlite3_reset(this.handle)
      return result
    }

    all (...args) {
      bindArgs(this.handle, args)
      const rows = []
      while (sqlite3_step(this.handle) === 100) {
        rows.push(readRow(this.handle, this.colCount, this.names, false))
      }
      sqlite3_reset(this.handle)
      return rows
    }

    run (...args) {
      bindArgs(this.handle, args)
      sqlite3_step(this.handle)
      const changes = sqlite3_changes(this.db.handle)
      const lastInsertRowid = Number(sqlite3_last_insert_rowid(this.db.handle))
      sqlite3_reset(this.handle)
      return { changes, lastInsertRowid }
    }

    raw () {
      return {
        get: (...args) => {
          bindArgs(this.handle, args)
          let result = undefined
          if (sqlite3_step(this.handle) === 100) {
            result = readRow(this.handle, this.colCount, this.names, true)
          }
          sqlite3_reset(this.handle)
          return result
        },
        all: (...args) => {
          bindArgs(this.handle, args)
          const rows = []
          while (sqlite3_step(this.handle) === 100) {
            rows.push(readRow(this.handle, this.colCount, this.names, true))
          }
          sqlite3_reset(this.handle)
          return rows
        },
        run: (...args) => this.run(...args)
      }
    }

    finalize () {
      if (this.handle) {
        sqlite3_finalize(this.handle)
        this.handle = null
      }
    }
  }

  class KoffiDatabase {
    constructor (databasePath, options = {}) {
      const ppDb = [null]
      const flags = (options.readonly || options.readOnly) ? 1 : 6
      const rc = sqlite3_open_v2(databasePath, ppDb, flags, null)
      if (rc !== 0) {
        throw new Error(`Failed to open SQLite database at ${databasePath}: rc=${rc}`)
      }
      this.handle = ppDb[0]
      this.inTransaction = false
    }

    prepare (sql) {
      return new Statement(this, sql)
    }

    exec (sql) {
      const trimmed = sql.trim()
      if (/^BEGIN/i.test(trimmed)) {
        if (this.inTransaction) return this
        this.inTransaction = true
      } else if (/^(COMMIT|ROLLBACK|END)/i.test(trimmed)) {
        if (!this.inTransaction) return this
        this.inTransaction = false
      }
      const ppErrMsg = [null]
      const rc = sqlite3_exec(this.handle, sql, null, null, ppErrMsg)
      if (rc !== 0) {
        const err = ppErrMsg[0] ? ppErrMsg[0] : sqlite3_errmsg(this.handle)
        if (String(err).includes('cannot start a transaction within a transaction')) {
          this.inTransaction = true
          return this
        }
        throw new Error(`SQLite exec error: ${err}`)
      }
      return this
    }

    pragma (sql) {
      try {
        const stmt = this.prepare('PRAGMA ' + sql)
        return stmt.all()
      } catch (e) {
        return []
      }
    }

    transaction (fn) {
      return (...args) => {
        if (this.inTransaction) {
          return fn(...args)
        }
        this.exec('BEGIN')
        this.inTransaction = true
        try {
          const result = fn(...args)
          this.exec('COMMIT')
          this.inTransaction = false
          return result
        } catch (e) {
          try { this.exec('ROLLBACK') } catch (_) {}
          this.inTransaction = false
          throw e
        }
      }
    }

    close () {
      if (this.handle) {
        sqlite3_close_v2(this.handle)
        this.handle = null
      }
    }
  }

  return {
    name: 'koffi-sqlite3',
    open (databasePath, options = {}) {
      return new KoffiDatabase(databasePath, options)
    }
  }
}

let DRIVER = null

function resolveDriver () {
  if (DRIVER !== null) {
    return DRIVER
  }

  try {
    const { DatabaseSync } = require('node:sqlite')
    if (typeof DatabaseSync === 'function') {
      DRIVER = {
        name: 'node:sqlite',
        open (databasePath, options = {}) {
          const nativeOptions = {}
          if (options.readonly === true || options.readOnly === true) {
            nativeOptions.readOnly = true
          }
          const db = new DatabaseSync(databasePath, nativeOptions)
          return adaptDatabase(db)
        }
      }
      return DRIVER
    }
  } catch (error) {}

  try {
    const bs3 = require('better-sqlite3')
    const probe = bs3(':memory:')
    probe.close()
    DRIVER = {
      name: 'better-sqlite3',
      open (databasePath, options = {}) {
        return adaptDatabase(bs3(databasePath, options))
      }
    }
    return DRIVER
  } catch (error) {}

  try {
    DRIVER = createKoffiDriver()
    return DRIVER
  } catch (error) {}

  throw new Error(
    'Nenhum driver SQLite disponível. ' +
    'Como você está no Node >= 22 (recomendado Node 22 ou Node 26 LTS), ' +
    'o driver nativo `node:sqlite` é usado automaticamente sem nenhuma dependência npm.'
  )
}

function openDatabase (databasePath, options = {}) {
  return resolveDriver().open(databasePath, options)
}

function driverName () {
  return resolveDriver().name
}

module.exports = { openDatabase, resolveDriver, driverName }
