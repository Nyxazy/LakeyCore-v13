'use strict'

const Writer = require('../../../../Utils/Writer')
const Config = require('../../../../Utils/Config')

class JoinableAllianceListMessage extends Writer {
  constructor (client, player) {
    super(client)
    this.id = 24304
    this.version = 11
    this.player = player
  }

  _log_sent (packetLength) {
    super._log_sent(packetLength)
    if (Config.GetValue().ShowPacketsInLog) {
      console.log(
        `Server | JoinableAllianceListMessage version=${this.version}; ` +
        `raw payload: ${this.buffer.toString('hex')}`
      )
    }
  }

  encode () {
    this.writeVint(0)

  }
}

module.exports = JoinableAllianceListMessage
