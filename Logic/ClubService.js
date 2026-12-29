'use strict'

const fs = require('fs')
const path = require('path')

const { openDatabase: sqlite3 } = require('../Database/SqliteDriver')

const DataBase = require('../Database/DatabaseManager')
const PresenceService = require('./PresenceService')
const { ValueError } = require('../Utils/Errors')

class ClubError extends ValueError {
  constructor (message, code = 42) {
    super(message)
    this.name = 'ClubError'
    this.code = code
  }
}

function toInteger (value, defaultValue = 0) {
  if (typeof value === 'bigint') {
    return Number(value)
  }
  const parsed = Number(value)
  if (Number.isNaN(parsed) || !Number.isFinite(parsed)) {
    return defaultValue
  }
  return Math.trunc(parsed)
}

class ClubService {
  static get MAX_MEMBERS () { return 100 }
  static get STREAM_LIMIT () { return 50 }
  static get STREAM_MAX_PAGE () { return 200 }
  static get MAX_MESSAGE_LENGTH () { return 1024 }

  static _now () {
    return Math.floor(Date.now() / 1000)
  }

  static _text (value, maximum, required = false) {
    const text = String(value !== undefined && value !== null ? value : '')
    const size = Buffer.byteLength(text, 'utf-8')
    if (required && !text.trim()) {
      throw new ClubError('Nome do clube obrigatório')
    }
    if (size > maximum) {
      throw new ClubError('Texto do clube muito longo')
    }
    return text
  }

  static _membership (connection, playerId) {
    const row = connection.prepare(
      'SELECT clubID, clubRole FROM players WHERE lowID = ?'
    ).get(playerId)
    if (row === undefined) {
      throw new ClubError('Conta não encontrada')
    }
    return [Math.trunc(row.clubID), Math.trunc(row.clubRole)]
  }

  static _set_membership (connection, playerId, clubId, role, seen = false) {
    let progression = null
    let info
    if (seen) {
      const row = connection.prepare('SELECT 1 FROM players WHERE lowID = ?').get(playerId)
      if (row === undefined) {
        throw new ClubError('Conta não encontrada')
      }
      progression = DataBase._read_state(connection, playerId, 'progression')
      progression.clubLastSeenMessageID = 0
      info = connection.prepare(
        'UPDATE players SET clubID = ?, clubRole = ? WHERE lowID = ?'
      ).run(clubId, role, playerId)
      DataBase._write_state(connection, playerId, 'progression', progression)
    } else {
      info = connection.prepare(
        'UPDATE players SET clubID = ?, clubRole = ? WHERE lowID = ?'
      ).run(clubId, role, playerId)
    }
    if (info.changes !== 1) {
      throw new ClubError('Conta não encontrada')
    }
    return progression
  }

  static _sync_player (player, clubId, role, progression = null) {
    player.club_low_id = clubId
    player.club_role = role
    if (progression !== null && progression !== undefined && 'clubLastSeenMessageID' in progression) {
      let current = player.progression
      if (typeof current !== 'object' || current === null || Array.isArray(current)) {
        current = {}
        player.progression = current
      }
      current.clubLastSeenMessageID = progression.clubLastSeenMessageID
    }
  }

  static _sync_actor (player) {
    return DataBase._connection((connection) => {
      const [clubId, role] = ClubService._membership(connection, Math.trunc(player.low_id))
      const progression = DataBase._read_state(connection, Math.trunc(player.low_id), 'progression')
      ClubService._sync_player(player, clubId, role, progression)
    })
  }

  static refresh_online_player (actor, playerId) {
    const registry = actor.ClientDict !== undefined ? actor.ClientDict : null
    if (!registry) {
      return null
    }
    const entry = (registry.Clients || {})[String(Math.trunc(playerId))]
    const livePlayer = entry === undefined || entry === null ? null : entry.Player
    if (livePlayer === null || livePlayer === undefined) {
      return null
    }
    return DataBase._connection((connection) => {
      const [clubId, role] = ClubService._membership(connection, Math.trunc(playerId))
      const progression = DataBase._read_state(connection, Math.trunc(playerId), 'progression')
      ClubService._sync_player(livePlayer, clubId, role, progression)
      return livePlayer
    })
  }

  static _add_message (connection, clubId, event, tick, player, message, role = null) {
    const now = ClubService._now()
    const messageRole = role === null || role === undefined
      ? Math.trunc(player.club_role || 0)
      : Math.trunc(role)
    const countRow = connection.prepare(
      'SELECT COUNT(*) + 1 AS position FROM club_messages WHERE club_id = ?'
    ).get(clubId)
    const info = connection.prepare(
      'INSERT INTO club_messages ' +
      '(club_id, event, tick, player_id, player_name, player_role, message, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      clubId, event, tick, Math.trunc(player.low_id || 0),
      String(player.name || ''),
      messageRole, String(message), now
    )
    return {
      id: Number(info.lastInsertRowid),
      position: Math.trunc(countRow.position),
      event,
      tick,
      player_id: Math.trunc(player.low_id || 0),
      player_name: String(player.name || ''),
      player_role: messageRole,
      message: String(message),
      created_at: now
    }
  }

  static _member_ranks (connection, clubId) {
    const rows = connection.prepare(
      'SELECT e.player_id, e.path, e.node_type, e.value_integer, e.value_real, e.value_text ' +
      'FROM club_members m JOIN player_state_entries e ' +
      "ON e.player_id = m.player_id AND e.domain = 'brawlersTrophiesForRank' " +
      "WHERE m.club_id = ? AND (e.path = '' OR e.parent_path = '')"
    ).all(clubId)
    const roots = new Map()
    const best = new Map()
    for (const row of rows) {
      const id = Math.trunc(row.player_id)
      if (row.path === '') {
        roots.set(id, row.node_type)
        continue
      }
      let value = 0
      if (row.node_type === 'integer' || row.node_type === 'boolean') value = Number(row.value_integer || 0)
      else if (row.node_type === 'real') value = Number(row.value_real || 0)
      else if (row.node_type === 'text') value = Number(row.value_text || 0)
      value = Math.trunc(value)
      if (!Number.isFinite(value)) value = 0
      const previous = best.get(id)
      if (previous === undefined || value > previous) best.set(id, value)
    }
    const ranks = new Map()
    for (const [id, value] of best) {
      if (roots.get(id) === 'object') ranks.set(id, value)
    }
    return ranks
  }

  static _club (connection, clubId, currentPlayer = null) {
    const row = connection.prepare(
      'SELECT id, name, description, region, badge_id, type, ' +
      'required_trophies, family_friendly, created_at FROM clubs WHERE id = ?'
    ).get(clubId)
    if (row === undefined) {
      return null
    }
    const memberRows = connection.prepare(
      'SELECT p.lowID, p.name, p.trophies, m.role, p.online, ' +
      'p.profileIcon, p.namecolor, p.playerExp, m.joined_at, sp.last_activity_at ' +
      'FROM club_members m JOIN players p ON p.lowID = m.player_id ' +
      'LEFT JOIN social_presence sp ON sp.player_id = p.lowID ' +
      'WHERE m.club_id = ? ORDER BY m.joined_at ASC, p.lowID ASC'
    ).all(clubId)
    const ranks = ClubService._member_ranks(connection, clubId)
    const members = []
    for (const member of memberRows) {
      const rank = ranks.get(Math.trunc(member.lowID)) || 0
      let status = PresenceService.status(member.lowID, member.online)
      if (
        currentPlayer !== null && currentPlayer !== undefined &&
        Math.trunc(currentPlayer.low_id || 0) === Math.trunc(member.lowID)
      ) {
        status = Math.trunc(currentPlayer.online || 0)
      }
      const elapsed = PresenceService.elapsed(
        status, member.last_activity_at !== undefined ? member.last_activity_at : null
      )
      if (status === 0 && elapsed === -1) {
        status = -1
      }
      members.push({
        low_id: Math.trunc(member.lowID),
        name: member.name,
        trophies: Math.trunc(member.trophies),
        role: Math.trunc(member.role),
        status,
        last_seen_seconds: elapsed,
        rank,
        profile_icon: Math.trunc(member.profileIcon),
        name_color: Math.trunc(member.namecolor),
        experience: Math.trunc(member.playerExp),
        joined_at: Math.trunc(member.joined_at)
      })
    }
    return {
      id: Math.trunc(row.id),
      name: row.name,
      description: row.description,
      region: row.region,
      badge_id: Math.trunc(row.badge_id),
      type: Math.trunc(row.type),
      required_trophies: Math.trunc(row.required_trophies),
      family_friendly: Math.trunc(row.family_friendly),
      created_at: Math.trunc(row.created_at),
      members,
      member_ids: members.map((member) => member.low_id),
      member_count: members.length,
      online_count: members.filter(
        (member) => member.status > 0 && member.status !== 6
      ).length,
      trophies: members.reduce((total, member) => total + member.trophies, 0)
    }
  }

  static get_club (clubId, currentPlayer = null) {
    return DataBase._connection((connection) =>
      ClubService._club(connection, Math.trunc(clubId), currentPlayer)
    )
  }

  static is_member (playerId, clubId) {
    return DataBase._connection((connection) =>
      connection.prepare(
        'SELECT 1 FROM club_members WHERE player_id = ? AND club_id = ?'
      ).get(Math.trunc(playerId), Math.trunc(clubId)) !== undefined
    )
  }

  static get_own_club (player) {
    let role
    let club
    DataBase._connection((connection) => {
      ;[club, role] = ClubService._membership(connection, Math.trunc(player.low_id))
      const clubId = club
      club = clubId ? ClubService._club(connection, clubId, player) : null
    })
    return [club, role !== undefined ? role : 0]
  }

  static push_presence (player) {
    const clubId = Math.trunc(player.club_low_id || 0)
    if (!clubId) {
      return 0
    }
    const recipients = DataBase._connection((connection) =>
      connection.prepare(
        'SELECT player_id FROM club_members WHERE club_id = ?'
      ).all(clubId).map((row) => Math.trunc(row.player_id))
    )
    const AllianceMemberEntryMessage = require('../Packets/Messages/Server/Alliance/AllianceMemberEntryMessage')
    let delivered = 0
    const ownId = Math.trunc(player.low_id || 0)
    for (const recipient of recipients) {
      if (recipient === ownId) {
        continue
      }
      if (new AllianceMemberEntryMessage(null, player).sendWithLowID(recipient)) {
        delivered += 1
      }
    }
    return delivered
  }

  static count_messages (clubId) {
    return DataBase._connection((connection) => Math.trunc(connection.prepare(
      'SELECT COUNT(*) AS total FROM club_messages WHERE club_id = ?'
    ).get(Math.trunc(clubId)).total))
  }

  static get_messages (clubId, limit = ClubService.STREAM_LIMIT, beforePosition = 0) {
    clubId = Math.trunc(clubId)
    const size = Math.max(1, Math.min(ClubService.STREAM_MAX_PAGE, Math.trunc(Number(limit) || ClubService.STREAM_LIMIT)))
    const result = DataBase._connection((connection) => {
      const total = Math.trunc(connection.prepare(
        'SELECT COUNT(*) AS total FROM club_messages WHERE club_id = ?'
      ).get(clubId).total)
      const end = beforePosition > 0 ? Math.min(total, Math.trunc(beforePosition) - 1) : total
      if (end <= 0) return { first: 1, rows: [] }
      const rows = connection.prepare(
        'SELECT id, event, tick, player_id, player_name, player_role, message, created_at ' +
        'FROM club_messages WHERE club_id = ? ORDER BY id DESC LIMIT ? OFFSET ?'
      ).all(clubId, size, total - end)
      rows.reverse()
      return { first: end - rows.length + 1, rows }
    })
    const messages = []
    let position = result.first
    for (const row of result.rows) {
      const entry = ClubService._stream_entry(row, position++)
      if (entry !== null) messages.push(entry)
    }
    return messages
  }

  static _stream_entry (row, position) {
    const event = Math.trunc(Number(row.event))
    const message = row.message === null || row.message === undefined ? '' : String(row.message)
    if (event !== 2 && event !== 4) return null
    if (event === 4 && !/^-?\d+$/.test(message)) return null
    return {
      id: Math.trunc(row.id),
      event,
      tick: Math.trunc(Number(row.tick) || 0),
      player_id: Math.trunc(Number(row.player_id) || 0),
      player_name: row.player_name === null || row.player_name === undefined ? '' : String(row.player_name),
      player_role: Math.trunc(Number(row.player_role) || 0),
      message: message.length > ClubService.MAX_MESSAGE_LENGTH ? message.slice(0, ClubService.MAX_MESSAGE_LENGTH) : message,
      created_at: Math.trunc(Number(row.created_at) || 0),
      position
    }
  }

  static create (player, clubId, name, description, badgeId, clubType, requiredTrophies, familyFriendly) {
    clubId = Math.trunc(clubId)
    name = ClubService._text(name, 96, true)
    description = ClubService._text(description, 1024)
    badgeId = Math.trunc(badgeId)
    clubType = Math.trunc(clubType)
    requiredTrophies = Math.trunc(requiredTrophies)
    familyFriendly = Math.trunc(familyFriendly)
    if (clubId <= 0 || badgeId < 0 || ![1, 2, 3].includes(clubType)) {
      throw new ClubError('Configuração de clube inválida')
    }
    if (!(requiredTrophies >= 0 && requiredTrophies <= 1000000) || ![0, 1].includes(familyFriendly)) {
      throw new ClubError('Configuração de clube inválida')
    }
    const now = ClubService._now()
    const club = DataBase._connection((connection) => {
      connection.exec('BEGIN IMMEDIATE')
      const [currentClub] = ClubService._membership(connection, player.low_id)
      if (currentClub) {
        throw new ClubError('O jogador já pertence a um clube')
      }
      if (connection.prepare('SELECT 1 FROM clubs WHERE id = ?').get(clubId)) {
        throw new ClubError('ID de clube já utilizado')
      }
      connection.prepare(
        'INSERT INTO clubs ' +
        '(id, name, description, region, badge_id, type, required_trophies, family_friendly, created_at) ' +
        'VALUES (?, ?, ?, \'RU\', ?, ?, ?, ?, ?)'
      ).run(clubId, name, description, badgeId, clubType, requiredTrophies, familyFriendly, now)
      connection.prepare(
        'INSERT INTO club_members (club_id, player_id, role, joined_at) VALUES (?, ?, 2, ?)'
      ).run(clubId, player.low_id, now)
      ClubService._set_membership(connection, player.low_id, clubId, 2, true)
      return ClubService._club(connection, clubId)
    }, true)
    ClubService._sync_actor(player)
    return [club, null]
  }

  static chat (player, text) {
    text = ClubService._text(text, 1024, true)
    return DataBase._connection((connection) => {
      connection.exec('BEGIN IMMEDIATE')
      const [clubId, role] = ClubService._membership(connection, player.low_id)
      if (!clubId || role <= 0) {
        throw new ClubError('O jogador não pertence a um clube')
      }
      if (connection.prepare('SELECT 1 FROM clubs WHERE id = ?').get(clubId) === undefined) {
        throw new ClubError('Clube não encontrado')
      }
      const entry = ClubService._add_message(connection, clubId, 2, 0, player, text, role)
      const memberIds = connection.prepare(
        'SELECT player_id FROM club_members WHERE club_id = ?'
      ).all(clubId).map((row) => Math.trunc(row.player_id))
      return [clubId, entry, memberIds]
    }, true)
  }

  static migrate_legacy (clubsPath = 'Database/clubs.db', chatsDirectory = 'Database/Chats') {
    const emptyResult = { clubs: 0, members: 0, messages: 0, notifications: 0 }
    const resolvedClubs = path.resolve(clubsPath)
    if (!fs.existsSync(resolvedClubs) || fs.statSync(resolvedClubs).size === 0) {
      return emptyResult
    }
    let rows
    try {
      const legacy = new sqlite3(resolvedClubs, { readonly: true })
      try {
        rows = legacy.prepare('SELECT * FROM clubs').raw().all()
      } finally {
        legacy.close()
      }
    } catch (error) {
      return emptyResult
    }
    const counts = { clubs: 0, members: 0, messages: 0, notifications: 0 }
    const now = ClubService._now()
    DataBase._connection((connection) => {
      for (const row of rows) {
        if (row.length < 10) {
          continue
        }
        const clubId = Math.trunc(row[0])
        let info = connection.prepare(
          'INSERT OR IGNORE INTO clubs ' +
          '(id, name, description, region, badge_id, type, required_trophies, family_friendly, created_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)'
        ).run(clubId, String(row[1]), String(row[2]), String(row[3]), Math.trunc(row[4]), Math.trunc(row[5]), Math.trunc(row[6]), now)
        counts.clubs += info.changes
        let members
        try {
          members = JSON.parse(row[8] || '{}')
          if (typeof members !== 'object' || members === null) {
            members = {}
          }
        } catch (error) {
          members = {}
        }
        for (const playerKey of Object.keys(members)) {
          if (playerKey === 'totalmembers') {
            continue
          }
          const playerId = Math.trunc(Number(playerKey))
          if (Number.isNaN(playerId)) {
            continue
          }
          const account = connection.prepare(
            'SELECT clubID, clubRole FROM players WHERE lowID = ?'
          ).get(playerId)
          const data = members[playerKey]
          if (account === undefined || Math.trunc(account.clubID) !== clubId) {
            continue
          }
          const role = (typeof data === 'object' && data !== null && data.role !== undefined)
            ? Math.trunc(data.role)
            : Math.trunc(account.clubRole)
          info = connection.prepare(
            'INSERT OR IGNORE INTO club_members (club_id, player_id, role, joined_at) VALUES (?, ?, ?, ?)'
          ).run(clubId, playerId, role || 1, now)
          counts.members += info.changes
        }
        const chatPath = path.join(path.resolve(chatsDirectory), `${clubId}.db`)
        if (fs.existsSync(chatPath) && fs.statSync(chatPath).size) {
          const hasMessages = connection.prepare(
            'SELECT 1 FROM club_messages WHERE club_id = ? LIMIT 1'
          ).get(clubId)
          if (!hasMessages) {
            let messages
            try {
              const chat = new sqlite3(chatPath, { readonly: true })
              try {
                messages = chat.prepare('SELECT * FROM chats').raw().all()
              } finally {
                chat.close()
              }
            } catch (error) {
              messages = []
            }
            for (const message of messages) {
              if (message.length < 6) {
                continue
              }
              connection.prepare(
                'INSERT INTO club_messages ' +
                '(club_id, event, tick, player_id, player_name, player_role, message, created_at) ' +
                'VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
              ).run(
                clubId, Math.trunc(message[0]), Math.trunc(message[1]),
                Math.trunc(message[2]), String(message[3]), Math.trunc(message[4]),
                String(message[5]), now
              )
              counts.messages += 1
            }
          }
        }
        let notifications
        try {
          notifications = JSON.parse(row[9] || '{}')
          if (typeof notifications !== 'object' || notifications === null) {
            notifications = {}
          }
        } catch (error) {
          notifications = {}
        }
        const hasNotifications = connection.prepare(
          'SELECT 1 FROM club_notifications WHERE club_id = ? LIMIT 1'
        ).get(clubId)
        if (!hasNotifications) {
          for (const notification of Object.values(notifications)) {
            if (typeof notification !== 'object' || notification === null) {
              continue
            }
            connection.prepare(
              'INSERT INTO club_notifications (club_id, text, sender_id, created_at) VALUES (?, ?, ?, ?)'
            ).run(
              clubId, String(notification.text !== undefined ? notification.text : ''),
              Math.trunc(notification.by !== undefined ? notification.by : 0),
              Math.trunc(notification.timer !== undefined ? notification.timer : now)
            )
            counts.notifications += 1
          }
        }
      }
    }, true)
    return counts
  }
}

module.exports = { ClubService, ClubError }
module.exports.default = ClubService
