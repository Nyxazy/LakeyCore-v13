'use strict'
process.chdir(__dirname)
const { Server } = require('./main')
const Config = require('./Utils/Config')
const settings = Config.GetValue()
const ip = settings.ServerIP || '0.0.0.0'
const port = settings.ServerPort || 9339
const server = new Server(ip, port)

let stopping = false
function shutdown () {
  if (stopping) return
  stopping = true
  console.log('\nServer | Server stopped')
  server.running = false
  server.close()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

server.start().catch((error) => {
  console.error('Server failed', error)
  process.exit(1)
})
