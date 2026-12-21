const { alignBuffer, assert, validAddressPrefix } = require('../../util');
const format = require('../../util/format');
const addressUtil = require('../../util/address');
const BaseCoder = require('./BaseCoder');

class AddressCoder extends BaseCoder {
  static from({ type, ...options }) {
    if (type !== 'address') {
      return undefined;
    }
    return new this({ ...options, type });
  }

  constructor({ type, ...options }) {
    super({ ...options, type });
    this.networkId = options.networkId;
    this._getNetworkId = options._getNetworkId;
    this._shouldCheckPrefix = options._shouldCheckPrefix;
    this._getExpectedNetworkId = options._getExpectedNetworkId;
    this._onEncodedNetworkId = options._onEncodedNetworkId;
  }

  /**
   * @param {string} address
   * @return {Buffer}
   */
  encode(address) {
    const expectedNetworkId = this._getExpectedNetworkId ? this._getExpectedNetworkId() : this.networkId;
    const decoded = addressUtil.decodeNetworkAddress(address, expectedNetworkId, 'address argument\'s networkId does not match the contract\'s networkId');
    if (decoded && this._onEncodedNetworkId) {
      this._onEncodedNetworkId(decoded.netId);
    }
    const addressBuf = decoded ? Buffer.from(decoded.hexAddress) : format.hexBuffer(format.hexAddress(address));
    if (this._shouldCheckPrefix && this._shouldCheckPrefix()) {
      assert(validAddressPrefix(addressBuf), {
        message: 'invalid Core Space address prefix, set the contract option `skipAddressPrefixCheck` if an eSpace address is intended',
        expect: '0x0, 0x1, or 0x8 prefix',
        got: address,
        coder: this,
      });
    }
    return alignBuffer(addressBuf);
  }

  /**
   * @param {import('../../util/HexStream')} stream
   * @return {string}
   */
  decode(stream) {
    const hexAddress = stream.read(40);
    const isConfluxAddress = hexAddress.startsWith('1') || hexAddress.startsWith('0') || hexAddress.startsWith('8');
    let networkId;
    if (this._getNetworkId) {
      networkId = stream._hasNetworkId ? stream._networkId : this._getNetworkId();
    } else {
      networkId = this.networkId;
    }
    const hasNetworkId = networkId !== undefined && networkId !== null;
    return (isConfluxAddress && hasNetworkId) ? format.address(`0x${hexAddress}`, networkId) : format.hexAddress(`0x${hexAddress}`);
  }
}

module.exports = AddressCoder;
