'use strict'

class ResultOutbox {
  static save (player, data, ledgerId) {}
  static restore (player) { return null }
  static apply (player) { return false }
  static send (player, client) { return false }
  static acknowledge (player) { return false }
}

module.exports = { ResultOutbox }
