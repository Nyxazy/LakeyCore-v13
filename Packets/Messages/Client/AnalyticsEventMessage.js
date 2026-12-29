'use strict'

const { BSMessageReader } = require('../../../Utils/Reader')

class AnalyticsEventMessage extends BSMessageReader {
  constructor (client, player, initialBytes) {
    super(initialBytes)
    this.player = player
    this.client = client
  }

  decode () {
    this.Type = this.read_string()
    this.Event = this.read_string()
  }

  process () {
    console.log('Client | ' + this.Type + ' ' + this.Event)
  }
}

module.exports = AnalyticsEventMessage
