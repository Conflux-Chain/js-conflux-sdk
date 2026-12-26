/* eslint-disable no-bitwise */

const lodash = require('lodash');
const { format, CONST } = require('../../src');
const BaseCoder = require('../../src/contract/abi/BaseCoder');
const { valueCoder } = require('../../src/contract/abi');
const JSBI = require('../../src/util/jsbi');
const HexStream = require('../../src/util/HexStream');

function testEncode(coder, value, string) {
  const hex = format.hex(coder.encode(value));
  expect(hex).toEqual(string);
  return hex;
}

function testDecode(coder, value, hex) {
  const stream = new HexStream(hex);
  const decoded = coder.decode(stream);
  expect(decoded).toEqual(value);
  return decoded;
}

function testEncodeAndDecode(coder, value, string) {
  const hex = testEncode(coder, value, string);
  testDecode(coder, value, hex);
}

// ===========================================================================
test('BaseCoder', () => {
  expect(BaseCoder.from()).toEqual(undefined);

  const coder = new BaseCoder({});
  expect(() => coder.encode()).toThrow('encode not implemented');
  expect(() => coder.decode()).toThrow('decode not implemented');
});

// ============================================================================
test('common', () => {
  expect(() => valueCoder({ type: 'invalidType' })).toThrow('can not found matched coder');
});

test('null', () => {
  const coder = valueCoder({ type: '' });

  expect(coder.constructor.name).toEqual('NullCoder');
  expect(coder.type).toEqual('null');

  testEncodeAndDecode(coder, null, '0x');
  expect(() => coder.encode(undefined)).toThrow('unexpected type');
});

test('bool', () => {
  const coder = valueCoder({ type: 'bool' });
  expect(coder.constructor.name).toEqual('BoolCoder');
  expect(coder.type).toEqual('bool');

  expect(() => coder.encode()).toThrow('unexpected type');
  expect(() => coder.encode(null)).toThrow('unexpected type');
  expect(() => coder.encode(1)).toThrow('unexpected type');
  expect(() => coder.encode('false')).toThrow('unexpected type');
  testEncodeAndDecode(coder, true, '0x0000000000000000000000000000000000000000000000000000000000000001');
  testEncodeAndDecode(coder, false, '0x0000000000000000000000000000000000000000000000000000000000000000');
  expect(() => coder.decode(new HexStream('0x0000000000000000000000000000000000000000000000000000000000000002'))).toThrow('non-canonical bool encoding');
});

test('address', () => {
  const coder = valueCoder({ type: 'address', networkId: 1 });
  expect(coder.constructor.name).toEqual('AddressCoder');
  expect(coder.type).toEqual('address');

  testEncodeAndDecode(coder, 'cfxtest:aaawgvnhveawgvnhveawgvnhveawgvnhvey1umfzwp',
    '0x0000000000000000000000000123456789012345678901234567890123456789',
  );

  expect(() => coder.decode(new HexStream('0xffffffffffffffffffffffff0123456789012345678901234567890123456789'))).toThrow('non-canonical address encoding');

  // Coders of Core Space contracts reject hex addresses with invalid type nibble
  const checkedCoder = valueCoder({ type: 'address', networkId: 1, _checkAddressPrefix: true });
  expect(() => checkedCoder.encode('0x2cAD0B19Bb29D4674531D6f115237E16AFcE377c')).toThrow('invalid Core Space address prefix');
  // Valid Core Space hex prefixes (0x0, 0x1, 0x8) encode normally
  testEncode(checkedCoder, '0x1cad0b19bb29d4674531d6f115237e16afce377c',
    '0x0000000000000000000000001cad0b19bb29d4674531d6f115237e16afce377c',
  );
  testEncode(checkedCoder, '0x8cad0b19bb29d4674531d6f115237e16afce377c',
    '0x0000000000000000000000008cad0b19bb29d4674531d6f115237e16afce377c',
  );
  testEncode(checkedCoder, '0x0000000000000000000000000000000000000000',
    '0x0000000000000000000000000000000000000000000000000000000000000000',
  );

  // Standalone ABI coder without networkId still allows arbitrary Ethereum/eSpace addresses
  const standaloneCoder = valueCoder({ type: 'address' });
  testEncode(standaloneCoder, '0x2cAD0B19Bb29D4674531D6f115237E16AFcE377c',
    '0x0000000000000000000000002cad0b19bb29d4674531d6f115237e16afce377c',
  );
});

describe('number', () => {
  test('bits error', () => {
    expect(() => valueCoder({ type: 'int100' })).toThrow('invalid bits');
  });

  test('int8', () => {
    const coder = valueCoder({ type: 'int8' });
    expect(coder.constructor.name).toEqual('IntegerCoder');
    expect(coder.type).toEqual('int8');
    expect(coder.signed).toEqual(true);
    expect(coder.size).toEqual(1);

    testEncode(coder, 127, '0x000000000000000000000000000000000000000000000000000000000000007f');
    testDecode(coder, JSBI.BigInt(127), '0x000000000000000000000000000000000000000000000000000000000000007f');

    expect(() => coder.encode(128)).toThrow('bound error');
    testEncodeAndDecode(coder, JSBI.BigInt(127), '0x000000000000000000000000000000000000000000000000000000000000007f');
    testEncodeAndDecode(coder, JSBI.BigInt(1), '0x0000000000000000000000000000000000000000000000000000000000000001');
    testEncodeAndDecode(coder, JSBI.BigInt(0), '0x0000000000000000000000000000000000000000000000000000000000000000');
    testEncodeAndDecode(coder, JSBI.BigInt(-1), '0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff');
    testEncodeAndDecode(coder, JSBI.BigInt(-128), '0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff80');
    expect(() => coder.decode(new HexStream('0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcd80'))).toThrow('non-canonical integer encoding');
    expect(() => coder.encode(-129)).toThrow('bound error');
  });

  test('uint8', () => {
    const coder = valueCoder({ type: 'uint8' });
    expect(coder.constructor.name).toEqual('IntegerCoder');
    expect(coder.type).toEqual('uint8');
    expect(coder.signed).toEqual(false);
    expect(coder.size).toEqual(1);

    expect(() => coder.encode(256)).toThrow();
    testEncodeAndDecode(coder, JSBI.BigInt(255), '0x00000000000000000000000000000000000000000000000000000000000000ff');
    testEncodeAndDecode(coder, JSBI.BigInt(1), '0x0000000000000000000000000000000000000000000000000000000000000001');
    testEncodeAndDecode(coder, JSBI.BigInt(0), '0x0000000000000000000000000000000000000000000000000000000000000000');
    expect(() => coder.decode(new HexStream('0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff80'))).toThrow('non-canonical integer encoding');
    expect(() => coder.decode(new HexStream('0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcd80'))).toThrow('non-canonical integer encoding');
    expect(() => coder.encode(-1)).toThrow('bound error');
  });

  test('int', () => {
    const coder = valueCoder({ type: 'int' });
    expect(coder.constructor.name).toEqual('IntegerCoder');
    expect(coder.type).toEqual('int256');
    expect(coder.signed).toEqual(true);
    expect(coder.size).toEqual(32);

    testEncode(coder, 1.0, '0x0000000000000000000000000000000000000000000000000000000000000001');
    testEncode(coder, 256, '0x0000000000000000000000000000000000000000000000000000000000000100');
    testEncodeAndDecode(coder, JSBI.BigInt(-129), '0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f');
    expect(() => coder.encode(0.1)).toThrow('Cannot');
  });

  test('uint', () => {
    const coder = valueCoder({ type: 'uint' });
    expect(coder.constructor.name).toEqual('IntegerCoder');
    expect(coder.type).toEqual('uint256');
    expect(coder.signed).toEqual(false);
    expect(coder.size).toEqual(32);

    expect(() => coder.encode(-1)).toThrow();
    expect(() => coder.encode(CONST.UINT_BOUND)).toThrow();

    testEncodeAndDecode(coder, CONST.MAX_UINT, '0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff');
  });
});

describe('bytes', () => {
  test('size error', () => {
    expect(() => valueCoder({ type: 'bytes0' })).toThrow('invalid size');
    expect(() => valueCoder({ type: 'bytes100' })).toThrow('invalid size');
  });

  test('bytesN', () => {
    const coder = valueCoder({ type: 'bytes4' });
    expect(coder.constructor.name).toEqual('BytesCoder');
    expect(coder.type).toEqual('bytes4');
    expect(coder.size).toEqual(4);

    testEncodeAndDecode(coder, Buffer.from([0, 1, 2, 3]),
      '0x0001020300000000000000000000000000000000000000000000000000000000',
    );
    testDecode(coder, Buffer.from([0, 1, 2, 3]), '0x00010203');

    expect(() => coder.encode(Buffer.from([0, 1, 2]))).toThrow('length not match');
    expect(() => coder.encode(Buffer.from([0, 1, 2, 3, 4]))).toThrow('length not match');
  });

  test('bytes', () => {
    const coder = valueCoder({ type: 'bytes' });
    expect(coder.constructor.name).toEqual('BytesCoder');
    expect(coder.type).toEqual('bytes');
    expect(coder.size).toEqual(undefined);

    testEncodeAndDecode(coder, Buffer.from([0, 1, 2, 3]), '0x' +
      '0000000000000000000000000000000000000000000000000000000000000004' +
      '0001020300000000000000000000000000000000000000000000000000000000',
    );

    testEncodeAndDecode(coder, Buffer.from(lodash.range(32)), '0x' +
      '0000000000000000000000000000000000000000000000000000000000000020' +
      '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
    );

    testEncodeAndDecode(coder, Buffer.from(lodash.range(33)), '0x' +
      '0000000000000000000000000000000000000000000000000000000000000021' +
      '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f' +
      '2000000000000000000000000000000000000000000000000000000000000000',
    );
  });
});

test('string', () => {
  const coder = valueCoder({ type: 'string' });
  expect(coder.constructor.name).toEqual('StringCoder');
  expect(coder.type).toEqual('string');

  testEncodeAndDecode(coder, '', '0x0000000000000000000000000000000000000000000000000000000000000000');

  testEncodeAndDecode(coder, 'abc中文', '0x' +
    '0000000000000000000000000000000000000000000000000000000000000009' +
    '616263e4b8ade696870000000000000000000000000000000000000000000000',
  );

  testDecode(coder, 'abc中文', '0x' +
    '0000000000000000000000000000000000000000000000000000000000000009' +
    '616263e4b8ade69687ffffffffffffffffffffffffffffffffffffffffffffff',
  );
});

describe('array', () => {
  test('common', () => {
    expect(() => valueCoder({ type: 'uint8[0]' })).toThrow('invalid size');
  });

  test('static[N]', () => {
    const coder = valueCoder({ type: 'uint8[2]' });
    expect(coder.constructor.name).toEqual('ArrayCoder');
    expect(coder.type).toEqual('uint8[2]');
    expect(coder.size).toEqual(2);
    expect(coder.dynamic).toEqual(false);

    testEncodeAndDecode(coder, [JSBI.BigInt(0xab), JSBI.BigInt(0xcd)], '0x' +
      '00000000000000000000000000000000000000000000000000000000000000ab' +
      '00000000000000000000000000000000000000000000000000000000000000cd',
    );

    testEncode(coder, [0xab, 0xcd], '0x' +
      '00000000000000000000000000000000000000000000000000000000000000ab' +
      '00000000000000000000000000000000000000000000000000000000000000cd',
    );

    expect(() => coder.encode('string')).toThrow('unexpected type');
    expect(() => coder.encode([])).toThrow('length not match');
  });

  test('static[]', () => {
    const coder = valueCoder({ type: 'uint8[]' });
    expect(coder.constructor.name).toEqual('ArrayCoder');
    expect(coder.type).toEqual('uint8[]');
    expect(coder.size).toEqual(undefined);
    expect(coder.dynamic).toEqual(true);

    testEncodeAndDecode(coder, [JSBI.BigInt(0xab), JSBI.BigInt(0xcd)], '0x' +
      '0000000000000000000000000000000000000000000000000000000000000002' +
      '00000000000000000000000000000000000000000000000000000000000000ab' +
      '00000000000000000000000000000000000000000000000000000000000000cd',
    );
  });

  test('dynamic[N]', () => {
    const coder = valueCoder({ type: 'string[2]' });
    expect(coder.constructor.name).toEqual('ArrayCoder');
    expect(coder.type).toEqual('string[2]');
    expect(coder.size).toEqual(2);
    expect(coder.dynamic).toEqual(true);

    testEncodeAndDecode(coder, ['ab', 'cd'], '0x' +
      '0000000000000000000000000000000000000000000000000000000000000040' +
      '0000000000000000000000000000000000000000000000000000000000000080' +
      '0000000000000000000000000000000000000000000000000000000000000002' +
      '6162000000000000000000000000000000000000000000000000000000000000' +
      '0000000000000000000000000000000000000000000000000000000000000002' +
      '6364000000000000000000000000000000000000000000000000000000000000',
    );
  });

  test('dynamic[]', () => {
    const coder = valueCoder({ type: 'string[]' });
    expect(coder.constructor.name).toEqual('ArrayCoder');
    expect(coder.type).toEqual('string[]');
    expect(coder.size).toEqual(undefined);
    expect(coder.dynamic).toEqual(true);

    testEncodeAndDecode(coder, ['ab', 'cd'], '0x' +
      '0000000000000000000000000000000000000000000000000000000000000002' +
      '0000000000000000000000000000000000000000000000000000000000000040' +
      '0000000000000000000000000000000000000000000000000000000000000080' +
      '0000000000000000000000000000000000000000000000000000000000000002' +
      '6162000000000000000000000000000000000000000000000000000000000000' +
      '0000000000000000000000000000000000000000000000000000000000000002' +
      '6364000000000000000000000000000000000000000000000000000000000000',
    );
  });

  test('zero-width dynamic[]', () => {
    const tupleCoder = valueCoder({ type: 'tuple[]', components: [] });
    const tupleHex = testEncode(tupleCoder, [[]], '0x' +
      '0000000000000000000000000000000000000000000000000000000000000001',
    );
    const decodedTuples = tupleCoder.decode(new HexStream(tupleHex));
    expect(decodedTuples.length).toEqual(1);
    expect([...decodedTuples[0]]).toEqual([]);

    const nullCoder = valueCoder({ type: '[]' });
    testEncodeAndDecode(nullCoder, [null], '0x' +
      '0000000000000000000000000000000000000000000000000000000000000001',
    );
  });

  describe('dynamic[] decode limits', () => {
    const word = number => number.toString(16).padStart(64, '0');
    const decode = (component, words) => valueCoder(component).decode(new HexStream(`0x${words.map(word).join('')}`));
    const message = 'zero-width array items exceed max decode limit';
    const components = [];

    test('zero-width items of nested static arrays', () => {
      expect(() => decode({ type: 'tuple[1000][]', components }, [100000])).toThrow(message);
      expect(decode({ type: 'tuple[1000][]', components }, [65])).toHaveLength(65);
      expect(() => decode({ type: 'tuple[1000][]', components }, [66])).toThrow(message);
      expect(() => decode({ type: '[1000][]' }, [100000])).toThrow(message);
    });

    test('zero-width items of static arrays without an enclosing dynamic array', () => {
      expect(() => decode({ type: 'tuple[1024][1024]', components }, [])).toThrow(message);
      expect(() => decode({ type: 'tuple', components: [{ type: 'tuple[1024][1024]', components }] }, [])).toThrow(message);
      expect(decode({ type: 'tuple[100][100]', components }, [])).toHaveLength(100);
    });

    test('zero-width tuples and arrays which wrap other items are also counted', () => {
      const nest = wrap => new Array(100).fill().reduce(wrap, { type: 'tuple', components });
      const tuples = nest(component => ({ type: 'tuple', components: [component] }));
      const arrays = nest(component => ({ ...component, type: `${component.type}[1]` }));

      for (const component of [tuples, arrays]) {
        const array = { ...component, type: `${component.type}[]` };
        expect(() => decode(array, [2 ** 16])).toThrow(message);
        expect(() => decode(array, [1000])).toThrow(message);
        expect(decode(array, [600])).toHaveLength(600);
      }
    });

    test('zero-width items are reserved before nested arrays are decoded', () => {
      const coder = valueCoder({ type: 'tuple[65536][65536][65536]', components });
      const decodeInner = jest.spyOn(coder.coder.coder, 'decode');
      expect(() => coder.decode(new HexStream('0x'))).toThrow(message);
      expect(decodeInner).not.toHaveBeenCalled();
    });

    test('headWords is known when the coder is created', () => {
      const headWords = (type, items) => valueCoder({ type, components: items }).headWords;
      expect(headWords('uint256[2][3]')).toEqual(6);
      expect(headWords('uint256[2][]')).toEqual(1);
      expect(headWords('string[2]')).toEqual(1);
      expect(headWords('tuple[2]', [{ type: 'uint8' }, { type: 'bytes4[3]' }])).toEqual(8);
      expect(headWords('tuple', [{ type: 'uint8' }, { type: 'bytes' }])).toEqual(1);
      expect(headWords('tuple[2]', [])).toEqual(0);
      expect(headWords('[2]')).toEqual(0);
    });

    test('zero-width items are limited across all arrays of one stream', () => {
      const nested = length => [4, 128, 160, 192, 224, length, length, length, length];
      expect(() => decode({ type: 'tuple[][]', components }, nested(2 ** 15))).toThrow(message);
      expect(decode({ type: 'tuple[][]', components }, nested(10))).toHaveLength(4);
    });

    test('error message does not include the data', () => {
      const words = [2 ** 32, ...new Array(10000).fill(1)];
      let error;
      try {
        decode({ type: 'uint256[]' }, words);
      } catch (e) {
        error = e;
      }
      expect(error.message).toContain('array length exceeds available data');
      expect(error.message.length).toBeLessThan(1000);
    });

    test('data-backed items do not use the zero-width limit', () => {
      const length = 2 ** 16 + 1;
      expect(decode({ type: 'uint8[]' }, [length, ...new Array(length).fill(1)])).toHaveLength(length);
    });
  });
});

describe('tuple', () => {
  test('common', () => {
    expect(() => valueCoder({ type: 'tuple' })).toThrow();
  });

  test('tuple(0)', () => {
    const coder = valueCoder({
      type: 'tuple',
      components: [{ type: 'uint8' }],
    });

    testEncodeAndDecode(coder, [JSBI.BigInt(0)], '0x' +
      '0000000000000000000000000000000000000000000000000000000000000000',
    );
  });

  test('tuple(static)', () => {
    const coder = valueCoder({
      type: 'tuple',
      components: [
        { name: 'age', type: 'uint' },
        { name: 'adult', type: 'bool' },
      ],
    });
    expect(coder.NamedTuple.name).toEqual('NamedTuple(age,adult)');
    expect(coder.type).toEqual('(uint256,bool)');
    expect(coder.size).toEqual(2);
    expect(coder.dynamic).toEqual(false);
    expect(coder.names).toEqual(['age', 'adult']);

    testEncodeAndDecode(coder, [JSBI.BigInt(15), false], '0x' +
      '000000000000000000000000000000000000000000000000000000000000000f' +
      '0000000000000000000000000000000000000000000000000000000000000000',
    );

    expect(() => coder.encode('string')).toThrow('unexpected type');
    expect(() => coder.encode([])).toThrow('length not match');

    const value = coder.decode(new HexStream(
      '000000000000000000000000000000000000000000000000000000000000000f' +
      '0000000000000000000000000000000000000000000000000000000000000000',
    ));
    expect(value.toObject()).toEqual({ age: JSBI.BigInt(15), adult: false });
    expect(() => { value.age = 18; }).toThrow('can not change element to a NamedTuple');
    expect(() => { delete value.age; }).toThrow('can not delete element to a NamedTuple');
  });

  test('tuple(dynamic)', () => {
    const coder = valueCoder({
      type: 'tuple',
      components: [
        { name: 'age', type: 'uint' },
        { name: 'name', type: 'string' },
      ],
    });
    expect(coder.type).toEqual('(uint256,string)');
    expect(coder.size).toEqual(2);
    expect(coder.dynamic).toEqual(true);
    expect(coder.names).toEqual(['age', 'name']);

    testEncodeAndDecode(coder, [JSBI.BigInt(15), 'abc'], '0x' +
      '000000000000000000000000000000000000000000000000000000000000000f' +
      '0000000000000000000000000000000000000000000000000000000000000040' +
      '0000000000000000000000000000000000000000000000000000000000000003' +
      '6162630000000000000000000000000000000000000000000000000000000000',
    );
  });

  test('tuple stream index error', () => {
    const coder = valueCoder({
      type: 'tuple',
      components: [
        { name: 'age', type: 'uint' },
        { name: 'name', type: 'string' },
      ],
    });

    const hex =
      '000000000000000000000000000000000000000000000000000000000000000f' +
      '000000000000000000000000000000000000000000000000000000000000000f' +
      '0000000000000000000000000000000000000000000000000000000000000003' +
      '6162630000000000000000000000000000000000000000000000000000000000';
    expect(() => coder.decode(new HexStream(hex))).toThrow('stream.index error');
  });

  test('tuple(tuple)', () => {
    const coder = valueCoder({
      type: 'tuple',
      components: [
        { name: 'age', type: 'uint' },
        {
          type: 'tuple',
          name: 'location',
          components: [
            { name: 'x', type: 'int' },
            { name: 'y', type: 'int' },
          ],
        },
      ],
    });
    expect(coder.type).toEqual('(uint256,(int256,int256))');
    expect(coder.size).toEqual(2);
    expect(coder.dynamic).toEqual(false);
    expect(coder.names).toEqual(['age', 'location']);

    testEncodeAndDecode(coder, [JSBI.BigInt(15), [JSBI.BigInt(-1500), JSBI.BigInt(900)]], '0x' +
      '000000000000000000000000000000000000000000000000000000000000000f' +
      'fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffa24' +
      '0000000000000000000000000000000000000000000000000000000000000384',
    );

    testEncode(coder, { location: { y: 900, x: -1500 }, age: 15 }, '0x' +
      '000000000000000000000000000000000000000000000000000000000000000f' +
      'fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffa24' +
      '0000000000000000000000000000000000000000000000000000000000000384',
    );

    const value = coder.decode(new HexStream(
      '000000000000000000000000000000000000000000000000000000000000000f' +
      'fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffa24' +
      '0000000000000000000000000000000000000000000000000000000000000384',
    ));
    expect(value.age).toEqual(value[0]);
    expect(value.location).toEqual(value[1]);
    expect(value.location.x).toEqual(value[1][0]);
    expect(value.location.y).toEqual(value[1][1]);
  });

  test('tuple(uint,uint32[],string,bytes10)', () => {
    const coder = valueCoder({
      type: 'tuple',
      components: [
        { type: 'uint' },
        { name: 'scores', type: 'uint32[]' },
        { name: 'name', type: 'string' },
        { name: 'data', type: 'bytes10' },
      ],
    });

    expect(coder.type).toEqual('(uint256,uint32[],string,bytes10)');
    expect(coder.size).toEqual(4);
    expect(coder.dynamic).toEqual(true);
    expect(coder.names).toEqual(['0', 'scores', 'name', 'data']);

    testEncodeAndDecode(
      coder,
      [JSBI.BigInt(0x123), [JSBI.BigInt(0x456), JSBI.BigInt(0x789)], 'Hello, world!', Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])],
      '0x' +
      '0000000000000000000000000000000000000000000000000000000000000123' +
      '0000000000000000000000000000000000000000000000000000000000000080' +
      '00000000000000000000000000000000000000000000000000000000000000e0' +
      '0001020304050607080900000000000000000000000000000000000000000000' +
      '0000000000000000000000000000000000000000000000000000000000000002' +
      '0000000000000000000000000000000000000000000000000000000000000456' +
      '0000000000000000000000000000000000000000000000000000000000000789' +
      '000000000000000000000000000000000000000000000000000000000000000d' +
      '48656c6c6f2c20776f726c642100000000000000000000000000000000000000',
    );
  });
});

test('array(tuple)', () => {
  const coder = valueCoder({
    type: 'tuple[]',
    components: [
      { name: 'age', type: 'uint' },
      { name: 'adult', type: 'bool' },
    ],
  });

  expect(coder.type).toEqual('(uint256,bool)[]');
  expect(coder.size).toEqual(undefined);
  expect(coder.dynamic).toEqual(true);

  testEncodeAndDecode(
    coder,
    [[JSBI.BigInt(16), false], [JSBI.BigInt(18), true]],
    '0x' +
    '0000000000000000000000000000000000000000000000000000000000000002' +
    '0000000000000000000000000000000000000000000000000000000000000010' +
    '0000000000000000000000000000000000000000000000000000000000000000' +
    '0000000000000000000000000000000000000000000000000000000000000012' +
    '0000000000000000000000000000000000000000000000000000000000000001',
  );
});
