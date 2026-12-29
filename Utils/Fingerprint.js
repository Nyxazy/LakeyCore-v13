'use strict'

const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const SERVER_FILE = 'GameAssets/fingerprint.json'
const SETTING_KEY = 'fingerprint_sha'
const SHA_FORMAT = /^[0-9a-f]{40}$/
const ORIGINAL_CLIENT_SHA = '1a4491f7b54dc5b9a8c0817eeefca4891733319c'

class Fingerprint {
  static loadFinger (file) {
    if (Fingerprint._is_server_file(file)) {
      const current = Fingerprint.current()
      if (current) return current
    }
    try {
      const fingerContent = JSON.parse(fs.readFileSync(file, 'utf-8'))
      return fingerContent.sha
    } catch (error) {
      console.log(`Could not load fingerprint: ${error.message}`)
      return null
    }
  }

  static loadFinger_full (file) {
    if (Fingerprint._is_server_file(file)) Fingerprint.current()
    try {
      const stat = fs.statSync(file)
      const cached = Fingerprint._full_cache
      if (cached && cached.file === file && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        return cached.value
      }
      const value = JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf-8')))
      Fingerprint._full_cache = { file, mtimeMs: stat.mtimeMs, size: stat.size, value }
      return value
    } catch (error) {
      console.log(`Could not load fingerprint: ${error.message}`)
      return null
    }
  }

  static _is_server_file (file) {
    try {
      return path.resolve(String(file)) === path.resolve(SERVER_FILE)
    } catch (error) {
      return false
    }
  }

  static generate () {
    return crypto.createHash('sha1').update(crypto.randomBytes(64)).digest('hex')
  }

  static replace_sha_text (text, newSha) {
    if (!SHA_FORMAT.test(String(newSha))) throw new Error('invalid fingerprint sha')
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.files) || typeof parsed.sha !== 'string') {
      throw new Error('not a fingerprint.json (files/sha missing)')
    }
    if (parsed.sha === newSha) return text
    const pattern = /"sha"\s*:\s*"([^"\\]*)"/g
    const filesStart = text.search(/"files"\s*:\s*\[/)
    let filesEnd = -1
    if (filesStart >= 0) {
      let depth = 0
      let inString = false
      for (let i = text.indexOf('[', filesStart); i < text.length; i++) {
        const ch = text[i]
        if (inString) {
          if (ch === '\\') i++
          else if (ch === '"') inString = false
          continue
        }
        if (ch === '"') inString = true
        else if (ch === '[' || ch === '{') depth++
        else if (ch === ']' || ch === '}') {
          depth--
          if (depth === 0) { filesEnd = i; break }
        }
      }
    }
    let target = null
    let match
    while ((match = pattern.exec(text)) !== null) {
      const insideFiles = filesStart >= 0 && match.index > filesStart && match.index < filesEnd
      if (!insideFiles && match[1] === parsed.sha) {
        if (target !== null) throw new Error('ambiguous top-level sha')
        target = match
      }
    }
    if (target === null) throw new Error('top-level sha not found')
    const valueStart = target.index + target[0].lastIndexOf(target[1])
    const result = text.slice(0, valueStart) + newSha + text.slice(valueStart + target[1].length)
    const check = JSON.parse(result)
    const expected = Object.assign({}, parsed, { sha: newSha })
    if (JSON.stringify(check) !== JSON.stringify(expected)) throw new Error('fingerprint rewrite diverged')
    return result
  }

  static write_sha_file (file, newSha) {
    const text = fs.readFileSync(file, 'utf-8')
    const previous = JSON.parse(text).sha
    const updated = Fingerprint.replace_sha_text(text, newSha)
    if (updated === text) return { changed: false, previous }
    const temp = `${file}.tmp-${process.pid}`
    fs.writeFileSync(temp, updated)
    fs.renameSync(temp, file)
    Fingerprint._full_cache = null
    return { changed: true, previous }
  }

  static _file_sha () {
    try {
      const sha = String(JSON.parse(fs.readFileSync(SERVER_FILE, 'utf-8')).sha)
      return SHA_FORMAT.test(sha) ? sha : null
    } catch (error) {
      return null
    }
  }

  static _stored () {
    const DataBase = require('../Database/DatabaseManager')
    if (!DataBase.feature_ready()) return null
    return DataBase._connection((connection) => {
      const read = () => connection.prepare('SELECT value FROM server_settings WHERE key = ?').get(SETTING_KEY)
      let row = read()
      let generated = false
      let adopted = false
      if (!row) {
        const fileSha = Fingerprint._file_sha()
        const value = fileSha && fileSha !== ORIGINAL_CLIENT_SHA ? fileSha : Fingerprint.generate()
        const inserted = connection.prepare(
          'INSERT OR IGNORE INTO server_settings (key, value, created_at) VALUES (?, ?, ?)'
        ).run(SETTING_KEY, value, Math.floor(Date.now() / 1000))
        adopted = inserted.changes === 1 && value === fileSha
        generated = inserted.changes === 1 && !adopted
        row = read()
      }
      if (!row || !SHA_FORMAT.test(String(row.value))) throw new Error('stored fingerprint sha is invalid')
      return { sha: String(row.value), generated, adopted }
    })
  }

  static ensure () {
    let stored = null
    try {
      stored = Fingerprint._stored()
    } catch (error) {
      console.error('Fingerprint | Could not load the stored fingerprint:', error.message)
    }
    if (!stored) {
      let fileSha = null
      try { fileSha = JSON.parse(fs.readFileSync(SERVER_FILE, 'utf-8')).sha } catch (error) {}
      Fingerprint._current = null
      return { sha: fileSha, generated: false, synced: false, stored: false }
    }
    let synced = false
    try {
      synced = Fingerprint.write_sha_file(SERVER_FILE, stored.sha).changed
    } catch (error) {
      console.error('Fingerprint | Could not update GameAssets/fingerprint.json:', error.message)
    }
    Fingerprint._current = stored.sha
    return { sha: stored.sha, generated: stored.generated, adopted: stored.adopted === true, synced, stored: true }
  }

  static current () {
    if (Fingerprint._current) return Fingerprint._current
    return Fingerprint.ensure().sha
  }

  static reset_cache () {
    Fingerprint._current = null
    Fingerprint._full_cache = null
  }
}

Fingerprint.SERVER_FILE = SERVER_FILE
Fingerprint.SHA_FORMAT = SHA_FORMAT
Fingerprint.ORIGINAL_CLIENT_SHA = ORIGINAL_CLIENT_SHA
Fingerprint._current = null
Fingerprint._full_cache = null

module.exports = Fingerprint
