'use strict'

const fs = require('fs')

const DataBase = require('../../../../Database/DatabaseManager')
const OwnHomeDataMessage = require('../../Server/Home/OwnHomeDataMessage')
const LoginFailedMessage = require('../../Server/Login/LoginFailedMessage')
const LoginOkMessage = require('../../Server/Login/LoginOkMessage')
const Config = require('../../../../Utils/Config')
const Helpers = require('../../../../Utils/Helpers')
const BanList = require('../../../../Logic/BanList')
const { BSMessageReader } = require('../../../../Utils/Reader')

const LOGGER = {
  info: (...args) => console.log(...args),
  warning: (...args) => console.warn(...args),
  exception: (...args) => console.error(...args)
}

class LoginMessage extends BSMessageReader {
  constructor (client, player, initialBytes) {
    super(initialBytes)
    this.initial_bytes = initialBytes
    this.player = player
    this.client = client
    this.scid_token = null
    this.scid_account = null
    this.scid_error = false
    this.banned = { banned_low_id: [] }
  }

  decode () {
    this.enable_native_v13()
    this.player.high_id = this.read_int()
    this.player.low_id = this.read_int()
    this.player.token = this.read_string()

    this.major = this.read_int()
    this.minor = this.read_int()
    this.build = this.read_int()
    this.fingerprint_sha = this.read_string()

    this.read_string()
    this.player.device.OpenUDID = this.read_string()
    this.player.device.AndroidID = this.read_string()
    this.player.device.OSVersion = this.read_string()
    try {
      this._decode_optional_fields()
    } catch (error) {
      if (error instanceof Error) {
        this.scid_error = true
      } else {
        throw error
      }
    }

    try {
      this.banned = JSON.parse(fs.readFileSync('JSON/banned.json', 'utf-8'))
    } catch (error) {
      LOGGER.warning('Could not read JSON/banned.json; assuming no bans')
    }
  }

  _at_end () {
    return this.tell() >= this.initial_bytes.length
  }

  _decode_optional_fields () {
    if (this._at_end()) return
    this.readScId()
    this.read_string()
    if (this._at_end()) return
    this.read_string()
    if (this._at_end()) return
    this.read_string()
    if (this._at_end()) return
    this.read_boolean()
    if (this._at_end()) return
    this.read_string()
    this.read_string()
    if (this._at_end()) return
    this.read_string()
    if (this._at_end()) return
    this.read_boolean()
    this.read_string()
    if (this._at_end()) return
    this.read_int()
    if (this._at_end()) return
    this.read_Vint()
    this.read_string()
    this.read_string()
    if (this._at_end()) return
    this.read_string()
    if (this._at_end()) return
    this.read_string()
    this.read_string()
    this.read_Vint()
    if (this._at_end()) return
    this.read_string()
    this.read_string()
    this.read_string()
    if (this._at_end()) return

    const envelopeSize = this.read_int()
    if (envelopeSize === 0xFFFFFFFF || envelopeSize <= 0) {
      return
    }
    if (envelopeSize > 0 && envelopeSize <= 65536) {
      this._read_exact(envelopeSize)
    }
  }

  _fail (errorCode, message = '') {
    const helloVersion = [
      this.player.client_major !== undefined ? this.player.client_major : null,
      this.player.client_minor !== undefined ? this.player.client_minor : null,
      this.player.client_build !== undefined ? this.player.client_build : null
    ]
    LOGGER.warning(
      `Login rejected: code=${errorCode} version=${this.major}.${this.minor}.${this.build} ` +
      `hello=${helloVersion} maintenance=${this.player.maintenance} ` +
      `patch=${this.player.patch}`
    )
    this.player.err_code = errorCode
    this.player.logged_in = false
    new LoginFailedMessage(this.client, this.player, message).send()
    return false
  }

  async _send_success (deferRegistration = false) {
    this.player.online = 2
    if (!deferRegistration) {
      DataBase.replaceValue(this, 'online', 2)
    }
    new LoginOkMessage(this.client, this.player).send()
    const { ResultOutbox } = require('../../../../Logic/Battle/ResultOutbox')
    ResultOutbox.restore(this.player)
    new OwnHomeDataMessage(this.client, this.player).send()
    ResultOutbox.acknowledge(this.player)
    const clubLowId = this.player.club_low_id || 0
    if (clubLowId) {
      const MyAllianceMessage = require('../../Server/Alliance/My_Alliance_Message')
      const AllianceStreamMessage = require('../../Server/Alliance/AllianceStreamMessage')
      new MyAllianceMessage(this.client, this.player, clubLowId).send()
      new AllianceStreamMessage(this.client, this.player, clubLowId, 0).send()
    }
    this.player.logged_in = true
    return true
  }

  async process () {
    const settings = Config.GetValue()

    if (this.major !== settings.ClientMajor) {
      return this._fail(
        8,
        'Your client is outdated. This server requires Brawl Stars ' +
        `${settings.ClientMajor}.${settings.ClientMinor}.${settings.ClientBuild}.`
      )
    }

    if (BanList.is_banned_player(this.player)) {
      return this._fail(BanList.error_code(), BanList.message())
    }

    const Maintenance = require('../../../../Logic/Maintenance')
    if (Maintenance.active(settings)) {
      this.player.maintenance = true
      this.player.maintenance_time = Maintenance.client_seconds(settings)
      return this._fail(Maintenance.ERROR_CODE)
    }
    this.player.maintenance = false

    if (this.fingerprint_sha !== this.player.patch_sha) {
      if (this.player.patch) {
        return this._fail(7)
      }
      if (settings.FingerprintCheck !== false) {
        return this._fail(8, 'This client is not valid for this server. Install the client provided by the server.')
      }
    }

    if (this.scid_error) {
      LOGGER.warning('SCID | Unreadable Supercell ID field in the login: ignored')
      this.scid_token = null
    }

    let requestedLowId = this.player.low_id
    this.player.login_low_id = Math.trunc(this.player.low_id || 0)
    this.player.login_token = String(this.player.token || '')
    try {
      if (BanList.is_banned_player(this.player)) {
        return this._fail(BanList.error_code(), BanList.message())
      }
      if (requestedLowId === 0 && this.player.token) {
        const identity = DataBase.identity_for_token(this.player.token)
        if (!identity) return this._fail(9, 'Invalid account credentials.')
        requestedLowId = identity.lowId
        this.player.low_id = identity.lowId
        this.player.high_id = 0
        this.player.login_low_id = identity.lowId
      }
      const newAccount = requestedLowId === 0
      if (!newAccount && this.player.high_id !== 0) {
        return this._fail(9, 'Invalid account credentials.')
      }
      if (newAccount) {
        this.player.low_id = Helpers.randomID(this)
        this.player.high_id = 0
        this.player.token = Helpers.randomStringDigits(this)
        this.player.login_low_id = this.player.low_id
        this.player.login_token = this.player.token
      } else if (!this.player.token) {
        return this._fail(9, 'Invalid account credentials.')
      }

      if (BanList.is_banned_player(this.player)) {
        return this._fail(BanList.error_code(), BanList.message())
      }

      const runLocked = async () => {
        try {
          if (newAccount) {
            DataBase.createAccount(this)
          } else {
            const found = DataBase.loadAccount(this)
            if (found === false || this.player.low_id !== requestedLowId) {
              return this._fail(9, 'Invalid account credentials.')
            }
          }
        } catch (error) {
          LOGGER.exception('Database failure while processing login', error)
          return this._fail(10, 'Account storage temporarily unavailable. Please retry.')
        }

        if (BanList.is_banned_player(this.player)) {
          return this._fail(BanList.error_code(), BanList.message())
        }
        const finishLogin = this.finish_login !== undefined ? this.finish_login : null
        if (finishLogin !== null) {
          return finishLogin(this)
        }
        return this._send_success()
      }

      const accountLock = this.account_lock !== undefined ? this.account_lock : null
      if (accountLock) {
        return accountLock(this.player.low_id).run(runLocked)
      }
      return await runLocked()
    } catch (error) {
      LOGGER.exception('Database failure while preparing login', error)
      return this._fail(10, 'Account storage temporarily unavailable. Please retry.')
    }
  }
}

module.exports = LoginMessage
