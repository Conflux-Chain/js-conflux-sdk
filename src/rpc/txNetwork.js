const { assertNetworkId } = require('../util/address');
const { AccessList, AccessListEntry } = require('../primitives/AccessList');

/**
 * Assert that the base32 addresses of an accessList belong to the network of the RPC.
 *
 * @param {AccessList|array} accessList
 * @param {number} [networkId] - Skip the check if it is `undefined` or `null`
 */
function assertAccessListNetworkId(accessList, networkId) {
  const message = '`accessList` address\'s networkId does not match current RPC\'s networkId';
  const entries = accessList instanceof AccessList ? accessList.entries : accessList;
  if (!Array.isArray(entries)) {
    return;
  }

  entries.forEach(entry => {
    if (entry instanceof AccessListEntry) {
      entry.assertNetworkId(networkId, message); // its address is hex, the networkId is kept separately
    } else {
      assertNetworkId(Array.isArray(entry) ? entry[0] : entry && entry.address, networkId, message);
    }
  });
}

/**
 * Assert that the base32 addresses of a transaction belong to the network of the RPC.
 *
 * @param {object} tx
 * @param {number} [networkId] - Skip the check if it is `undefined` or `null`
 */
function assertTxNetworkId(tx, networkId) {
  assertNetworkId(tx.from, networkId, '`from` address\'s networkId does not match current RPC\'s networkId');
  assertNetworkId(tx.to, networkId, '`to` address\'s networkId does not match current RPC\'s networkId');
  assertAccessListNetworkId(tx.accessList, networkId);
}

module.exports = { assertAccessListNetworkId, assertTxNetworkId };
