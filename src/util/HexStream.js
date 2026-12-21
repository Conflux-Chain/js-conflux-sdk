const { assert } = require('./index');
const { WORD_CHARS } = require('../CONST');

// Items decoded without consuming any data (null, empty tuple, and tuples or arrays of them) are not bounded
// by the size of the data, so all of them in one stream share this limit.
const MAX_ZERO_WIDTH_ITEMS = 2 ** 16;

class HexStream {
  constructor(hex) {
    this.string = hex;
    this.index = hex.startsWith('0x') ? 2 : 0;
    this.zeroWidthItems = 0;
  }

  eof() {
    return this.index >= this.string.length;
  }

  /**
   * Assert that `count` more zero-width items can be decoded from this stream.
   */
  assertZeroWidthItems(count, coder) {
    const total = this.zeroWidthItems + count;
    assert(total <= MAX_ZERO_WIDTH_ITEMS, {
      message: 'zero-width array items exceed max decode limit',
      expect: `<=${MAX_ZERO_WIDTH_ITEMS}`,
      got: total,
      coder,
    });
  }

  countZeroWidthItem(coder) {
    this.assertZeroWidthItems(1, coder);
    this.zeroWidthItems += 1;
  }

  read(length, alignLeft = false) {
    assert(Number.isInteger(length) && 0 <= length, {
      message: 'invalid length',
      expect: 'integer && >= 0',
      got: length,
      stream: this,
    });

    const size = Math.ceil(length / WORD_CHARS) * WORD_CHARS;
    const string = alignLeft
      ? this.string.substr(this.index, length)
      : this.string.substr(this.index + (size - length), length);

    assert(string.length === length, {
      message: 'length not match',
      expect: length,
      got: string.length,
      stream: this,
    });

    this.index += size;
    return string;
  }
}

module.exports = HexStream;
