const { isHexString } = require('../util');
const format = require('../util/format');

const INVALID_PARAMS = 'Invalid params:';
const INVALID_PARAMETERS = 'Invalid parameters:';
const DEFAULT_ERROR_MESSAGE = 'Unknown RPC error';
const REVERT_ERROR_SELECTOR = '0x08c379a0';

class RPCError extends Error {
  constructor(object, payload = {}) {
    const normalized = normalizeErrorObject(object);
    supplementErrorInfo(normalized, payload);
    super(normalized.message);
    assignSafe(this, normalized);
    assignSafe(this, payload);
  }

  // return the parameter error detail, return null if it is not an Invalid params error
  paramsErrorDetail() {
    if (this.code !== -32602 || typeof this.message !== 'string') return null;
    if (this.message === 'Invalid params' && typeof this.data === 'string' && this.data) {
      return sanitizeParamsErrorDetail(this.data);
    }
    if (this.message.startsWith(INVALID_PARAMS)) {
      return sanitizeParamsErrorDetail(this.message.substring(INVALID_PARAMS.length).trim());
    }
    if (this.message.startsWith(INVALID_PARAMETERS)) {
      return sanitizeParamsErrorDetail(this.message.substring(INVALID_PARAMETERS.length).trim());
    }
    return null;
  }
}

module.exports = RPCError;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assignSafe(target, source) {
  if (!source || typeof source !== 'object') {
    return target;
  }
  for (const key of Object.keys(source)) {
    if (!DANGEROUS_KEYS.has(key)) {
      target[key] = source[key];
    }
  }
  return target;
}

function normalizeErrorObject(object) {
  if (typeof object === 'string') {
    return { message: object || DEFAULT_ERROR_MESSAGE };
  }
  if (!object || typeof object !== 'object' || Array.isArray(object)) {
    return { message: DEFAULT_ERROR_MESSAGE };
  }
  const normalized = assignSafe({}, object);
  normalized.message = typeof object.message === 'string' ? object.message : DEFAULT_ERROR_MESSAGE;
  return normalized;
}

// Remove extra outer double quotes
function sanitizeParamsErrorDetail(detail) {
  if (detail.length >= 2 && detail[0] === '"' && detail[detail.length - 1] === '"') {
    try {
      return JSON.parse(detail);
    } catch (e) {
      return detail;
    }
  }
  return detail;
}

function supplementErrorInfo(object, payload) {
  // If use base32 address with full node before v1.1.1, will encounter this error
  if (object.message.match('0x prefix is missing')) {
    object.data = 'You should connect a node with version 1.1.1 or pass a valid hex value';
    return;
  }
  if (object.message === 'Method not found' && payload && payload.method === 'cfx_sendTransaction') {
    object.message = `${object.message} Can't find 'from' in cfx.wallet, check 'error.data' for detail`;
    object.data = 'Please use cfx.wallet.addPrivateKey() to add a account before call cfx.sendTransaction()';
  }
  // decode hex encoded error message, keeping ABI-encoded Error(string) revert data as hex
  if (isHexString(object.data) && !object.data.toLowerCase().startsWith(REVERT_ERROR_SELECTOR)) {
    object.data = format.hexBuffer(object.data).toString();
  }
}
