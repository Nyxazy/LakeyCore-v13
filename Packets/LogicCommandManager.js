'use strict'
const { BSMessageReader } = require('../Utils/Reader')
const { ValueError } = require('../Utils/Errors')

function lazy (path) {
  let cached = null
  let failed = false
  return function load () {
    if (failed) return undefined
    if (cached === null) {
      try {
        cached = require(path)
      } catch (error) {
        if (error && error.code === 'MODULE_NOT_FOUND' && String(error.message).includes(path)) {
          failed = true
          return undefined
        }
        throw error
      }
    }
    return cached
  }
}

const COMMAND_HANDLERS = {
  201: lazy('./Commands/Client/LogicChangeAvatarNameCommand'),
  500: lazy('./Commands/Client/LogicPurchaseBoxCommand'),
  535: lazy('./Commands/Client/LogicPurchaseBoxCommand'),
  203: lazy('./Commands/Client/LogicBoxDataEchoCommand'),
  207: lazy('./Commands/Client/LogicChangeResourcesEchoCommand'),
  525: lazy('./Commands/Client/LogicSelectBrawlerCommand'),
}

class EndClientTurn extends BSMessageReader {
  constructor (client, player, initialBytes) {
    super(initialBytes)
    this.client = client
    this.player = player
    this.initial_bytes = initialBytes
    this.command_count = 0
    this.command_ids = []
    this.commandID = null
  }

  decode () {
    this.read_Vint()
    this.tick = this.read_Vint()
    this.ping = this.read_Vint()
    this.command_count = this.read_Vint()
    if (this.command_count < 0 || this.command_count > 64) {
      throw new ValueError(`Invalid EndClientTurn command count: ${this.command_count}`)
    }

    this.command_ids = []
    this.commandID = null
  }

  process () {
    return this._process_commands()
  }

  _process_commands () {
    for (let index = 0; index < this.command_count; index++) {
      const commandId = this.read_Vint()
      this.commandID = commandId
      this.command_ids.push(commandId)
      const loader = COMMAND_HANDLERS[commandId]
      const handler = loader ? loader() : undefined
      if (handler === undefined || handler === null) {
        console.log(`Client | CommandID ${commandId} not handled`)

        return
      }

      try {
        handler.decode(this)
      } catch (error) {
        if (error instanceof ValueError) {
          console.log(
            `Client | CommandID ${commandId} ignored: ` +
            `incomplete/invalid payload (${error.message})`
          )
          return
        }
        throw error
      }

      const result = handler.process(this)
      if (typeof result === 'string') {
        console.log(`Client | CommandID ${commandId} rejected: ${result}`)
      }
    }

    return null
  }
}

module.exports = EndClientTurn
module.exports.COMMAND_HANDLERS = COMMAND_HANDLERS
