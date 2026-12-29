'use strict'

const OwnHomeDataMessage = require('../../Server/Home/OwnHomeDataMessage')
const { BSMessageReader } = require('../../../../Utils/Reader')

function returnHome (client, player) {
  require('../../../../Logic/Battle/ResultOutbox').ResultOutbox.acknowledge(player)
  const { BattleInstanceService } = require('../../../../Logic/BattleInstances')
  const battle = player.battle_thread !== undefined ? player.battle_thread : null
  if (battle !== null) {
    battle.started = 0
    player.battle_thread = null
  }
  BattleInstanceService.mark_home(player)
  new OwnHomeDataMessage(client, player).send()
  return null
}

class GoHomeFromOfflinePractiseMessage extends BSMessageReader {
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

GoHomeFromOfflinePractiseMessage.returnHome = returnHome
module.exports = GoHomeFromOfflinePractiseMessage
