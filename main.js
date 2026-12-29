'use strict'
const net = require('net')
const path = require('node:path')
if (require.main === module) process.chdir(__dirname)

const { Crypto, CryptoError } = require('./Core/Crypto')
const Device = require('./Logic/Device')
const { Players } = require('./Logic/Player')
const packets = require('./Packets/LogicMessageFactory')
const Config = require('./Utils/Config')
const Helpers = require('./Utils/Helpers')
const { AsyncLock, AccountLocks } = require('./Utils/AsyncLock')
const { ValueError, ConnectionError } = require('./Utils/Errors')

const LOGGER = {
  warning: (...args) => console.warn(...args),
  exception: (...args) => console.error(...args)
}

function optionalRequire (path) {
  try {
    return require(path)
  } catch (error) {
    if (error && error.code === 'MODULE_NOT_FOUND' && String(error.message).includes(path)) {
      return null
    }
    throw error
  }
}

function socketErrorName (code) {
  switch (code) {
    case 'EPIPE': return 'BrokenPipeError'
    case 'ECONNRESET': return 'ConnectionResetError'
    case 'ECONNABORTED': return 'ConnectionAbortedError'
    case 'ETIMEDOUT': return 'timeout'
    default: return 'OSError'
  }
}

class Server {
  constructor (ip = null, port = null) {
    const settings = Config.GetValue()
    this.ip = ip !== null && ip !== undefined ? ip : (settings.ServerIP !== undefined ? settings.ServerIP : '0.0.0.0')
    this.port = port !== null && port !== undefined ? port : (settings.ServerPort !== undefined ? settings.ServerPort : 9339)
    this._ephemeralPort = port === 0
    this.max_packet_size = settings.MaxPacketSize !== undefined ? settings.MaxPacketSize : 1024 * 1024
    this.crypto_settings = settings.Crypto !== undefined ? settings.Crypto : { Enabled: true }
    this.clients_lock = new AsyncLock()
    this._account_locks = new AccountLocks()
    this.Clients = {
      ClientCounts: 0,
      Clients: {},
      RegistryLock: this.clients_lock,
      AccountLock: (lowId) => this.account_lock(lowId)
    }
    this.running = false
    this.server = null

    const PresenceService = optionalRequire('./Logic/PresenceService')
    if (PresenceService) PresenceService.bind_clients(this.Clients)
  }

  account_lock (lowId) {
    return this._account_locks.acquire(lowId)
  }


  async start () {
    const settings = Config.GetValue()

    new Crypto(this.crypto_settings)

    let ClubService = optionalRequire('./Logic/ClubService')
    if (ClubService && ClubService.ClubService) ClubService = ClubService.ClubService
    if (ClubService) {
      ClubService.migrate_legacy()
    }


    this.running = true
    this.server = net.createServer((client) => this._on_connection(client))
    await new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(this.port, this.ip, () => resolve())
    })
    this.port = this.server.address().port

    try {
      const Fingerprint = require('./Utils/Fingerprint')
      Fingerprint.ensure()
    } catch (error) {}

    try {
      require('./Logic/Maintenance').watch(this)
    } catch (error) {}

    try {
      require('./Logic/BanList').watch(this)
    } catch (error) {}

    console.log(`Server started in ${this.ip}:${this.port}`)
  }

  players_online () {
    const registry = (this.Clients && this.Clients.Clients) || {}
    let count = 0
    for (const entry of Object.values(registry)) {
      if (entry && entry.SocketInfo && !entry.SocketInfo.destroyed) count += 1
    }
    return count
  }

  _on_connection (client) {
    if (!this.running) {
      client.destroy()
      return
    }
    client.setNoDelay(true)
    Helpers.PlayersCount += 1
    const address = [client.remoteAddress, client.remotePort]
    console.log(`[Server] New connection from ${address[0]}`)
    new ClientThread(client, address, this).start()
  }

  close () {
    this.running = false
    if (this.server) {
      try {
        this.server.close()
      } catch (error) {
      }
    }
    return Promise.resolve()
  }

  register_client (player, client, address = null) {
    return this.account_lock((player.low_id ?? 0)).run(
      () => this._register_client_locked(player, client, address)
    )
  }

  _register_client_locked (player, client, address = null) {
    const key = String(player.low_id)
    const DataBase = require('./Database/DatabaseManager')
    const now = Math.floor(Date.now() / 1000)
    const online = Math.trunc((player.online ?? 1) || 0)
    if (!DataBase.update_presence(player, online, now)) {
      throw new ValueError('Conta não encontrada ao registrar presença')
    }
    player.last_activity_at = now
    this.Clients.Clients[String(player.low_id)] = {
      SocketInfo: client,
      Crypto: player.crypto,
      Lock: player.send_lock,
      Status: online,
      StatusSince: now,
      LastActivity: now,
      Player: player
    }
    this.Clients.ClientCounts = Object.keys(this.Clients.Clients).length
    player.ClientDict = this.Clients

    let ClubService = optionalRequire('./Logic/ClubService')
    if (ClubService && ClubService.ClubService) ClubService = ClubService.ClubService
    if (ClubService) ClubService.refresh_online_player(player, player.low_id)



    const PresenceService = optionalRequire('./Logic/PresenceService')
    if (PresenceService) PresenceService.publish(player)

    console.log(
      `Server | Account ${player.low_id} logged in; players online: ` +
      `${this.Clients.ClientCounts}`
    )
  }

  unregister_client (player, client) {
    return this.account_lock((player.low_id ?? 0)).run(
      () => this._unregister_client_locked(player, client)
    )
  }

  _unregister_client_locked (player, client) {
    const key = String((player.low_id ?? 0))
    const current = this.Clients.Clients[key]
    if (current && current.SocketInfo === client) {
      delete this.Clients.Clients[key]
    }
    this.Clients.ClientCounts = Object.keys(this.Clients.Clients).length

  }
}

Server.Clients = { ClientCounts: 0, Clients: {} }

class ClientThread {
  constructor (client, address, server) {
    this.client = client
    this.address = address
    this.server = server
    this.device = new Device(client)
    this.player = new Players(this.device)
    this.player.crypto = new Crypto(server.crypto_settings)
    this.player.ClientDict = server.Clients

    this._rx = Buffer.alloc(0)
    this._queue = Promise.resolve()
    this._finished = false
    this._socket_error = null
  }

  start () {
    try { this.client.setKeepAlive(true, ClientThread.TCP_KEEPALIVE_MS) } catch (ignored) {}
    this._login_timer = setTimeout(() => {
      this._login_timer = null
      this._queue = this._queue.then(() => {
        if (!this._finished && !(this.player.logged_in ?? false)) return this._finish('login not completed in time')
      }).catch(() => {})
    }, ClientThread.LOGIN_TIMEOUT_MS)
    if (this._login_timer.unref) this._login_timer.unref()
    this.client.on('data', (chunk) => this._on_data(chunk))
    this.client.on('error', (error) => this._on_error(error))
    this.client.on('close', () => this._on_close())
  }

  _on_data (chunk) {
    if (this._finished) return
    this._rx = this._rx.length ? Buffer.concat([this._rx, chunk]) : chunk
    this._queue = this._queue.then(() => this._drain()).catch(() => {})
  }

  _on_error (error) {
    this._socket_error = error
    try {
      this.client.destroy()
    } catch (ignored) {
    }
  }

  _on_close () {
    const finalize = () => {
      if (this._finished) return
      let reason
      if (this._socket_error) {
        reason = `${socketErrorName(this._socket_error.code)}: ${this._socket_error.message}`
      } else if (this._rx.length > 0) {
        reason = 'ConnectionError: Connection closed in the middle of a packet'
      } else {
        reason = 'client EOF (the APK closed the socket)'
      }
      this._finish(reason)
    }
    this._queue = this._queue.then(finalize).catch(() => finalize())
  }

  async _drain () {
    while (!this._finished) {
      if (this._rx.length < 7) return

      const packetId = this._rx.readUInt16BE(0)
      const length = this._rx.readUIntBE(2, 3)

      if (length > this.server.max_packet_size) {
        const reason = `invalid packet length ${length} for ID ${packetId}`
        LOGGER.warning(`Closing ${this.address[0]}: packet ${packetId} has invalid length ${length}`)
        await this._finish(reason)
        return
      }

      if (this._rx.length < 7 + length) return

      const data = length
        ? Buffer.from(this._rx.buffer, this._rx.byteOffset + 7, length)
        : Buffer.alloc(0)
      this._rx = this._rx.subarray(7 + length)

      try {
        await this._step(packetId, data)
      } catch (error) {
        await this._fail_dispatch(error)
        return
      }
    }
  }

  async _step (packetId, data) {
    let decrypted
    try {
      decrypted = this.player.crypto.decrypt(packetId, data)
    } catch (error) {
      if (error instanceof CryptoError) {
        const reason = `crypto error on packet ${packetId}: ${error.message}`
        LOGGER.warning(`Cryptography error from ${this.address[0]} on packet ${packetId}: ${error.message}`)
        await this._finish(reason)
        return
      }
      throw error
    }

    if (this._finished) return

    if (this.player.logged_in ?? false) {
      const accountIds = this._dispatch_account_ids(packetId, decrypted)
      await this.server._account_locks.run(accountIds, async () => {
        if (this._finished) return
        const PresenceService = optionalRequire('./Logic/PresenceService')
        if (PresenceService && !PresenceService.record_activity(this.player, this.client)) {
          throw new ConnectionError('Sessão substituída')
        }
        if (packetId === 10101) {
          throw new ConnectionError('Login repetido na sessão autenticada')
        }
        await this._dispatch(packetId, decrypted)
      })
    } else {
      await this._dispatch(packetId, decrypted)
    }
  }

  async _fail_dispatch (error) {
    let reason
    if (
      error instanceof ConnectionError ||
      ['ConnectionAbortedError', 'ConnectionResetError', 'BrokenPipeError'].includes(error.name)
    ) {
      reason = `${error.name}: ${error.message}`
    } else if (error && error.code && String(error.code).startsWith('E')) {
      reason = `${socketErrorName(error.code)}: ${error.message}`
    } else if (error instanceof ValueError) {
      reason = `malformed packet: ${error.message}`
      LOGGER.warning(`Malformed packet from ${this.address[0]}: ${error.message}`)
    } else {
      reason = `server error: ${error.name}: ${error.message}`
      LOGGER.exception(`Unhandled client error from ${this.address[0]}`, error && error.stack ? error.stack : error)
    }
    await this._finish(reason)
  }

  async _finish (reason) {
    if (this._finished) return
    this._finished = true
    if (this._login_timer) { clearTimeout(this._login_timer); this._login_timer = null }

    const battle = this.player.battle_thread
    if (battle != null) {
      battle.started = 0
    }
    this.player.battle_thread = null
    this.player.battle_end = null
    this.player.battle_end_id = null

    await this.server.account_lock((this.player.low_id ?? 0)).run(async () => {
      if (this.player.logged_in ?? false) {
        try {
          const PresenceService = optionalRequire('./Logic/PresenceService')
          if (
            PresenceService &&
            PresenceService.set_status(this.player, 0, this.client, true)
          ) {
            PresenceService.publish(this.player)
          }
        } catch (error) {
          LOGGER.warning(`Could not clear online state for ${this.player.low_id}`)
        }
        this.player.logged_in = false
      }

      await this.server.unregister_client(this.player, this.client)
    })

    try {
      this.client.destroy()
    } catch (ignored) {
    }
    Helpers.PlayersCount = Math.max(0, Helpers.PlayersCount - 1)
    console.log(`[Server] Connection closed (${this.address[0]})`)

  }

  async _finish_login (message) {
    const accountId = Math.trunc((this.player.low_id ?? 0) || 0)
    return this.server.account_lock(accountId).run(async () => {
      const DataBase = require('./Database/DatabaseManager')
      if (!DataBase.loadAccount(message) || this.player.low_id !== accountId) {
        return message._fail(9, 'Invalid account credentials.')
      }
      const BanList = require('./Logic/BanList')
      if (BanList.is_banned_player(this.player)) {
        return message._fail(BanList.error_code(), BanList.message())
      }
      const success = await message._send_success(true)
      if (!success) {
        return false
      }
      await this.server.register_client(this.player, this.client, this.address)
      const clubId = Math.trunc((this.player.club_low_id ?? 0) || 0)
      if (clubId) {
        const AllianceDataMessage = require('./Packets/Messages/Server/Alliance/Alliance_Data_Message')
        new AllianceDataMessage(this.client, this.player, 0, clubId).send()
      }
      return true
    })
  }

  _dispatch_account_ids (packetId, data) {
    const ids = new Set([Math.trunc(this.player.low_id)])
    return [...ids].sort((a, b) => a - b)
  }

  async _dispatch (packetId, data) {
    if (!(this.player.logged_in ?? false) && ![10099, 10100, 10101, 10107, 10108].includes(packetId)) return
    const MessageClass = packets.get(packetId)
    if (MessageClass == null) {
      console.log(`Client | Unhandled packet ${packetId}; length: ${data.length}`)
      return
    }
    const message = new MessageClass(this.client, this.player, data)
    const settings = Config.Get()
    if ((settings.ShowPacketsInLog ?? false) && (settings.LogKeepAlivePackets === true || (packetId !== 10108 && packetId !== 10107))) {
      console.log(
        `Client | ${message.constructor.name} received; ` +
        `ID: ${packetId}. Length: ${data.length}`
      )
    }
    if (packetId === 10101) {
      message.account_lock = (lowId) => this.server.account_lock(lowId)
      message.finish_login = (msg) => this._finish_login(msg)
    }
    message.decode()
    await message.process()
  }
}

ClientThread.LOGIN_TIMEOUT_MS = 45 * 1000
ClientThread.TCP_KEEPALIVE_MS = 60 * 1000

module.exports = { Server, ClientThread }

if (require.main === module) {
  const server = new Server()
  let stopping = false
  const shutdown = () => {
    if (stopping) return
    stopping = true
    console.log('\nServer | Server stopped')
    server.running = false
    try {
      const PresenceService = optionalRequire('./Logic/PresenceService')
      if (PresenceService) PresenceService.flush_activity()
      const DataBase = require('./Database/DatabaseManager')
      DataBase.resetOnlineStatus()
      DataBase.close_connection()
    } catch (error) {
      LOGGER.warning('Could not reset account online states during shutdown')
    }
    server.close()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  process.on('unhandledRejection', (reason) => {
    LOGGER.exception('Unhandled promise rejection (server kept running)', reason && reason.stack ? reason.stack : reason)
  })
  server.start().catch((error) => {
    LOGGER.exception('Server failed', error && error.stack ? error.stack : error)
    process.exit(1)
  })
}
