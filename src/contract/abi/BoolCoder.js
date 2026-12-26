const lodash = require('lodash');
const { assert } = require('../../util');
const JSBI = require('../../util/jsbi');
const IntegerCoder = require('./IntegerCoder');

class BoolCoder extends IntegerCoder {
  static from({ type, ...options }) {
    if (type !== 'bool') {
      return undefined;
    }
    return new this({ ...options, type });
  }

  constructor({ type, name }) {
    super({ name });
    this.type = type;
  }

  /**
   * @param {boolean} value
   * @return {Buffer}
   */
  encode(value) {
    assert(lodash.isBoolean(value), {
      message: 'unexpected type',
      expect: 'boolean',
      got: value,
      coder: this,
    });

    return super.encode(value ? 1 : 0);
  }

  /**
   * @param {import('../../util/HexStream')} stream
   * @return {boolean}
   */
  decode(stream) {
    const value = super.decode(stream);
    assert(JSBI.equal(value, JSBI.BigInt(0)) || JSBI.equal(value, JSBI.BigInt(1)), {
      message: 'non-canonical bool encoding: expected 0 or 1',
      expect: '0 or 1',
      got: value.toString(),
      coder: this,
    });
    return JSBI.equal(value, JSBI.BigInt(1));
  }
}

module.exports = BoolCoder;
