const {
  encode,
  decode,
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
const { assert } = require('./index');
const { ADDRESS_TYPES } = require('../CONST');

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
 * @return {object}
 */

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
 * Decode a base32 address and assert its network prefix matches the expected networkId.
 *
 * @param {string|object} address - Address or an object (Account) which can be converted to it by `toString`
 * @param {number|string|bigint} [networkId] - Skip the check if it is `undefined` or `null`
 * @param {string} [message]
 * @return {object|undefined} Decode result, `undefined` if the address has no network prefix (for example a hex address)
 */
function decodeNetworkAddress(address, networkId, message = 'address networkId does not match expected networkId') {
  if (!address || !hasNetworkPrefix(address.toString())) {
    return undefined;
  }
  const decoded = decode(address.toString());
  if (networkId !== undefined && networkId !== null) {
    assert(Number(decoded.netId) === Number(networkId), message);
  }
  return decoded;
}

/**
 * Assert the network prefix of a base32 address matches the expected networkId.
 * Hex addresses have no network prefix, so they are not checked.
 *
 * @param {string|object} address
 * @param {number|string|bigint} [networkId] - Skip the check if it is `undefined` or `null`
 * @param {string} [message]
 */
function assertNetworkId(address, networkId, message) {
  decodeNetworkAddress(address, networkId, message);
}

module.exports = {
  encodeCfxAddress: encode,
  decodeCfxAddress: decode,
  decodeNetworkAddress,
  assertNetworkId,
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
