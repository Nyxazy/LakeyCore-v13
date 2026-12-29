'use strict'
const { BattleInstanceService } = require('../../../../Logic/BattleInstances')
const { EventRotation } = require('../../../../Logic/EventRotation')
const MatchMakingCancelledMessage = require('../../Server/Battle/MatchMakingCancelledMessage')
const { BSMessageReader } = require('../../../../Utils/Reader')
const { ValueError } = require('../../../../Utils/Errors')

class OnPlay extends BSMessageReader {
  constructor (client, player, bytes) {
    super(bytes)
    this.client = client
    this.player = player
  }

  decode () {
    const fields = []
    while (this.tell() < this.buffer.length && fields.length < 7) fields.push(this.read_Vint())
    if (this.tell() !== this.buffer.length) throw new ValueError('Invalid play request length')
    if ((fields.length === 5 && fields[0] === 0) || (fields.length === 6 && fields[0] === 16)) {
      if (fields[0] === 16 && fields[1] !== this.player.brawler_id) throw new ValueError('Brawler selection mismatch')
      this.mapSlot = fields[fields.length - 3]
    } else if (fields.length === 3 || fields.length === 4) {
      this.mapSlot = fields[0]
    } else {
      throw new ValueError('Invalid play request layout')
    }
  }

  process () {
    const event = EventRotation.resolve_slot(this.player, this.mapSlot)
    const battleId = BattleInstanceService.begin(this.player)
    this.player.map_id = event.map_id
    this.player.mmplayers = 1
    new MatchMakingCancelledMessage(this.client, this.player).send()
    return battleId
  }
}

module.exports = OnPlay
