const { UINT_BOUND } = require('../../CONST');
const { assert, alignBuffer } = require('../../util');
const format = require('../../util/format');
const JSBI = require('../../util/jsbi');
const BaseCoder = require('./BaseCoder');

class IntegerCoder extends BaseCoder {
  static from({ type, ...options }) {
    const match = type.match(/^(int|uint)([0-9]*)$/);
    if (!match) {
      return undefined;
    }

    const [, label, bits] = match;
    return new this({
      ...options,
      type: label,
      signed: !label.startsWith('u'),
      bits: bits ? parseInt(bits, 10) : undefined,
    });
  }

  constructor({ name, type, signed = false, bits = 256 }) {
    assert(Number.isInteger(bits) && 0 < bits && bits <= 256 && (bits % 8 === 0), {
      message: 'invalid bits',
      expect: 'integer && 0<bits<=256 && bits%8==0',
      got: bits,
      coder: { name, type, signed },
    });

    super({ name });
    this.type = `${type}${bits}`;
    this.signed = signed;
    this.size = bits / 8;
    this.bound = JSBI.leftShift(JSBI.BigInt(1), JSBI.BigInt(bits - (this.signed ? 1 : 0)));
  }

  /**
   * @param {number|JSBI|string} value - FIXME: it is not a good idea to accept string as number
   * @return {Buffer}
   */
  encode(value) {
    let number = format.bigInt(value);
    let twosComplement = number;

    if (this.signed && JSBI.LT(number, JSBI.BigInt(0))) {
      twosComplement = JSBI.add(number, this.bound);
      number = JSBI.add(number, UINT_BOUND);
    }

    assert(JSBI.LE(JSBI.BigInt(0), twosComplement) && JSBI.LT(twosComplement, this.bound), {
      message: 'bound error',
      expect: `0<= && <${this.bound}`,
      got: twosComplement.toString(),
      coder: this,
      value,
    });

    return alignBuffer(format.hexBuffer(number));
  }

  /**
   * @param {import('../../util/HexStream')} stream
   * @return {BigInt}
   */
  decode(stream) {
    const word = stream.read(64);
    const padLength = 64 - this.size * 2;
    const hexValue = word.slice(padLength);
    let value = JSBI.BigInt(`0x${hexValue}`); // 16: read out naked hex string

    const isNegative = this.signed && JSBI.GE(value, this.bound);
    if (padLength > 0) {
      const padding = word.slice(0, padLength);
      const expectedPad = (isNegative ? 'f' : '0').repeat(padLength);
      assert(padding.toLowerCase() === expectedPad, {
        message: 'non-canonical integer encoding: invalid padding bytes',
        expect: expectedPad,
        got: padding,
        coder: this,
      });
    }

    if (isNegative) {
      const mask = JSBI.leftShift(JSBI.BigInt(1), JSBI.BigInt(this.size * 8));
      value = JSBI.subtract(value, mask);
    }

    return JSBI.BigInt(value);
  }
}

module.exports = IntegerCoder;
module.exports.uIntCoder = new IntegerCoder({ type: 'uint' });
