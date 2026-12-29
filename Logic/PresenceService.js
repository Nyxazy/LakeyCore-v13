'use strict'

class PresenceService {
  static init () {
    this._clients = null
    return this
  }

  static bind_clients (clients) {
    PresenceService._clients = clients
  }

  static status (lowId, persisted = 0, clients = null) {
    const registry = clients === null || clients === undefined ? PresenceService._clients : clients
    if (registry === null || registry === undefined || registry === undefined) {
      try {
        return Math.trunc(Number(persisted || 0))
      } catch (error) {
        return 0
      }
    }
    const recipient = (registry.Clients || {})[String(Math.trunc(lowId))]
    if (recipient === undefined || recipient === null) {
      return 0
    }
    try {
      return Math.trunc(Number(recipient.Status || 0))
    } catch (error) {
      return 0
    }
  }

  static elapsed (status, lastActivityAt, now = null) {
    if (![0, 6].includes(Math.trunc(status))) {
      return 0
    }
    if (lastActivityAt === null || lastActivityAt === undefined) {
      return -1
    }
    now = now === null || now === undefined ? Math.floor(Date.now() / 1000) : Math.trunc(now)
    return Math.min(0x7fffffff, Math.max(0, now - Math.trunc(lastActivityAt)))
  }

  static record_activity (player, client) {
    const registry = player.ClientDict !== undefined && player.ClientDict ? player.ClientDict : PresenceService._clients
    const recipient = registry === null || registry === undefined ? null : (registry.Clients || {})[String(Math.trunc(player.low_id ?? 0))]
    if (recipient === null || recipient === undefined || recipient.SocketInfo !== client) {
      return false
    }
    const now = Math.floor(Date.now() / 1000)
    if (recipient.LastActivity !== now) {
      recipient.LastActivity = now
      PresenceService._pending.set(Math.trunc(player.low_id), { player, at: now })
      PresenceService._schedule_flush()
    }
    player.last_activity_at = now
    return true
  }

  static _schedule_flush () {
    if (PresenceService._flush_timer !== null) return
    PresenceService._flush_timer = setTimeout(() => {
      PresenceService._flush_timer = null
      PresenceService.flush_activity()
    }, PresenceService.FLUSH_INTERVAL_MS)
    if (PresenceService._flush_timer.unref) PresenceService._flush_timer.unref()
  }

  static flush_activity () {
    if (PresenceService._flush_timer !== null) {
      clearTimeout(PresenceService._flush_timer)
      PresenceService._flush_timer = null
    }
    if (!PresenceService._pending.size) return 0
    const batch = Array.from(PresenceService._pending.values())
    PresenceService._pending.clear()
    try {
      const DataBase = require('../Database/DatabaseManager')
      return DataBase.record_activity_batch(batch)
    } catch (error) {
      console.warn(`Presence | activity not stored: ${error.message}`)
      return 0
    }
  }

  static set_status (player, status, client = null, persist = false) {
    status = Math.trunc(status)
    const registry = player.ClientDict !== undefined && player.ClientDict ? player.ClientDict : PresenceService._clients
    const recipient = registry === null || registry === undefined ? null : (registry.Clients || {})[String(Math.trunc(player.low_id ?? 0))]
    if (client !== null && registry !== null && registry !== undefined &&
        (recipient === null || recipient === undefined || recipient.SocketInfo !== client)) {
      return false
    }
    if (persist) {
      const DataBase = require('../Database/DatabaseManager')
      const now = Math.floor(Date.now() / 1000)
      PresenceService._pending.delete(Math.trunc(player.low_id ?? 0))
      if (!DataBase.update_presence(player, status, now)) {
        throw new Error('Conta não encontrada ao atualizar presença')
      }
      player.last_activity_at = now
      if (recipient !== null && recipient !== undefined) {
        recipient.LastActivity = now
      }
    }
    player.online = status
    if (recipient !== null && recipient !== undefined) {
      if (Math.trunc(recipient.Status || 0) !== status) {
        recipient.StatusSince = Math.floor(Date.now() / 1000)
      }
      recipient.Status = status
    }
    return true
  }


  static publish (player) { return require('./ClubService').ClubService.push_presence(player) }
}

PresenceService._clients = null
PresenceService._pending = new Map()
PresenceService._team_pending = new Set()
PresenceService._team_timer = null
PresenceService._flush_timer = null
PresenceService.FLUSH_INTERVAL_MS = 30000

module.exports = PresenceService
