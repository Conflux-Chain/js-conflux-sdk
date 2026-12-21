const TESTNET_MOCK_SERVER = 'http://39.100.93.109';
const CONST = require('../src/CONST');
const util = require('../src/util');

function isHash(hash) {
  return util.isHexString(hash) && hash.length === 66;
}

const TEST_KEY = '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

/**
 * Mock only the transport of `conflux.provider`, so the real `provider.batch` (including its request checks) runs.
 * Returns a spy of `provider.batch` for inspecting the submitted requests.
 *
 * @param {object} conflux
 * @param {any[]} results - Result of each request, by index
 */
function spyBatch(conflux, results = []) {
  // eslint-disable-next-line no-undef
  jest.spyOn(conflux.provider, '_requestBatch').mockImplementation(async dataArray => dataArray.map((data, i) => ({ jsonrpc: '2.0', id: data.id, result: results[i] })));
  // eslint-disable-next-line no-undef
  return jest.spyOn(conflux.provider, 'batch');
}

module.exports = {
  TESTNET_MOCK_SERVER,
  TESTNET_NETWORK_ID: CONST.TESTNET_ID,
  ZERO_HASH: CONST.ZERO_HASH,
  isHash,
  TEST_KEY,
  spyBatch,
};
