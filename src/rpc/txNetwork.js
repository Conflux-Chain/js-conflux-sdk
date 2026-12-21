const { assertNetworkId } = require('../util/address');

/**
 * Assert that the base32 addresses of a transaction belong to the network of the RPC.
 *
 * @param {object} tx
 * @param {number} [networkId] - Skip the check if it is `undefined` or `null`
 */
function assertTxNetworkId(tx, networkId) {
  assertNetworkId(tx.from, networkId, '`from` address\'s networkId does not match current RPC\'s networkId');
  assertNetworkId(tx.to, networkId, '`to` address\'s networkId does not match current RPC\'s networkId');
  for (const entry of tx.accessList || []) {
    const address = Array.isArray(entry) ? entry[0] : entry && entry.address;
    assertNetworkId(address, networkId, '`accessList` address\'s networkId does not match current RPC\'s networkId');
  }
}

module.exports = { assertTxNetworkId };
