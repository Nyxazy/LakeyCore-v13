'use strict'


const fs = require('fs')
const Config = require('../Utils/Config')

const GENERIC_SECONDS = 9999999
const KICK_DELAY_MS = 1500

function toInteger (value, defaultValue = 0) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : defaultValue
}

function now () {
  return Math.floor(Date.now() / 1000)
}

class Maintenance {
  static get ERROR_CODE () { return 10 }
  static get GENERIC_SECONDS () { return GENERIC_SECONDS }

  static settings () {
    try {
      return Config.Get() || {}
    } catch (error) {
      return {}
    }
  }

  static active (settings = null) {
    settings = settings || Maintenance.settings()
    if (settings.Maintenance !== true) return false
    const endsAt = toInteger(settings.MaintenanceEndsAt, 0)
    return !(endsAt > 0 && now() >= endsAt)
  }

  static client_seconds (settings = null) {
    settings = settings || Maintenance.settings()
    const endsAt = toInteger(settings.MaintenanceEndsAt, 0)
    if (endsAt > 0 && settings.MaintenanceShowEstimate === true) {
      return Math.max(1, endsAt - now())
    }
    const configured = toInteger(settings.MaintenanceTime, GENERIC_SECONDS)
    return configured > 0 ? configured : GENERIC_SECONDS
  }

  static describe (settings = null) {
    settings = settings || Maintenance.settings()
    const endsAt = toInteger(settings.MaintenanceEndsAt, 0)
    return {
      active: Maintenance.active(settings),
      endsAt: endsAt > 0 ? endsAt : null,
      seconds: Maintenance.client_seconds(settings)
    }
  }

  static set (enabled, minutes = 0, file = Config.filename) {
    const text = fs.readFileSync(file, 'utf8')
    const data = JSON.parse(text)
    data.Maintenance = Boolean(enabled)
    minutes = toInteger(minutes, 0)
    if (enabled && minutes > 0) {
      data.MaintenanceEndsAt = now() + minutes * 60
    } else if ('MaintenanceEndsAt' in data) {
      data.MaintenanceEndsAt = 0
    }
    if (data.MaintenanceTime === undefined) data.MaintenanceTime = GENERIC_SECONDS
    const temporary = `${file}.tmp-${process.pid}`
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n')
    fs.renameSync(temporary, file)
    if (file === Config.filename) {
      try { Config._load() } catch (error) {}
    }
    return Maintenance.describe(data)
  }

  static kick (entry, settings = null) {
    const player = entry && entry.Player
    const client = entry && entry.SocketInfo
    if (!player || !client || client.destroyed) return false
    try {
      const LoginFailedMessage = require('../Packets/Messages/Server/Login/LoginFailedMessage')
      player.err_code = Maintenance.ERROR_CODE
      player.maintenance = true
      player.maintenance_time = Maintenance.client_seconds(settings)
      new LoginFailedMessage(client, player, '').send()
    } catch (error) {
      console.warn('Maintenance | alert not sent:', error.message)
    }
    const timer = setTimeout(() => {
      try { client.end() } catch (ignored) {}
      const hard = setTimeout(() => { try { client.destroy() } catch (ignored) {} }, 2000)
      if (hard.unref) hard.unref()
    }, KICK_DELAY_MS)
    if (timer.unref) timer.unref()
    return true
  }

  static watch (server, intervalMs = 2000) {
    Maintenance.stop()
    Maintenance._last = Maintenance.active()
    Maintenance._timer = setInterval(() => {
      let settings
      try { settings = Maintenance.settings() } catch (error) { return }
      const active = Maintenance.active(settings)
      if (active && !Maintenance._last) {
        Maintenance._last = true
        console.log('Maintenance | ON - new logins get the maintenance break alert')
        if (settings.MaintenanceKickOnline !== false) {
          let count = 0
          const registry = (server && server.Clients && server.Clients.Clients) || {}
          for (const entry of Object.values(registry)) {
            if (Maintenance.kick(entry, settings)) count += 1
          }
          if (count) console.log(`Maintenance | ${count} connected player(s) got the alert and were disconnected`)
        }
      } else if (!active && Maintenance._last) {
        Maintenance._last = false
        console.log('Maintenance | OFF - logins are open again')
      }
    }, intervalMs)
    if (Maintenance._timer.unref) Maintenance._timer.unref()
  }

  static stop () {
    if (Maintenance._timer) clearInterval(Maintenance._timer)
    Maintenance._timer = null
  }
}

Maintenance._timer = null
Maintenance._last = false

module.exports = Maintenance
