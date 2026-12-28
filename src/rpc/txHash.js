const { keccak256 } = require('../util/sign');
const format = require('../util/format');

function computeRawTxHash(rawTx) {
  return format.hex(keccak256(format.hexBuffer(rawTx)));
}

function verifyRawTxHash(rawTx, returnedHash) {
  const expectedHash = computeRawTxHash(rawTx);
  if (
    typeof returnedHash !== 'string'
    || returnedHash.toLowerCase() !== expectedHash.toLowerCase()
  ) {
    const got = returnedHash === undefined ? 'undefined' : JSON.stringify(returnedHash);
    throw new Error(
      `Transaction may have already been broadcast, but RPC returned mismatched transaction hash: expected ${expectedHash}, got ${got}`,
    );
  }
  return returnedHash;
}

module.exports = {
  computeRawTxHash,
  verifyRawTxHash,
};
