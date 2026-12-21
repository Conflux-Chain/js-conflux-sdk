const format = require('../util/format');
const addressUtil = require('../util/address');
const { assert } = require('../util');

class AccessListEntry {
  constructor(address, storageKeys = [], networkId = undefined) {
    const decoded = addressUtil.decodeNetworkAddress(address);
    this.address = format.hexAddress(decoded ? Buffer.from(decoded.hexAddress) : address);
    this.storageKeys = storageKeys.map(format.hex64);
    // The hex address has no network prefix, so keep the networkId of the original address.
    // It is not enumerable, because it is not a part of the entry's data.
    Object.defineProperty(this, 'networkId', { value: decoded ? decoded.netId : networkId });
  }

  assertNetworkId(networkId, message) {
    if (this.networkId !== undefined && networkId !== undefined && networkId !== null) {
      assert(Number(this.networkId) === Number(networkId), message);
    }
  }

  // encode to buffer for RLP encoding
  encode() {
    return [
      format.hexBuffer(this.address),
      this.storageKeys.map(val => format.hexBuffer(val)),
    ];
  }
}

class AccessList {
  /**
   *
   * @param {object[]|array[]} entries
   */
  constructor(entries = []) {
    const source = entries instanceof AccessList ? entries.entries : entries;
    // initiate AccessListEntry, the array of the caller is not modified
    this.entries = source.map(entry => {
      if (entry instanceof AccessListEntry) {
        return new AccessListEntry(entry.address, entry.storageKeys, entry.networkId); // don't share the entry of the caller
      }
      if (Array.isArray(entry)) {
        return new AccessListEntry(entry[0], entry[1]);
      }
      if (entry && typeof entry === 'object') {
        return new AccessListEntry(entry.address, entry.storageKeys);
      }
      throw new Error('Invalid AccessListEntry');
    });
  }

  assertNetworkId(networkId, message) {
    this.entries.forEach(entry => entry.assertNetworkId(networkId, message));
  }

  encode() {
    return this.entries.map(entry => entry.encode());
  }
}

module.exports = {
  AccessListEntry,
  AccessList,
};
