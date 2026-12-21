const Big = require('big.js');
const { assertNetworkId, hasNetworkPrefix } = require('../util/address');
const { assert } = require('../util');
const format = require('../util/format');
const JSBI = require('../util/jsbi');
const { AccessList, AccessListEntry } = require('../primitives/AccessList');

const verifiedRequestNetworks = new WeakMap();

/**
 * Record the networkId already verified for an internal request object,
 * so `Conflux.request` can reuse it without issuing a duplicate `getStatus()`.
 *
 * @param {object} req
 * @param {number} networkId
 */
function markRequestNetworkVerified(req, networkId) {
  if (req && typeof req === 'object' && networkId !== undefined && networkId !== null) {
    verifiedRequestNetworks.set(req, networkId);
  }
}

/**
 * Retrieve and consume the pre-verified networkId of an internal request object.
 *
 * @param {object} req
 * @return {number|undefined}
 */
function consumeVerifiedRequestNetworkId(req) {
  if (!req || typeof req !== 'object') {
    return undefined;
  }
  const networkId = verifiedRequestNetworks.get(req);
  verifiedRequestNetworks.delete(req);
  return networkId;
}

/**
 * Assert that any base32 address arguments encoded into contract calldata belong to the expected network.
 *
 * @param {number[]} argNetworkIds
 * @param {number} [networkId]
 * @param {string} [message]
 */
function assertArgNetworkIds(argNetworkIds, networkId, message = 'address argument\'s networkId does not match current RPC\'s networkId') {
  if (!Array.isArray(argNetworkIds) || networkId === undefined || networkId === null) {
    return;
  }
  argNetworkIds.forEach(argNetId => {
    assert(Number(argNetId) === Number(networkId), message);
  });
}

/**
 * Assert that the base32 addresses of an accessList belong to the expected network.
 *
 * @param {AccessList|array} accessList
 * @param {number} [networkId] - Skip the check if it is `undefined` or `null`
 * @param {string} [message]
 */
function assertAccessListNetworkId(accessList, networkId, message = '`accessList` address\'s networkId does not match current RPC\'s networkId') {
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
 * Check whether any address of a transaction has a network prefix, otherwise there is nothing to assert.
 *
 * @param {object} tx
 * @return {boolean}
 */
function hasTxNetworkPrefix(tx) {
  if (!tx) {
    return false;
  }
  const isPrefixed = address => Boolean(address) && hasNetworkPrefix(address.toString());
  const entries = tx.accessList instanceof AccessList ? tx.accessList.entries : tx.accessList;

  return isPrefixed(tx.from)
    || isPrefixed(tx.to)
    || (Array.isArray(tx._argNetworkIds) && tx._argNetworkIds.length > 0)
    || (Array.isArray(entries) && entries.some(entry => {
      if (entry instanceof AccessListEntry) {
        return entry.networkId !== undefined;
      }
      return isPrefixed(Array.isArray(entry) ? entry[0] : entry && entry.address);
    }));
}

/**
 * Whether the RPC network has to be known before this transaction can be sent to the RPC.
 * With base32 parameters every address is formatted into base32, which needs the network,
 * even when there is no prefix to validate.
 *
 * @param {import('../Conflux').Conflux} conflux
 * @param {object} tx
 * @return {boolean}
 */
function needsNetworkToFormat(conflux, tx) {
  if (!tx || conflux.useHexAddressInParameter) {
    return false;
  }
  const entries = tx.accessList instanceof AccessList ? tx.accessList.entries : tx.accessList;
  return Boolean(tx.from || tx.to || (Array.isArray(entries) ? entries.some(Boolean) : entries));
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
  assertArgNetworkIds(tx._argNetworkIds, networkId);
}

/**
 * Copy a value that may be a mutable Buffer, mutable numeric object (JSBI / Big),
 * or an address/value object whose `toString()` yields a string (like `Account`),
 * so the snapshot does not change with the caller's object while preserving JSBI/hex semantics.
 */
function copyAddressValue(value) {
  if (Buffer.isBuffer(value)) {
    return Buffer.from(value);
  }
  if (value instanceof JSBI) {
    return JSBI.BigInt(value.toString());
  }
  if (value && typeof value === 'object' && value.constructor && value.constructor.name === 'JSBI' && typeof value.constructor.BigInt === 'function') {
    return value.constructor.BigInt(value.toString());
  }
  if (value instanceof Big) {
    return new Big(value.toString());
  }
  if (value && typeof value === 'object' && typeof value.toString === 'function') {
    const str = value.toString();
    if (typeof str === 'string' && (hasNetworkPrefix(str) || /^0x[0-9a-fA-F]*$/.test(str))) {
      return str;
    }
    if (typeof str === 'string' && /^-?\d+(\.0+)?$/.test(str) && !Array.isArray(value)) {
      return str;
    }
  }
  return value;
}

const TX_FIELDS = [
  'type',
  'from',
  'nonce',
  'gasPrice',
  'maxPriorityFeePerGas',
  'maxFeePerGas',
  'gas',
  'to',
  'value',
  'storageLimit',
  'epochHeight',
  'chainId',
  'data',
  'accessList',
  'v',
  'r',
  's',
  '_argNetworkIds',
];

/**
 * Take an independent snapshot of a transaction's options, so later mutations by the caller
 * can neither change the request that is sent nor hide prefixed addresses from validation.
 *
 * @param {object} tx
 * @return {object|undefined}
 */
function snapshotTxOptions(tx) {
  if (!tx) {
    return undefined;
  }
  if (typeof tx !== 'object') {
    return tx;
  }
  // null prototype, so an own `__proto__` key of the input can not pollute the snapshot
  const snapshot = Object.create(null);
  // read both own keys and supported transaction fields exposed via prototype getters
  const keys = new Set(Object.keys(tx));
  TX_FIELDS.forEach(field => {
    if (field in tx) {
      keys.add(field);
    }
  });
  keys.forEach(key => {
    let value = tx[key];
    if (key === 'accessList') {
      const entries = value instanceof AccessList ? value.entries : value;
      if (Array.isArray(entries)) {
        value = entries.map(entry => {
          if (entry instanceof AccessListEntry) {
            const storageKeys = entry.storageKeys.map(copyAddressValue);
            // keep the prefixed address in serializable form so it survives JSON round-trips
            if (entry.networkId !== undefined && entry.networkId > 0 && !hasNetworkPrefix(String(entry.address))) {
              return { address: format.address(entry.address, entry.networkId), storageKeys };
            }
            return new AccessListEntry(entry.address, storageKeys, entry.networkId);
          }
          if (Array.isArray(entry)) {
            let storageKeys = entry[1];
            if (Array.isArray(storageKeys)) {
              storageKeys = storageKeys.map(copyAddressValue);
            } else if (storageKeys === undefined) {
              storageKeys = [];
            }
            return {
              address: copyAddressValue(entry[0]),
              storageKeys,
            };
          }
          if (entry && typeof entry === 'object') {
            return { address: copyAddressValue(entry.address), storageKeys: Array.isArray(entry.storageKeys) ? entry.storageKeys.map(copyAddressValue) : entry.storageKeys };
          }
          return entry;
        });
      }
    } else if (key === '_argNetworkIds') {
      value = Array.isArray(value) ? [...value] : value;
    } else {
      value = copyAddressValue(value);
    }
    Object.defineProperty(snapshot, key, { value, enumerable: true, writable: true, configurable: true });
  });
  return snapshot;
}

/**
 * Assert that the base32 addresses of a transaction belong to its explicit signing chainId.
 *
 * @param {object} tx
 * @param {number|string|bigint} [chainId]
 */
function assertTxChainId(tx, chainId) {
  if (chainId === undefined || chainId === null) {
    return;
  }
  const expected = format.uInt(chainId);
  assertNetworkId(tx.from, expected, '`from` address\'s networkId does not match transaction chainId');
  assertNetworkId(tx.to, expected, '`to` address\'s networkId does not match transaction chainId');
  assertAccessListNetworkId(tx.accessList, expected, '`accessList` address\'s networkId does not match transaction chainId');
  assertArgNetworkIds(tx._argNetworkIds, expected, 'address argument\'s networkId does not match transaction chainId');
}

/**
 * Get the status of the RPC, and assert that the base32 addresses of the transactions belong to its network.
 * It is used when networkId is not configured.
 *
 * @param {import('../Conflux').Conflux} conflux
 * @param {object[]} txs
 * @return {Promise<object>} status
 */
async function getCheckedStatus(conflux, txs, { requireChainId = false, requireNetworkId = false, formatTxs = txs } = {}) {
  const status = await conflux.cfx.getStatus();
  const hasNetworkId = status && status.networkId !== undefined && status.networkId !== null;
  if (requireNetworkId) {
    assert(hasNetworkId, 'can not check the addresses, because the RPC does not return its networkId');
  }
  txs.forEach(tx => {
    if (hasTxNetworkPrefix(tx)) {
      assert(hasNetworkId, 'can not check the addresses, because the RPC does not return its networkId');
      assertTxNetworkId(tx, status.networkId);
    }
  });
  formatTxs.forEach(tx => {
    if (needsNetworkToFormat(conflux, tx)) {
      assert(hasNetworkId, 'can not format the addresses, because the RPC does not return its networkId');
    }
  });
  if (requireChainId) {
    assert(status && status.chainId !== undefined && status.chainId !== null, 'can not determine chainId, because the RPC does not return its chainId');
  }
  return status;
}

module.exports = {
  TX_FIELDS,
  assertAccessListNetworkId,
  assertArgNetworkIds,
  assertTxChainId,
  assertTxNetworkId,
  consumeVerifiedRequestNetworkId,
  hasTxNetworkPrefix,
  markRequestNetworkVerified,
  needsNetworkToFormat,
  getCheckedStatus,
  snapshotTxOptions,
};
