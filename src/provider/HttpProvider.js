const superagent = require('superagent');
const BaseProvider = require('./BaseProvider');
const { sanitizeRpcPayload, sanitizeUrl } = require('./sanitize');
const { hasNonIdempotentMethod } = require('./idempotency');

const SENSITIVE_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'x-api-key']);

function replaceAllLiteral(text, needle, replacement) {
  if (!needle) {
    return text;
  }
  return text.split(needle).join(replacement);
}

function redactSecrets(text, url, headers) {
  if (typeof text !== 'string' || !text) {
    return text;
  }
  let output = text;
  if (url) {
    const safeUrl = sanitizeUrl(url) || '[redacted-url]';
    output = replaceAllLiteral(output, url, safeUrl);
    try {
      const parsed = new URL(url);
      if (parsed.username || parsed.password) {
        if (parsed.password) {
          output = replaceAllLiteral(output, `${parsed.username}:${parsed.password}@`, '***@');
          output = replaceAllLiteral(output, parsed.password, '***');
          const decodedPassword = decodeURIComponent(parsed.password);
          if (decodedPassword !== parsed.password) {
            output = replaceAllLiteral(output, decodedPassword, '***');
          }
        } else {
          output = replaceAllLiteral(output, `${parsed.username}@`, '***@');
        }
      }
      if (parsed.pathname && parsed.pathname !== '/') {
        if (parsed.search) {
          output = replaceAllLiteral(output, `${parsed.pathname}${parsed.search}`, '/***');
        }
        output = replaceAllLiteral(output, parsed.pathname, '/***');
      }
      if (parsed.search) {
        output = replaceAllLiteral(output, parsed.search, '');
      }
    } catch (err) {
      // Ignore unparseable URLs; full literal replacement above still ran.
    }
  }
  if (headers && typeof headers === 'object') {
    for (const key of Object.keys(headers)) {
      if (SENSITIVE_HEADERS.has(key.toLowerCase())) {
        const value = headers[key];
        if (typeof value === 'string' && value.length > 0) {
          output = replaceAllLiteral(output, value, '***');
          const spaceIdx = value.indexOf(' ');
          if (spaceIdx > 0 && spaceIdx < value.length - 1) {
            output = replaceAllLiteral(output, value.slice(spaceIdx + 1), '***');
          }
        }
      }
    }
  }
  return output;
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
      const safeUrl = sanitizeUrl(this.url) || '[redacted-url]';
      const sanitizedData = Array.isArray(data) ? data.map(sanitizeRpcPayload) : sanitizeRpcPayload(data);
      const rawMessage = e && typeof e.message === 'string' ? e.message : 'HTTP request failed';
      const err = new Error(redactSecrets(rawMessage, this.url, this.headers));
      if (e && typeof e === 'object') {
        if (e.code !== undefined) {
          err.code = e.code;
        }
        if (e.status !== undefined) {
          err.status = e.status;
        }
        if (e.timeout !== undefined) {
          err.timeout = e.timeout;
        }
        if (e.errno !== undefined) {
          err.errno = e.errno;
        }
        if (e.response && typeof e.response === 'object') {
          err.response = {
            status: e.response.status,
            body: typeof e.response.body === 'string'
              ? redactSecrets(e.response.body, this.url, this.headers)
              : e.response.body,
            text: typeof e.response.text === 'string'
              ? redactSecrets(e.response.text, this.url, this.headers)
              : e.response.text,
            request: {
              url: safeUrl,
              _data: sanitizedData,
            },
          };
        }
      }
      throw err;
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
