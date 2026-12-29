'use strict'
const fs = require('fs')
const path = require('node:path')

class Config {
  static get filename () { return path.resolve(__dirname, '../config.json') }
  static get DEFAULT_SETTINGS () {
    return {
      ServerIP: '0.0.0.0',
      ServerPort: 9339,
      MaxPacketSize: 1048576,
      ClientMajor: 13,
      ClientMinor: 283,
      ClientBuild: 1,
      Region: 'BR',
      Database: {
        Path: 'Database/players.sqlite'
      },
      Crypto: {
        Enabled: true,
        ServerPublicKey: 'EB7C3639CA77E5BD6D5A7AF9FCFBF94AA9BBC5C5819CBBF2859AE60DE6CCD041',
        ClientPrivateKey: 'BB14D6FD2B7C9823EAEDB4338CB7237F61E422D23C4977F74ADA052702C0C62D'
      },
      Gems: 999,
      Gold: 100,
      Tickets: 0,
      Starpoints: 999999,
      BrawlBoxTokens: 999,
      BigBoxTokens: 0,
      ExperiencePoints: 0,
      Trophies: 999,
      ShowPacketsInLog: true,
      BrawlersBox: true,
      SkinsBox: false,
      UniqueSkinsBox: true,
      ThemeID: 0,
      SupportedContentCreator: '',
      Maintenance: false,
      MaintenanceTime: 3600,
      Patch: false,
      PatchUrl: '',
      UpdateUrl: '',
      CoinEvent: false,
      TokenEvent: false,
      MapModifiers: {
        1: false,
        2: false,
        3: false,
        4: false,
        5: false
      },
      BrawlerTrophies: 0,
      BrawlerTrophiesForRank: 0,
      BrawlerPowerLevel: 1,
      BrawlerUpgradePoints: 0,
      UnlockedBrawlersOption: 'Off',
      UnlockedBrawler: [{ shelly: 1 }]
    }
  }

  static create_config () {
    fs.writeFileSync(Config.filename, JSON.stringify(Config.DEFAULT_SETTINGS, null, 2) + '\n', 'utf-8')
  }

  static Get () {
    if (Config.GetValue !== GET_VALUE) return Config.GetValue()
    const cached = Config._cache
    const now = Date.now()
    if (cached && now - cached.checkedAt < Config.CHECK_INTERVAL_MS) return cached.settings
    return Config._load(now)
  }

  static _load (now = Date.now()) {
    const cached = Config._cache
    const text = fs.readFileSync(Config.filename, 'utf-8')
    if (cached && cached.text === text) {
      cached.checkedAt = now
      return cached.settings
    }
    let userSettings
    try {
      userSettings = JSON.parse(text)
    } catch (error) {
      if (!cached) throw error
      if (cached.badText !== text) console.warn(`Config | config.json is not valid JSON, keeping the previous settings: ${error.message}`)
      cached.badText = text
      cached.checkedAt = now
      return cached.settings
    }

    const settings = structuredClone(Config.DEFAULT_SETTINGS)
    Object.assign(settings, userSettings)
    if ('Battle' in userSettings) {
      settings.Battle = Object.assign(structuredClone(Config.DEFAULT_SETTINGS.Battle), userSettings.Battle)
    }
    deepFreeze(settings)
    Config._cache = { text, settings, checkedAt: now }
    return settings
  }

  static GetValue () {
    return structuredClone(Config._load())
  }
}

const GET_VALUE = Config.GetValue

function deepFreeze (value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return value
}

Config.CHECK_INTERVAL_MS = 1000

module.exports = Config
