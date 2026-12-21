const lodash = require('lodash');
const { format } = require('../../src');
const { encode, decode } = require('../../src/util/rlp');

test('single zero byte', () => {
  const value = Buffer.from([0]);
  expect(format.hex(encode(value))).toEqual('0x00');
  expect(decode(encode(value))).toEqual(value);
});

test('number', () => {
  const value = format.hexBuffer(1);
  expect(format.hex(encode(value))).toEqual('0x01');
});

test('big endian', () => {
  const value = format.hexBuffer(1024);
  expect(format.hex(encode(value))).toEqual('0x820400');
});

test('empty buffer', () => {
  const value = Buffer.from('');
  expect(format.hex(encode(value))).toEqual('0x80');
});

test('short buffer', () => {
  const value = Buffer.from('dog');
  expect(format.hex(encode(value))).toEqual('0x83646f67');
});

test('long buffer', () => {
  const value = Buffer.from(lodash.range(1024).map(() => Buffer.from('')));
  expect(format.hex(encode(value).slice(0, 3))).toEqual('0xb90400');
});

test('empty array', () => {
  const value = [];
  expect(format.hex(encode(value))).toEqual('0xc0');
});

test('short array', () => {
  const value = [Buffer.from('cat'), Buffer.from([0]), Buffer.from('dog')];
  expect(format.hex(encode(value))).toEqual('0xc9836361740083646f67');
});

test('long array', () => {
  const value = lodash.range(1024).map(() => []);
  expect(format.hex(encode(value).slice(0, 3))).toEqual('0xf90400');
});

test('nested array', () => {
  const value = [[], [[]], [[], [[]]]];
  expect(format.hex(encode(value))).toEqual('0xc7c0c1c0c3c0c1c0');
});
