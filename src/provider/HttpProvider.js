const superagent = require('superagent');
const BaseProvider = require('./BaseProvider');
const { sanitizeRpcPayload, sanitizeUrl } = require('./sanitize');
const { hasNonIdempotentMethod } = require('./idempotency');

const SENSITIVE_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'x-api-key']);

function redactHeaders(headers) {
  if (!headers || typeof headers !== 'object') {
    return;
  }
  for (const key of Object.keys(headers)) {
    if (SENSITIVE_HEADERS.has(key.toLowerCase())) {
      headers[key] = '***';
    }
  }
}

/**
 * Http protocol json rpc provider.
 */
class HttpProvider extends BaseProvider {
  async _doRequest(data) {
    const retryCount = hasNonIdempotentMethod(data) ? 0 : this.retry;
    const request = superagent
      .post(this.url)
      .redirects(0)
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
      const safeUrl = sanitizeUrl(this.url) || '[redacted-url]';
      request.url = safeUrl;
      redactHeaders(request.header);
      redactHeaders(request._header);
      if (e && typeof e === 'object') {
        if (typeof e.message === 'string' && this.url) {
          e.message = e.message.split(this.url).join(safeUrl);
        }
        if (e.response && e.response.request) {
          e.response.request.url = safeUrl;
          redactHeaders(e.response.request.header);
          redactHeaders(e.response.request._header);
        }
      }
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
