const NON_IDEMPOTENT_METHODS = new Set([
  'cfx_sendTransaction',
  'cfx_sendRawTransaction',
  'cfx_getFilterChanges',
  'cfx_newFilter',
  'cfx_newBlockFilter',
  'cfx_newPendingTransactionFilter',
  'eth_sendTransaction',
  'eth_sendRawTransaction',
  'eth_getFilterChanges',
  'eth_newFilter',
  'eth_newBlockFilter',
  'eth_newPendingTransactionFilter',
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
