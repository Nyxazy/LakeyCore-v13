'use strict'
const { ClubService, ClubError } = require('../../../../Logic/ClubService')
const AllianceChatServerMessage = require('../../Server/Alliance/Alliance_Chat_Server_Message')
const { BSMessageReader } = require('../../../../Utils/Reader')

class AllianceChatMessage extends BSMessageReader {
  constructor (client, player, initialBytes) {
    super(initialBytes)
    this.player = player
    this.client = client
    this.msg = null
  }

  decode () {
    this.msg = this.read_string()
  }

  process () {
    let clubId
    let entry
    let memberIds
    try {
      ;[clubId, entry, memberIds] = ClubService.chat(this.player, this.msg)
    } catch (error) {
      if (error instanceof ClubError) {
        return String(error.message)
      }
      throw error
    }
    new AllianceChatServerMessage(
      this.client, this.player, this.msg, clubId, false, entry
    ).send()
    const clients = (this.player.ClientDict && this.player.ClientDict.Clients) || {}
    for (const memberId of memberIds) {
      if (memberId !== this.player.low_id && clients[String(memberId)]) {
        new AllianceChatServerMessage(
          null, this.player, this.msg, clubId, false, entry
        ).sendWithLowID(memberId)
      }
    }
    return entry
  }
}

module.exports = AllianceChatMessage
