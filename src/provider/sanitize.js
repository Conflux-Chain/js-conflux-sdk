function sanitizeParams(method, params) {
  if (method === 'cfx_sendTransaction' && Array.isArray(params) && params.length >= 2) {
    const sanitized = params.slice();
    sanitized[1] = '***';
    return sanitized;
  }
  return params;
}

function sanitizeRpcPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    return payload;
  }
  const sanitizedParams = sanitizeParams(payload.method, payload.params);
  if (sanitizedParams === payload.params) {
    return payload;
  }
  return { ...payload, params: sanitizedParams };
}

module.exports = { sanitizeRpcPayload };
