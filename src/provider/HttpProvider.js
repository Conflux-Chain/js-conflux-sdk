const superagent = require('superagent');
const BaseProvider = require('./BaseProvider');
const { sanitizeRpcPayload } = require('./sanitize');
const { hasNonIdempotentMethod } = require('./idempotency');

/**
 * Http protocol json rpc provider.
 */
class HttpProvider extends BaseProvider {
  async _doRequest(data) {
    const retryCount = hasNonIdempotentMethod(data) ? 0 : this.retry;
    const request = superagent
      .post(this.url)
      .retry(retryCount)
      .set(this.headers)
      .send(data)
      .timeout(this.timeout);
    try {
      const { body } = await request;
      return body;
    } catch (e) {
      // `e.response` refers to the superagent request, which exposes the payload through `_data` and `toJSON()`
      request._data = Array.isArray(data) ? data.map(sanitizeRpcPayload) : sanitizeRpcPayload(data);
      throw e;
    }
  }

  async _request(data) {
    const body = await this._doRequest(data);
    return body || {};
  }

  async _requestBatch(dataArray) {
    const body = await this._doRequest(dataArray);
    return body || [];
  }
}

module.exports = HttpProvider;
