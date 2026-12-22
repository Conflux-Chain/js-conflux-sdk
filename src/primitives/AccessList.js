const format = require('../util/format');
const { hasNetworkPrefix, decodeCfxAddress } = require('../util/address');

class AccessListEntry {
  constructor(address, storageKeys = [], networkId = undefined) {
    const prefixed = typeof address === 'string' && hasNetworkPrefix(address);
    this.address = format.hexAddress(address);
    this.storageKeys = storageKeys.map(format.hex64);
    // The address is stored as hex, keep the network of a base32 address to check it when signing.
    // It is not enumerable, because it is not a part of the entry.
    Object.defineProperty(this, 'networkId', { value: prefixed ? decodeCfxAddress(address).netId : networkId });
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
    // initiate AccessListEntry
    for (const i in entries) {
      if (Object.hasOwn(entries, i)) {
        const entry = entries[i];
        if (entry instanceof AccessListEntry) {
          entries[i] = new AccessListEntry(entry.address, entry.storageKeys, entry.networkId);
        } else if (Array.isArray(entry)) {
          entries[i] = new AccessListEntry(entry[0], entry[1]);
        } else if (typeof entry === 'object') {
          entries[i] = new AccessListEntry(entry.address, entry.storageKeys);
        } else {
          throw new Error('Invalid AccessListEntry');
        }
      }
    }
    this.entries = entries;
  }

  encode() {
    return this.entries.map(entry => entry.encode());
  }
}

module.exports = {
  AccessListEntry,
  AccessList,
};
