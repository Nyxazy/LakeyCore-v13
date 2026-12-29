'use strict'


const fs = require('fs')
const DataBase = require('../Database/DatabaseManager')

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const SETTING_KEY = 'calendar_weekday'
const CONFIG_KEY = 'Weekday'
const DAY_SECONDS = 86400
const RESET_HOUR_UTC = 8
const RESET_OFFSET = RESET_HOUR_UTC * 3600

function toInteger (value, defaultValue = 0) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : defaultValue
}

function normalizeWeekday (value) {
  if (typeof value !== 'string') return -1
  const wanted = value.trim().toLowerCase()
  return WEEKDAYS.findIndex((name) => name.toLowerCase() === wanted)
}

class ServerCalendar {
  static get WEEKDAYS () { return WEEKDAYS }
  static get CONFIG_KEY () { return CONFIG_KEY }
  static get RESET_HOUR_UTC () { return RESET_HOUR_UTC }

  static seconds (value = null) {
    if (value === null || value === undefined) return ServerCalendar.now()
    if (value instanceof Date) return Math.floor(value.getTime() / 1000)
    return toInteger(value)
  }

  static now () {
    return Math.floor(Date.now() / 1000)
  }

  static day_number (now) {
    return Math.floor((toInteger(now) - RESET_OFFSET) / DAY_SECONDS)
  }

  static day_start (dayNumber) {
    return toInteger(dayNumber) * DAY_SECONDS + RESET_OFFSET
  }

  static next_day_start (now) {
    return ServerCalendar.day_start(ServerCalendar.day_number(now) + 1)
  }

  static iso_day (dayNumber) {
    return new Date(toInteger(dayNumber) * 86400000).toISOString().slice(0, 10)
  }

  static game_day (now = null) {
    return ServerCalendar.iso_day(ServerCalendar.day_number(ServerCalendar.seconds(now)))
  }

  static seconds_to_next_day (now = null) {
    const seconds = ServerCalendar.seconds(now)
    return Math.max(0, ServerCalendar.next_day_start(seconds) - seconds)
  }

  static real_weekday (now) {
    const day = ServerCalendar.day_number(now)
    return (new Date(day * 86400000).getUTCDay() + 6) % 7
  }

  static _config_path () {
    return ServerCalendar._configPath || require('../Utils/Config').filename
  }

  static _configured_weekday () {
    try {
      return normalizeWeekday(require('../Utils/Config').Get()[CONFIG_KEY])
    } catch (error) {
      return -1
    }
  }

  static _read_anchor () {
    if (!DataBase.feature_ready()) return null
    const row = DataBase._connection((connection) =>
      connection.prepare('SELECT value FROM server_settings WHERE key = ?').get(SETTING_KEY)
    )
    if (!row) return null
    try {
      const value = JSON.parse(row.value)
      if (normalizeWeekday(value.weekday) < 0 || !Number.isFinite(Number(value.day))) return null
      return { weekday: normalizeWeekday(value.weekday), day: toInteger(value.day), config: String(value.config || '') }
    } catch (error) {
      return null
    }
  }

  static _write_anchor (anchor) {
    const value = JSON.stringify({
      weekday: WEEKDAYS[anchor.weekday],
      day: anchor.day,
      date: ServerCalendar.iso_day(anchor.day),
      config: anchor.config
    })
    DataBase._connection((connection) => {
      connection.prepare(
        'INSERT INTO server_settings (key, value, created_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).run(SETTING_KEY, value, ServerCalendar.now())
    }, true)
  }

  static weekday (now = null) {
    now = now === null ? ServerCalendar.now() : toInteger(now)
    const today = ServerCalendar.day_number(now)
    const configured = ServerCalendar._configured_weekday()
    if (configured < 0) return ServerCalendar.real_weekday(now)
    let anchor = null
    try {
      anchor = ServerCalendar._read_anchor()
      if (anchor === null || anchor.config !== WEEKDAYS[configured]) {
        anchor = { weekday: configured, day: today, config: WEEKDAYS[configured] }
        if (DataBase.feature_ready()) ServerCalendar._write_anchor(anchor)
      }
    } catch (error) {
      anchor = { weekday: configured, day: today, config: WEEKDAYS[configured] }
    }
    return ((anchor.weekday + (today - anchor.day)) % 7 + 7) % 7
  }

  static weekday_name (now = null) {
    return WEEKDAYS[ServerCalendar.weekday(now)]
  }

  static sync_config_file (now = null) {
    now = now === null ? ServerCalendar.now() : toInteger(now)
    if (ServerCalendar._configured_weekday() < 0) return false
    const current = ServerCalendar.weekday(now)
    const name = WEEKDAYS[current]
    const file = ServerCalendar._config_path()
    try {
      const text = fs.readFileSync(file, 'utf8')
      const pattern = new RegExp(`("${CONFIG_KEY}"\\s*:\\s*)"[^"]*"`)
      if (!pattern.test(text)) return false
      const updated = text.replace(pattern, `$1"${name}"`)
      if (updated !== text) {
        const temporary = `${file}.tmp-${process.pid}`
        fs.writeFileSync(temporary, updated)
        fs.renameSync(temporary, file)
        require('../Utils/Config')._load()
      }
      ServerCalendar._write_anchor({ weekday: current, day: ServerCalendar.day_number(now), config: name })
      return true
    } catch (error) {
      console.warn('Server | Weekday update in config.json failed:', error.message)
      return false
    }
  }

  static on_day_change (name, callback) {
    const timers = ServerCalendar._timers
    if (timers.has(name)) clearTimeout(timers.get(name))
    const now = ServerCalendar.now()
    const delay = Math.max(1, ServerCalendar.next_day_start(now) - now)
    const timer = setTimeout(() => {
      timers.delete(name)
      try {
        callback(ServerCalendar.now())
      } catch (error) {
        console.warn(`Server | Day change task ${name} failed:`, error.message)
      }
      ServerCalendar.on_day_change(name, callback)
    }, Math.min(delay * 1000 + 1000, 0x7fffffff))
    if (timer.unref) timer.unref()
    timers.set(name, timer)
    return delay
  }

  static stop_all () {
    for (const timer of ServerCalendar._timers.values()) clearTimeout(timer)
    ServerCalendar._timers.clear()
  }
}

ServerCalendar._timers = new Map()
ServerCalendar._configPath = null

module.exports = ServerCalendar
