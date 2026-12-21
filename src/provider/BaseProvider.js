/* eslint-disable no-unused-vars */
const EventEmitter = require('events');
const RPCError = require('./RPCError');
const { sanitizeRpcPayload } = require('./sanitize');

/**
 * A request built by `cfx.call.request` without a configured networkId keeps its original options
 * until `BatchRequester` resolves the RPC network and formats them, so it can not be sent directly.
 *
 * @param {object} request
 */
function assertRequestIsReady(request) {
  if (request && (request._deferredFormat || request.deferredFormat)) {
    throw new Error('the request is not formatted yet, because the networkId of the RPC is unknown. Execute it with `BatchRequester`, or configure `networkId`');
  }
}

function assertProviderRequestIsReady(request) {
  assertRequestIsReady(request);
  if (request && request._expectedNetworkId !== undefined && request._expectedNetworkId !== null) {
    throw new Error('the request carries a network constraint that must be validated by `Conflux.request` or `BatchRequester` before submission to a provider');
  }
}

class BaseProvider extends EventEmitter {
  /**

   * @param {object} [options]
   * @param {string} options.url - Full json rpc http url
   * @param {number} [options.timeout=30*1000] - Request time out in ms
   * @param {number} [options.retry=1] - Retry number
   * @param {boolean} [options.keepAlive=false] - Whether open the http keep-alive option
   * @param {object} [options.logger] - Logger with `info` and `error`
   * @return {BaseProvider}
   */
  constructor({
    url,
    retry = 1,
    timeout = 30 * 1000,
    keepAlive = false,
    logger = { info: () => undefined, error: () => undefined },
  }) {
    super();
    this.url = url;
    this.retry = retry;
    this.timeout = timeout;
    this.logger = logger;
    this.keepAlive = keepAlive;
    const headers = {};
    if (keepAlive) {
      headers.Connection = 'Keep-Alive';
    }
    this.headers = headers;
  }

  /**
   * Gen a random json rpc id.
   * It is used in `call` method, overwrite it to gen your own id.
   *
   * @return {string}
   */
  requestId() {
    return `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  }

  /**
   * @param {any}
   * @private
   * @return {Promise<*>}
   */
  _request(_any) {
    throw new Error(`NotImplementError: ${this.constructor.name}.request not implement.`);
  }

  /**
   * @param {any[]}
   * @return {Promise<*>}
   * @private
   */
  _requestBatch(_any) {
    throw new Error(`NotImplementError: ${this.constructor.name}.requestBatch not implement.`);
  }

  /**
   * Call a json rpc method with params
   *
   * @param {object} data
   * @param {string} data.method - Json rpc method name.
   * @param {array} [data.params] - Json rpc method params.
   * @return {Promise<*>} Json rpc method return value.
   *
   * @example
   * > await provider.request({method: 'cfx_epochNumber'});
   * > await provider.request({method: 'cfx_getBlockByHash', params: [blockHash]});
   */
  async request(req) {
    assertProviderRequestIsReady(req);
    const { method, params = [] } = req;
    const startTime = Date.now();
    const data = { jsonrpc: '2.0', id: this.requestId(), method, params };
    const safeData = sanitizeRpcPayload(data);

    const { result, error } = await this._request(data);

    if (error) {
      this.logger.error({ data: safeData, error, duration: Date.now() - startTime });
      throw new RPCError(error, { method, params: safeData.params });
    } else {
      this.logger.info({ data: safeData, result, duration: Date.now() - startTime });
    }

    return result;
  }

  /**
   * Call a json rpc method with params
   *
   * @param {string} method - Json rpc method name.
   * @param {any[]} params - Json rpc method params.
   * @return {Promise<*>} Json rpc method return value.
   *
   * @example
   * > await provider.call('cfx_epochNumber');
   * > await provider.call('cfx_getBlockByHash', blockHash);
   */
  async call(method, ...params) {
    return this.request({ method, params });
  }

  /**
   * Send a json rpc method request
   *
   * @param {string} method - Json rpc method name.
   * @param {array} [params] - Json rpc method params.
   * @return {Promise<*>} Json rpc method return value.
   *
   * @example
   * > await provider.send('cfx_epochNumber');
   * > await provider.send('cfx_getBlockByHash', [blockHash]);
   */
  async send(method, params) {
    return this.request({ method, params });
  }

  /**
   * Batch call json rpc methods with params
   *
   * @param {object[]} array - Array of object with "method" and "params"
   * @return {Promise<Array>}
   *
   * @example
   * > await provider.batch([
   *   { method: 'cfx_epochNumber' },
   *   { method: 'cfx_getBalance', params: ['cfxtest:aaawgvnhveawgvnhveawgvnhveawgvnhvey1umfzwp'] },
   *   { method: 'InValidInput' },
   * ])
   [ '0x3b734d', '0x22374d959c622f74728', RPCError: Method not found ]
   */
  async batch(array) {
    if (!array.length) {
      return [];
    }
    array.forEach(assertProviderRequestIsReady);

    const startTime = Date.now();
    const dataArray = this._buildBatch(array);
    const safeDataArray = dataArray.map(sanitizeRpcPayload);

    const returnArray = await this._requestBatch(dataArray);

    this.logger.info({ dataArray: safeDataArray, returnArray, duration: Date.now() - startTime });

    if (!Array.isArray(returnArray)) {
      if (returnArray && returnArray.error) { // the node rejected the whole batch
        throw new RPCError(returnArray.error);
      }
      throw new Error('Invalid batch response: expected an array');
    }

    return this._matchBatchResponses(dataArray, returnArray)
      .map(({ result, error }, i) => (error ? new RPCError(error, sanitizeRpcPayload(array[i])) : result));
  }

  // Responses are matched by id, so replace the caller's id if it is absent or repeated in the batch
  _buildBatch(array) {
    const usedIds = new Set();
    return array.map(data => {
      const item = { jsonrpc: '2.0', id: this.requestId(), ...data };
      if (item.id === undefined || item.id === null || usedIds.has(item.id)) {
        item.id = this.requestId();
      }
      usedIds.add(item.id);
      return item;
    });
  }

  /**
   * Match batch responses to requests by id.
   *
   * A request without a usable response gets its own error instead of failing the whole batch,
   * because other requests of the batch (e.g. sent transactions) may have been executed.
   *
   * @private
   * @param {object[]} dataArray - Requests
   * @param {object[]} returnArray - Responses in any order
   * @return {object[]} Responses in the order of requests
   */
  _matchBatchResponses(dataArray, returnArray) {
    const responseById = new Map();
    const duplicateIds = new Set();
    const unmatchedErrors = []; // JSON-RPC 2.0 uses `id: null` if the request's id can not be detected
    returnArray.forEach(item => {
      if (!item || typeof item !== 'object') {
        return;
      }
      if (item.id === undefined || item.id === null) {
        if (item.error) {
          unmatchedErrors.push(item.error);
        }
      } else if (responseById.has(item.id)) {
        duplicateIds.add(item.id);
      } else {
        responseById.set(item.id, item);
      }
    });

    const missingCount = dataArray.filter(({ id }) => !responseById.has(id)).length;

    return dataArray.map(({ id }) => {
      if (duplicateIds.has(id)) {
        return { error: { message: `Duplicate batch response id "${id}"` } };
      }
      if (responseById.has(id)) {
        return responseById.get(id);
      }
      if (missingCount === 1 && unmatchedErrors.length === 1) {
        return { error: unmatchedErrors[0] };
      }
      const error = { message: `Missing batch response for id "${id}", the request may have been executed` };
      if (unmatchedErrors.length) {
        error.data = unmatchedErrors.map(({ message }) => message).join('; ');
      }
      return { error };
    });
  }

  close() {}
}

BaseProvider.assertRequestIsReady = assertRequestIsReady;

module.exports = BaseProvider;
module.exports.RPCError = RPCError;
