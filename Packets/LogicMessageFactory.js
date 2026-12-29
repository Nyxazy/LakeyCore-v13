'use strict'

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
          console.log(`Missing packet handler: ${path}`)
          return undefined
        }
        throw error
      }
    }
    return cached
  }
}

const MESSAGE_LOADERS = {
  10099: lazy('./Messages/Client/Login/CryptoErrorMessage'),
  10100: lazy('./Messages/Client/Login/ClientHelloMessage'),
  10101: lazy('./Messages/Client/Login/LoginMessage'),
  10107: lazy('./Messages/Client/ClientCapabilities'),
  10108: lazy('./Messages/Client/KeepAliveMessage'),
  10110: lazy('./Messages/Client/AnalyticsEventMessage'),
  10212: lazy('./Messages/Client/SetNameMessage'),
  14101: lazy('./Messages/Client/Home/GoHomeMessage'),
  14102: lazy('./LogicCommandManager'),
  14103: lazy('./Messages/Client/Battle/OnPlay'),
  14106: lazy('./Messages/Client/Battle/Cancel_Matchmaking'),
  14109: lazy('./Messages/Client/Home/GoHomeFromOfflinePractiseMessage'),
  14110: lazy('./Messages/Client/Battle/AskForBattleEndMessage'),
  14113: lazy('./Messages/Client/Home/AskProfileMessage'),
  14301: lazy('./Messages/Client/Alliance/Create_Message'),
  14303: lazy('./Messages/Client/Alliance/Ask_Joinable_Alliances_Message'),
  14315: lazy('./Messages/Client/Alliance/Alliance_Chat_Message'),
  14600: lazy('./Messages/Client/Home/AvatarNameCheckRequestMessage'),
}

const packets = {
  get (packetId) {
    const loader = MESSAGE_LOADERS[packetId]
    return loader ? loader() : undefined
  }
}

module.exports = packets
