'use strict'

const { BSMessageReader } = require('../../../../Utils/Reader')
const { returnHome } = require('./GoHomeFromOfflinePractiseMessage')

class GoHomeMessage extends BSMessageReader {
  constructor (client, player, initialBytes) {
    super(initialBytes)
    this.player = player
    this.client = client
  }

  decode () {
    this.unknown = this.buffer.length ? this.read_boolean() : false
  }

  process () {
    return returnHome(this.client, this.player)
  }
}

module.exports = GoHomeMessage
