const Websocket = require('websocket').w3cwebsocket;
const BaseProvider = require('./BaseProvider');

// Events used by the provider itself or by EventEmitter, a remote frame must not be able to trigger them
const RESERVED_EVENTS = new Set(['message', 'error', 'close', 'newListener', 'removeListener']);

function sanitizeWsUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.origin && parsed.origin !== 'null') {
      return parsed.origin;
    }
    return parsed.host ? `${parsed.protocol}//${parsed.host}` : null;
  } catch (e) {
    return null;
  }
}

/**
 * Websocket protocol json rpc provider.
 */
class WebSocketProvider extends BaseProvider {
  /**
   * @param {object} [options] - See [W3CWebSocket](https://github.com/theturtle32/WebSocket-Node/blob/c91a6cb8f0cf896edf0d2d49faa0c9e0a9985172/docs/W3CWebSocket.md)
   * @param {string} options.url - Full json rpc http url
   * @param {number} [options.timeout=30*1000] - Request time out in ms
   * @param {object} [options.logger] - Logger with `info` and `error`
   * @param {string[]} [options.protocols] - See [w3](https://www.w3.org/TR/websockets/)
   * @param {string} [options.origin]
   * @param {object} [options.headers]
   * @param {object} [options.requestOptions]
   * @param {object} [options.clientConfig] - See [websocket/lib/WebSocketClient](https://github.com/theturtle32/WebSocket-Node/blob/c91a6cb8f0cf896edf0d2d49faa0c9e0a9985172/docs/WebSocketClient.md)
   * @param {number} [options.clientConfig.maxReceivedFrameSize=0x100000] - 1MiB max frame size.
   * @param {number} [options.clientConfig.maxReceivedMessageSize=0x800000] - 8MiB max message size, only applicable if assembleFragments is true
   * @param {number} [options.clientConfig.closeTimeout=5000] - The number of milliseconds to wait after sending a close frame for an acknowledgement to come back before giving up and just closing the socket.
   * @return {WebSocketProvider}
   */
  constructor(options) {
    super(options);
    this.websocketOptions = options;

    this.client = null;
    this._pending = new Map();

    this.on('message', json => {
      let data;
      try {
        data = JSON.parse(json);
      } catch (e) {
        let dataType = typeof json;
        let dataLength;
        if (typeof json === 'string') {
          dataLength = json.length;
        } else if (json && typeof json.byteLength === 'number') {
          dataType = 'binary';
          dataLength = json.byteLength;
        }
        this.logger.error({
          error: 'Failed to parse WebSocket JSON frame',
          dataType,
          dataLength,
        });
        if (this.listenerCount('error') > 0) {
          this.emit('error', new SyntaxError('Failed to parse WebSocket JSON frame'));
        }
        return;
      }
      if (Array.isArray(data)) {
        data.forEach(each => this._onData(each));
      } else {
        this._onData(data);
      }
    });
  }

  _connect({ url, protocols, origin, headers, requestOptions, clientConfig }) {
    return new Promise((resolve, reject) => {
      const client = new Websocket(url, protocols, origin, headers, requestOptions, clientConfig);
      client.onopen = () => resolve(client);
      client.onerror = () => {
        const safeUrl = sanitizeWsUrl(url);
        const safeError = new Error(safeUrl ? `connect to "${safeUrl}" failed` : 'connect failed');
        if (this.listenerCount('error') > 0) {
          this.emit('error', safeError);
        }
        reject(safeError);
      };
      client.onmessage = ({ data }) => this.emit('message', data);
      client.onclose = ({ code, reason }) => {
        if (this.client === client) {
          this.client = null;
        }
        this.emit('close', code, reason);
      };
    });
  }

  _onData(data) {
    if (!data || typeof data !== 'object') {
      return;
    }
    const { id, params } = data;
    if (id !== undefined && id !== null) {
      const listeners = this._pending.get(id);
      if (listeners) {
        [...listeners].forEach(onData => onData(data));
      }
      return;
    }
    const { subscription, result } = params && typeof params === 'object' ? params : {};
    if (
      !subscription
      || (typeof subscription !== 'string' && typeof subscription !== 'number')
      || RESERVED_EVENTS.has(String(subscription))
    ) {
      return;
    }
    this.emit(subscription, result);
  }

  _awaitId(id, timeout = this.timeout) {
    return new Promise((resolve, reject) => {
      const timeoutError = new Error(`Timeout after ${timeout} ms`);
      let onClose;
      let onData;
      let timer;

      const cleanup = () => {
        clearTimeout(timer);
        const listeners = this._pending.get(id);
        if (listeners) {
          listeners.delete(onData);
          if (listeners.size === 0) {
            this._pending.delete(id);
          }
        }
        this.removeListener('close', onClose);
      };

      onClose = (code, message) => {
        cleanup();
        reject(new Error(message));
      };

      onData = data => {
        cleanup();
        resolve(data);
      };

      timer = setTimeout(() => {
        cleanup();
        reject(timeoutError);
      }, timeout);

      this.once('close', onClose);
      let listeners = this._pending.get(id);
      if (!listeners) {
        listeners = new Set();
        this._pending.set(id, listeners);
      }
      listeners.add(onData);
    });
  }

  async _send(data) {
    if (this.client === null) { // init
      this.client = false;
      try {
        this.client = await this._connect(this.websocketOptions);
      } catch (e) {
        this.client = null;
        throw e;
      }
    }

    while (this.client === false) { // connecting
      await new Promise(resolve => setTimeout(resolve, 1));
    }

    return this.client.send(data);
  }

  async _request(data) {
    await this._send(JSON.stringify(data));

    return await this._awaitId(data.id, this.timeout) || {};
  }

  async _requestBatch(dataArray) {
    await this._send(JSON.stringify(dataArray));

    const settled = await Promise.allSettled(
      dataArray.map(data => this._awaitId(data.id, this.timeout)),
    );
    return settled.map((item, idx) => (
      item.status === 'fulfilled'
        ? item.value
        : {
          id: dataArray[idx].id,
          error: { message: item.reason && item.reason.message ? item.reason.message : 'Batch item failed' },
        }
    ));
  }

  async close() {
    super.close();

    if (this.client === null) { // init
      return;
    }

    while (this.client === false) { // connecting
      await new Promise(resolve => setTimeout(resolve, 1));
    }

    this.client.close();
    await new Promise(resolve => this.once('close', resolve));
    this.client = null;
  }
}

module.exports = WebSocketProvider;
