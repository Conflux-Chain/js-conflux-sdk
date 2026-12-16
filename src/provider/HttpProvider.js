const superagent = require('superagent');
const BaseProvider = require('./BaseProvider');

const NON_IDEMPOTENT_METHODS = new Set([
  'cfx_sendTransaction',
  'eth_sendTransaction',
  'personal_sendTransaction',
]);

function hasNonIdempotentMethod(data) {
  if (Array.isArray(data)) {
    return data.some(item => item && NON_IDEMPOTENT_METHODS.has(item.method));
  }
  return Boolean(data && NON_IDEMPOTENT_METHODS.has(data.method));
}

/**
 * Http protocol json rpc provider.
 */
class HttpProvider extends BaseProvider {
  async _doRequest(data) {
    const retryCount = hasNonIdempotentMethod(data) ? 0 : this.retry;
    const { body } = await superagent
      .post(this.url)
      .retry(retryCount)
      .set(this.headers)
      .send(data)
      .timeout(this.timeout);
    return body;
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
