const {
  encode,
  decode: decodeAddress,
  isValidCfxAddress,
  verifyCfxAddress,
  hasNetworkPrefix,
  simplifyCfxAddress,
  shortenCfxAddress,
  isZeroAddress,
  isInternalContractAddress,
  isValidHexAddress,
  isValidCfxHexAddress,
} = require('@conflux-dev/conflux-address-js');
const { checksumAddress, keccak256 } = require('./sign');
const { ADDRESS_TYPES } = require('../CONST');
const JSBI = require('./jsbi');

const ZERO_CHAIN_ID = JSBI.BigInt(0);
const MAX_SAFE_CHAIN_ID = JSBI.BigInt(Number.MAX_SAFE_INTEGER);

/**
 * encode hex40 address to base32 address
 * @function encodeCfxAddress
 * @param {string|Buffer} address - hex40 address
 * @param {number} numberId - networkId
 * @param {boolean} [verbose] - if true, return verbose address
 * @return {string} base32 string address
 */

/**
 * decode base32 address to hex40 address
 * @function decodeCfxAddress
 * @param {string} address - base32 string
 * @return {{hexAddress: Buffer, netId: number, type: string}}
 */
function decode(address) {
  const decoded = decodeAddress(address);
  // the dependency returns an Uint8Array, whose `toString('hex')` and `equals` are different from Buffer
  return { ...decoded, hexAddress: Buffer.from(decoded.hexAddress) };
}

/**
 * check if the address is valid
 * @function isValidCfxAddress
 * @param {string} address - base32 string
 * @return {boolean}
 */

/**
 * verify base32 address if pass return true if not throw error
 * @function verifyCfxAddress
 * @param {string} address - base32 string
 * @return {boolean}
 */

/**
 * check if the address has network prefix
 * @function hasNetworkPrefix
 * @param {string} address - base32 string
 * @return {boolean}
 */

/**
 * simplify base32 address to non verbose address
 * @function simplifyCfxAddress
 * @param {string} address - base32 string
 * @return {string} return a non verbose address
 */

/**
 * @function shortenCfxAddress
 * @param {string} address - base32 string
 * @return {string} Return a short address
 */

/**
 * @function isZeroAddress
 * @param {string} address - base32 string
 * @return {boolean}
 */

/**
 * @function isInternalContractAddress
 * @param {string} address - base32 string
 * @return {boolean}
 */

/**
 * @function isValidHexAddress
 * @param {string} address - hex string
 * @return {boolean}
 */

/**
 * check if the address is valid conflux hex address
 * @function isValidCfxHexAddress
 * @param {string} address - hex string
 * @return {boolean}
 */

/**
 * Makes a ethereum checksum address
 *
 * > Note: support [EIP-55](https://github.com/ethereum/EIPs/blob/master/EIPS/eip-55.md)
 * > Note: not support [RSKIP60](https://github.com/rsksmart/RSKIPs/blob/master/IPs/RSKIP60.md) yet
 *
 * @param {string} address - Hex string
 * @return {string}
 *
 * @example
 * > ethChecksumAddress('0x1b716c51381e76900ebaa7999a488511a4e1fd0a')
 "0x1B716c51381e76900EBAA7999A488511A4E1fD0a"
 */
function ethChecksumAddress(address) {
  return checksumAddress(address);
}

/**
 * Convert an ethereum address to conflux hex address by replace it's first letter to 1
 * @param {string} address
 * @return {string}
 */
function ethAddressToCfxAddress(address) {
  if (typeof address !== 'string' || !/^0x[0-9a-f]{40}$/i.test(address)) {
    throw new Error(`Invalid Ethereum address "${address}"`);
  }
  return `0x1${address.toLowerCase().slice(3)}`;
}

/**
 * Calculate CFX space address's mapped EVM address
 * @param {string} address - base32 string
 * @returns {string}
 *
 * @example
 * > cfxMappedEVMSpaceAddress(cfx:aak2rra2njvd77ezwjvx04kkds9fzagfe6ku8scz91)
 * "0x12Bf6283CcF8Ad6ffA63f7Da63EDc217228d839A"
 */
function cfxMappedEVMSpaceAddress(address) {
  const { hexAddress } = decode(address);
  const mappedBuf = keccak256(hexAddress).slice(-20);
  return checksumAddress(`0x${mappedBuf.toString('hex')}`);
}

/**
 * Assert that the base32 addresses of a transaction (`from`, `to` and `accessList`) belong to the expected network.
 * When a transaction is signed, its addresses are converted to hex and the network prefix is lost,
 * so a wrong network must be caught before that. Hex addresses have no network prefix and are not checked.
 *
 * @param {object} tx - Transaction options
 * @param {number|string|bigint} [networkId] - The check is skipped if it is `undefined` or `null`
 */
function assertTxAddressNetwork(tx, networkId) {
  if (!tx || networkId === undefined || networkId === null) {
    return;
  }

  const assertNetId = (netId, address, name) => {
    if (Number(netId) !== Number(networkId)) {
      throw new Error(`\`${name}\` address ${address} belongs to network ${netId}, but the transaction is for network ${networkId}`);
    }
  };
  const check = (address, name) => {
    const string = address ? address.toString() : ''; // an Account object is converted to its address
    if (hasNetworkPrefix(string)) {
      assertNetId(decode(string).netId, string, name);
    }
  };

  check(tx.from, 'from');
  check(tx.to, 'to');

  const entries = Array.isArray(tx.accessList) ? tx.accessList : (tx.accessList && tx.accessList.entries) || [];
  entries.forEach(entry => {
    const address = Array.isArray(entry) ? entry[0] : entry && entry.address;
    if (hasNetworkPrefix(address ? address.toString() : '')) {
      check(address, 'accessList');
    } else if (entry && entry.networkId !== undefined) { // AccessListEntry, its base32 address was converted to hex
      assertNetId(entry.networkId, address, 'accessList');
    }
  });
}

function describeInvalidChainId(value) {
  if (typeof value === 'bigint' || value instanceof JSBI) {
    return 'out-of-range integer';
  }
  if (typeof value === 'string') {
    return value.length > 64 ? `${value.slice(0, 32)}... (length ${value.length})` : value;
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return `bytes(length ${value.length})`;
  }
  if (Array.isArray(value)) {
    return `Array(length ${value.length})`;
  }
  if (value && typeof value === 'object') {
    return 'object';
  }
  return String(value);
}

function normalizeChainId(value) {
  let id;
  if (typeof value === 'bigint') {
    if (value < BigInt(0) || value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error(`Invalid chainId: ${describeInvalidChainId(value)}`);
    }
    id = JSBI.BigInt(value.toString());
  } else if (value instanceof JSBI) {
    id = value;
    if (JSBI.lessThan(id, ZERO_CHAIN_ID)) {
      throw new Error(`Invalid chainId: ${describeInvalidChainId(value)}`);
    }
  } else if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`Invalid chainId: ${describeInvalidChainId(value)}`);
    }
    id = JSBI.BigInt(value);
  } else if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    let start = 0;
    while (start < value.length && value[start] === 0) {
      start += 1;
    }
    if (value.length - start > 7) {
      throw new Error(`Invalid chainId: ${describeInvalidChainId(value)}`);
    }
    const hex = Buffer.from(value.subarray(start)).toString('hex');
    id = hex.length === 0 ? ZERO_CHAIN_ID : JSBI.BigInt(`0x${hex}`);
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^0x[0-9a-f]+$/i.test(trimmed)) {
      const significantHex = trimmed.slice(2).replace(/^0+/, '');
      if (significantHex.length > 14) {
        throw new Error(`Invalid chainId: ${describeInvalidChainId(value)}`);
      }
      id = significantHex.length === 0 ? ZERO_CHAIN_ID : JSBI.BigInt(`0x${significantHex}`);
    } else if (/^\d+$/.test(trimmed)) {
      const significantDec = trimmed.replace(/^0+/, '');
      if (significantDec.length > 16) {
        throw new Error(`Invalid chainId: ${describeInvalidChainId(value)}`);
      }
      id = significantDec.length === 0 ? ZERO_CHAIN_ID : JSBI.BigInt(significantDec);
    } else {
      throw new Error(`Invalid chainId: ${describeInvalidChainId(value)}`);
    }
  } else {
    throw new Error(`Invalid chainId: ${describeInvalidChainId(value)}`);
  }
  if (JSBI.greaterThan(id, MAX_SAFE_CHAIN_ID)) {
    throw new Error(`Invalid chainId: ${describeInvalidChainId(value)}`);
  }
  return JSBI.toNumber(id);
}

function assertTxChainId(tx, expectedChainId) {
  if (tx && tx.chainId !== undefined && tx.chainId !== null) {
    const actual = normalizeChainId(tx.chainId);
    if (expectedChainId !== undefined && expectedChainId !== null) {
      const expected = normalizeChainId(expectedChainId);
      if (actual !== expected) {
        throw new Error(`transaction chainId (${actual}) does not match expected chainId (${expected})`);
      }
    }
    return actual;
  }
  return undefined;
}

function prepareTxChainId(tx, expectedChainId) {
  const actual = assertTxChainId(tx, expectedChainId);
  if (!tx || typeof tx !== 'object') {
    return tx;
  }
  if (actual === undefined) {
    if (expectedChainId !== undefined && expectedChainId !== null) {
      return { ...tx, chainId: normalizeChainId(expectedChainId) };
    }
    return tx;
  }
  if (actual !== tx.chainId) {
    return { ...tx, chainId: actual };
  }
  return tx;
}

module.exports = {
  assertTxAddressNetwork,
  assertTxChainId,
  normalizeChainId,
  prepareTxChainId,
  encodeCfxAddress: encode,
  decodeCfxAddress: decode,
  ethChecksumAddress,
  ethAddressToCfxAddress,
  cfxMappedEVMSpaceAddress,
  ADDRESS_TYPES,
  isValidCfxAddress,
  verifyCfxAddress,
  hasNetworkPrefix,
  simplifyCfxAddress,
  shortenCfxAddress,
  isZeroAddress,
  isInternalContractAddress,
  isValidHexAddress,
  isValidCfxHexAddress,
};
