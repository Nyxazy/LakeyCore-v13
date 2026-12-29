'use strict'

const fs = require('fs')
const path = require('path')

const FILE = 'JSON/banned.json'
const DEFAULT_CODE = 13
const DEFAULT_MESSAGE = 'Esta conta foi banida permanentemente.'

function toLowId (value) {
  const number = Math.trunc(Number(value))
  return Number.isSafeInteger(number) && number > 0 ? number : 0
}

function normalize (data) {
  const source = data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  const lowIds = new Set()
  for (const value of Array.isArray(source.banned_low_id) ? source.banned_low_id : []) {
    const lowId = toLowId(value)
    if (lowId) lowIds.add(lowId)
  }
  const tokens = new Set()
  for (const value of Array.isArray(source.banned_tokens) ? source.banned_tokens : []) {
    if (typeof value === 'string' && value.length) tokens.add(value)
  }
  const code = Math.trunc(Number(source.error_code))
  return {
    lowIds,
    tokens,
    code: Number.isSafeInteger(code) && code > 0 ? code : DEFAULT_CODE,
    message: typeof source.message === 'string' ? source.message : DEFAULT_MESSAGE
  }
}

class BanList {
  static _load () {
    const file = path.resolve(FILE)
    try {
      const stat = fs.statSync(file)
      if (BanList._cache && BanList._mtime === stat.mtimeMs && BanList._file === file) return BanList._cache
      const parsed = normalize(JSON.parse(fs.readFileSync(file, 'utf-8')))
      BanList._cache = parsed
      BanList._mtime = stat.mtimeMs
      BanList._file = file
    } catch (error) {
      if (!BanList._cache) BanList._cache = normalize({})
    }
    return BanList._cache
  }

  static is_banned_low_id (lowId) {
    lowId = toLowId(lowId)
    return lowId > 0 && BanList._load().lowIds.has(lowId)
  }

  static is_banned_token (token) {
    return typeof token === 'string' && token.length > 0 && BanList._load().tokens.has(token)
  }

  static is_banned (lowId, token = '') {
    return BanList.is_banned_low_id(lowId) || BanList.is_banned_token(token)
  }

  static is_banned_player (player) {
    if (!player) return false
    return BanList.is_banned(player.low_id, player.token) ||
      BanList.is_banned(player.login_low_id, player.login_token)
  }

  static error_code () {
    return BanList._load().code
  }

  static message () {
    return BanList._load().message
  }

  static kick (entry) {
    const player = entry && entry.Player
    const client = entry && entry.SocketInfo
    if (!player || !client || client.destroyed) return false
    try {
      const LoginFailedMessage = require('../Packets/Messages/Server/Login/LoginFailedMessage')
      player.err_code = BanList.error_code()
      player.logged_in = false
      new LoginFailedMessage(client, player, BanList.message()).send()
    } catch (error) {
      console.warn('Ban | alert not sent:', error.message)
    }
    const timer = setTimeout(() => {
      try { client.end() } catch (ignored) {}
      const hard = setTimeout(() => { try { client.destroy() } catch (ignored) {} }, 2000)
      if (hard.unref) hard.unref()
    }, 1500)
    if (timer.unref) timer.unref()
    return true
  }

  static sweep (server) {
    const clients = server && server.Clients && server.Clients.Clients
    if (!clients) return 0
    let count = 0
    for (const entry of Object.values(clients)) {
      const player = entry && entry.Player
      if (!player || player._ban_kicked || !BanList.is_banned_player(player)) continue
      if (BanList.kick(entry)) {
        player._ban_kicked = true
        count += 1
      }
    }
    if (count) console.log(`Ban | ${count} banned account(s) disconnected`)
    return count
  }

  static watch (server, intervalMs = 5000) {
    BanList.stop()
    BanList._timer = setInterval(() => {
      try { BanList.sweep(server) } catch (error) { console.warn('Ban | sweep failed:', error.message) }
    }, intervalMs)
    if (BanList._timer.unref) BanList._timer.unref()
  }

  static stop () {
    if (BanList._timer) clearInterval(BanList._timer)
    BanList._timer = null
  }
}

BanList._cache = null
BanList._mtime = -1
BanList._file = null
BanList._timer = null

module.exports = BanList
