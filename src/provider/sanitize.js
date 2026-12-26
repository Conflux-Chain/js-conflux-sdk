const SENSITIVE_PARAM_INDICES = {
  cfx_sendTransaction: [1],
  eth_sendTransaction: [1],
  personal_sendTransaction: [1],
  personal_unlockAccount: [1],
  personal_newAccount: [0],
  personal_importRawKey: [0, 1],
  personal_sign: [2],
};

function sanitizeParams(method, params) {
  const indices = SENSITIVE_PARAM_INDICES[method];
  if (!indices || !Array.isArray(params)) {
    return params;
  }
  let sanitized;
  for (const idx of indices) {
    if (idx < params.length) {
      if (!sanitized) {
        sanitized = params.slice();
      }
      sanitized[idx] = '***';
    }
  }
  return sanitized || params;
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

function sanitizeUrl(url) {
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

module.exports = { sanitizeRpcPayload, sanitizeUrl };
