'use strict'
const MatchMakingCancelledMessage = require('../../Server/Battle/MatchMakingCancelledMessage')
const { BSMessageReader } = require('../../../../Utils/Reader')

class CancelMatchMaking extends BSMessageReader {
  constructor (client, player, initialBytes) {
    super(initialBytes)
    this.player = player
    this.client = client
  }

  decode () {
  }

  process () {
    new MatchMakingCancelledMessage(this.client, this.player).send()
  }
}

module.exports = CancelMatchMaking
