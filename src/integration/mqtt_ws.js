const encoder = new TextEncoder()
const decoder = new TextDecoder()

function encodeRemainingLength(length) {
  if (!Number.isInteger(length) || length < 0 || length > 268435455) {
    throw new RangeError('MQTT packet length is outside the MQTT 3.1.1 limit')
  }
  const bytes = []
  do {
    let digit = length % 128
    length = Math.floor(length / 128)
    if (length > 0) digit |= 0x80
    bytes.push(digit)
  } while (length > 0)
  return Uint8Array.from(bytes)
}

function encodeUtf8(value) {
  const encoded = encoder.encode(String(value))
  if (encoded.length > 65535) throw new RangeError('MQTT UTF-8 field is too long')
  const output = new Uint8Array(encoded.length + 2)
  output[0] = (encoded.length >> 8) & 0xff
  output[1] = encoded.length & 0xff
  output.set(encoded, 2)
  return output
}

function packetBytes(header, body) {
  const remaining = encodeRemainingLength(body.length)
  const result = new Uint8Array(1 + remaining.length + body.length)
  result[0] = header
  result.set(remaining, 1)
  result.set(body, 1 + remaining.length)
  return result
}

function concatBytes(...parts) {
  const length = parts.reduce((sum, part) => sum + part.length, 0)
  const output = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.length
  }
  return output
}

function decodeRemainingLength(bytes, offset = 1) {
  let multiplier = 1
  let value = 0
  let index = offset
  let digit
  do {
    if (index >= bytes.length) return null
    digit = bytes[index++]
    value += (digit & 127) * multiplier
    multiplier *= 128
    if (multiplier > 128 ** 4) throw new Error('Malformed MQTT remaining length')
  } while ((digit & 128) !== 0)
  return { value, nextOffset: index }
}

export class MqttWebSocketClient {
  constructor({ url, clientId, username = '', password = '', keepAlive = 45, onState = () => {}, onMessage = () => {} }) {
    this.url = url
    this.clientId = clientId
    this.username = username
    this.password = password
    this.keepAlive = keepAlive
    this.onState = onState
    this.onMessage = onMessage
    this.socket = null
    this.buffer = new Uint8Array(0)
    this.packetId = 1
    this.connected = false
    this.keepAliveTimer = null
    this.lastSentAt = 0
    this.lastReceivedAt = 0
    this.pendingConnect = null
  }

  connect() {
    if (this.connected) return Promise.resolve()
    if (typeof WebSocket === 'undefined') return Promise.reject(new Error('WebSocket is not available in this browser'))
    return new Promise((resolve, reject) => {
      let settled = false
      this.pendingConnect = { resolve, reject }
      try {
        this.socket = new WebSocket(this.url, 'mqtt')
      } catch (error) {
        reject(error)
        return
      }
      this.socket.binaryType = 'arraybuffer'
      this.socket.onopen = () => {
        this.onState('socket-open', 'WebSocket connected; negotiating MQTT')
        this._sendConnect()
      }
      this.socket.onmessage = event => {
        try {
          const incoming = event.data instanceof ArrayBuffer
            ? new Uint8Array(event.data)
            : typeof event.data === 'string'
              ? encoder.encode(event.data)
              : null
          if (!incoming) throw new Error('Unsupported MQTT WebSocket frame')
          this.buffer = concatBytes(this.buffer, incoming)
          this._drainPackets()
          this.lastReceivedAt = Date.now()
        } catch (error) {
          this._fail(error)
        }
      }
      this.socket.onerror = () => {
        if (!settled && this.pendingConnect) {
          settled = true
          this.pendingConnect.reject(new Error('MQTT WebSocket connection failed'))
          this.pendingConnect = null
        }
        this.onState('error', 'MQTT WebSocket error')
      }
      this.socket.onclose = event => {
        this._clearKeepAlive()
        this.connected = false
        this.onState('disconnected', event.reason || 'MQTT connection closed')
        if (this.pendingConnect) {
          this.pendingConnect.reject(new Error('MQTT connection closed before CONNACK'))
          this.pendingConnect = null
        }
      }
      this._connectSettled = () => { settled = true }
    })
  }

  _sendConnect() {
    const fields = [encodeUtf8('MQTT'), Uint8Array.of(4)]
    let flags = 0x02 // Clean session; this browser is a transient viewer/operator.
    if (this.username) flags |= 0x80
    if (this.password) flags |= 0x40
    fields.push(Uint8Array.of(flags, (this.keepAlive >> 8) & 0xff, this.keepAlive & 0xff))
    fields.push(encodeUtf8(this.clientId))
    if (this.username) fields.push(encodeUtf8(this.username))
    if (this.password) fields.push(encodeUtf8(this.password))
    this._send(packetBytes(0x10, concatBytes(...fields)))
  }

  _send(bytes) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) throw new Error('MQTT socket is not open')
    this.socket.send(bytes)
    this.lastSentAt = Date.now()
  }

  _drainPackets() {
    while (this.buffer.length >= 2) {
      const remaining = decodeRemainingLength(this.buffer)
      if (!remaining) return
      const totalLength = remaining.nextOffset + remaining.value
      if (this.buffer.length < totalLength) return
      const header = this.buffer[0]
      const body = this.buffer.slice(remaining.nextOffset, totalLength)
      this.buffer = this.buffer.slice(totalLength)
      this._handlePacket(header, body)
    }
  }

  _handlePacket(header, body) {
    const packetType = header >> 4
    if (packetType === 2) { // CONNACK
      if (body.length !== 2 || body[1] !== 0) throw new Error(`MQTT broker rejected connection (code ${body[1] ?? 'unknown'})`)
      this.connected = true
      this.lastReceivedAt = Date.now()
      this._startKeepAlive()
      this.onState('connected', 'Connected to MQTT broker')
      if (this.pendingConnect) {
        this.pendingConnect.resolve()
        this.pendingConnect = null
      }
      return
    }
    if (packetType === 3) { // PUBLISH QoS 0/1
      if (body.length < 2) throw new Error('Malformed MQTT PUBLISH packet')
      const topicLength = (body[0] << 8) | body[1]
      if (body.length < 2 + topicLength) throw new Error('Malformed MQTT topic')
      const topic = decoder.decode(body.slice(2, 2 + topicLength))
      const qos = (header >> 1) & 0x03
      const packetIdBytes = qos > 0 ? 2 : 0
      const payloadStart = 2 + topicLength + packetIdBytes
      if (payloadStart > body.length) throw new Error('Malformed MQTT payload')
      this.onMessage(topic, decoder.decode(body.slice(payloadStart)))
      return
    }
    if (packetType === 13) return // PINGRESP
    if (packetType === 14) {
      this.connected = false
      this._clearKeepAlive()
      this.socket?.close()
    }
  }

  subscribe(topic) {
    if (!this.connected) throw new Error('Connect to MQTT before subscribing')
    const id = this._nextPacketId()
    this._send(packetBytes(0x82, concatBytes(Uint8Array.of(id >> 8, id & 0xff), encodeUtf8(topic), Uint8Array.of(0))))
  }

  publish(topic, payload) {
    if (!this.connected) throw new Error('Connect to MQTT before publishing')
    const body = concatBytes(encodeUtf8(topic), encoder.encode(String(payload)))
    this._send(packetBytes(0x30, body)) // QoS 0; low-rate control/telemetry only.
  }

  disconnect() {
    this._clearKeepAlive()
    if (this.socket?.readyState === WebSocket.OPEN) {
      try { this._send(Uint8Array.of(0xe0, 0x00)) } catch { /* socket may already be closing */ }
      this.socket.close()
    }
    this.connected = false
  }

  _nextPacketId() {
    this.packetId = this.packetId >= 65535 ? 1 : this.packetId + 1
    return this.packetId
  }

  _startKeepAlive() {
    this._clearKeepAlive()
    this.keepAliveTimer = setInterval(() => {
      if (!this.connected) return
      const elapsed = Date.now() - this.lastSentAt
      if (elapsed >= (this.keepAlive * 500)) {
        try { this._send(Uint8Array.of(0xc0, 0x00)) } catch (error) { this._fail(error) }
      }
      if (Date.now() - this.lastReceivedAt > this.keepAlive * 2000) this.socket?.close()
    }, 1000)
  }

  _clearKeepAlive() {
    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer)
    this.keepAliveTimer = null
  }

  _fail(error) {
    this.onState('error', error.message || 'MQTT protocol error')
    if (this.pendingConnect) {
      this.pendingConnect.reject(error)
      this.pendingConnect = null
    }
    this.socket?.close()
  }
}

export const mqttInternals = Object.freeze({ encodeRemainingLength, encodeUtf8, decodeRemainingLength })
