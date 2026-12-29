'use strict'
const { BSMessageReader } = require('../../../../Utils/Reader')

class CryptoErrorMessage extends BSMessageReader {
  constructor (client, player, initialBytes) {
    super(initialBytes)
    this.player = player
    this.client = client
    this.code = null
  }

  decode () {
    this.code = this.buffer.length >= 4 ? this.read_int() : null
  }

  process () {
    const crypto = this.player && this.player.crypto
    const details = crypto && typeof crypto.diagnostics === 'function' ? crypto.diagnostics() : 'no session'
    console.warn(
      `Client | crypto error report (10099) from account ${(this.player && this.player.low_id) || 0}: ` +
      `code=${this.code} ${details}`
    )
    return null
  }
}

module.exports = CryptoErrorMessage
