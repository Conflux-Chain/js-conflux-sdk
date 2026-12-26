const { alignBuffer, assert, validAddressPrefix } = require('../../util');
const { hasNetworkPrefix, decodeCfxAddress } = require('../../util/address');
const format = require('../../util/format');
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
    this._encodeNetworkId = options._encodeNetworkId !== undefined ? options._encodeNetworkId : options.networkId;
    this._checkAddressPrefix = Boolean(options._checkAddressPrefix);
  }

  /**
   * @param {string} address
   * @return {Buffer}
   */
  encode(address) {
    if (
      this._encodeNetworkId !== undefined
      && this._encodeNetworkId !== null
      && typeof address === 'string'
      && hasNetworkPrefix(address)
    ) {
      const { netId } = decodeCfxAddress(address);
      assert(netId === Number(this._encodeNetworkId), {
        message: 'address networkId does not match contract networkId',
        expect: Number(this._encodeNetworkId),
        got: netId,
        coder: this,
      });
    }
    const addressBuf = format.hexBuffer(format.hexAddress(address));
    if (this._checkAddressPrefix) {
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
    const word = stream.read(64);
    assert(word.slice(0, 24) === '000000000000000000000000', {
      message: 'non-canonical address encoding: upper 12 bytes must be zero',
      expect: '000000000000000000000000',
      got: word.slice(0, 24),
      coder: this,
    });
    const hexAddress = word.slice(24);
    const isConfluxAddress = hexAddress.startsWith('1') || hexAddress.startsWith('0') || hexAddress.startsWith('8');
    return (isConfluxAddress && this.networkId) ? format.address(`0x${hexAddress}`, this.networkId) : format.hexAddress(`0x${hexAddress}`);
  }
}

module.exports = AddressCoder;
