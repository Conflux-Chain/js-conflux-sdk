const NON_IDEMPOTENT_METHODS = new Set([
  'cfx_sendTransaction',
  'cfx_sendRawTransaction',
  'eth_sendTransaction',
  'eth_sendRawTransaction',
  'personal_sendTransaction',
]);

function hasNonIdempotentMethod(data) {
  if (Array.isArray(data)) {
    return data.some(item => item && NON_IDEMPOTENT_METHODS.has(item.method));
  }
  return Boolean(data && NON_IDEMPOTENT_METHODS.has(data.method));
}

module.exports = {
  NON_IDEMPOTENT_METHODS,
  hasNonIdempotentMethod,
};
