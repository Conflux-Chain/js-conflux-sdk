const { Transaction, format } = require('../src');
const rlp = require('../src/util/rlp');

const TEST_PK = '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TESTNET_USER = 'cfxtest:aak2rra2njvd77ezwjvx04kkds9fzagfe6d5r8e957';

describe('Transaction signing, encoding, and RLP validation', () => {
  test('encode validates address networkId when supplied or stored, and allows custom-network external encode', () => {
    const tx = new Transaction({
      nonce: 0,
      gasPrice: 1,
      gas: 21000,
      to: TESTNET_USER,
      value: 0,
      storageLimit: 0,
      epochHeight: 1,
      chainId: 1029,
      networkId: 1029,
    });
    expect(() => tx.encode(false)).toThrow(/belongs to network 1/);

    // Custom network where networkId (8888) !== chainId (9999) without networkId metadata
    const customTx = new Transaction({
      nonce: 0,
      gasPrice: 1,
      gas: 21000,
      from: format.address(TESTNET_USER, 8888),
      to: format.address(TESTNET_USER, 8888),
      value: 0,
      storageLimit: 0,
      epochHeight: 1,
      chainId: 9999,
    });
    expect(() => customTx.encode(false)).not.toThrow();
    expect(() => customTx.encode(false, 1029)).toThrow(/belongs to network 8888/);
  });

  test('encode rejects conflicting fee fields and legacy accessList', () => {
    const legacyWith1559 = new Transaction({
      type: 0,
      nonce: 0,
      gasPrice: 1,
      maxFeePerGas: 2,
      gas: 21000,
      to: TESTNET_USER,
      value: 0,
      storageLimit: 0,
      epochHeight: 1,
      chainId: 1,
    });
    expect(() => legacyWith1559.encode(false)).toThrow(/gasPrice.*should not be set with/);

    const legacyWithAccessList = new Transaction({
      type: 0,
      nonce: 0,
      gasPrice: 1,
      gas: 21000,
      to: TESTNET_USER,
      value: 0,
      storageLimit: 0,
      epochHeight: 1,
      chainId: 1,
      accessList: [],
    });
    expect(() => legacyWithAccessList.encode(false)).toThrow(/Legacy transaction cannot specify accessList/);

    const eip1559WithGasPrice = new Transaction({
      type: 2,
      nonce: 0,
      gasPrice: 1,
      maxFeePerGas: 2,
      maxPriorityFeePerGas: 1,
      gas: 21000,
      to: TESTNET_USER,
      value: 0,
      storageLimit: 0,
      epochHeight: 1,
      chainId: 1,
    });
    expect(() => eip1559WithGasPrice.encode(false)).toThrow(/gasPrice.*should not be set with/);

    const eip1559InvertedCaps = new Transaction({
      type: 2,
      nonce: 0,
      maxFeePerGas: 1,
      maxPriorityFeePerGas: 2,
      gas: 21000,
      to: TESTNET_USER,
      value: 0,
      storageLimit: 0,
      epochHeight: 1,
      chainId: 1,
    });
    expect(() => eip1559InvertedCaps.encode(false)).toThrow(/maxFeePerGas.*less than.*maxPriorityFeePerGas/);
  });

  test('decodeLegacy rejects extra RLP fields and non-canonical integer encodings', () => {
    const badOuter = rlp.encode([
      [Buffer.alloc(0), Buffer.from([1]), Buffer.from([0x52, 0x08]), Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0), Buffer.from([1]), Buffer.from([1]), Buffer.alloc(0)],
      Buffer.alloc(0),
      Buffer.from([1]),
      Buffer.from([1]),
      Buffer.from([99]),
    ]);
    expect(() => Transaction.decodeLegacy(badOuter)).toThrow(/4-element outer list/);

    const badInner = rlp.encode([
      [Buffer.alloc(0), Buffer.from([1]), Buffer.from([0x52, 0x08]), Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0), Buffer.from([1]), Buffer.from([1]), Buffer.alloc(0), Buffer.alloc(0)],
      Buffer.alloc(0),
      Buffer.from([1]),
      Buffer.from([1]),
    ]);
    expect(() => Transaction.decodeLegacy(badInner)).toThrow(/expected 9 fields/);

    const nonCanonical = rlp.encode([
      [Buffer.from([0]), Buffer.from([1]), Buffer.from([0x52, 0x08]), Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0), Buffer.from([1]), Buffer.from([1]), Buffer.alloc(0)],
      Buffer.alloc(0),
      Buffer.from([1]),
      Buffer.from([1]),
    ]);
    expect(() => Transaction.decodeLegacy(nonCanonical)).toThrow(/Non-canonical RLP integer encoding/);
  });

  test('decode2930 rejects malformed accessList entries and failed re-sign preserves cached networkId', () => {
    const badAccessList = rlp.encode([
      [Buffer.alloc(0), Buffer.from([1]), Buffer.from([0x52, 0x08]), Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0), Buffer.from([1]), Buffer.from([1]), Buffer.alloc(0), [[Buffer.alloc(20)]]],
      Buffer.alloc(0),
      Buffer.from([1]),
      Buffer.from([1]),
    ]);
    expect(() => Transaction.decode2930(badAccessList)).toThrow(/Invalid RLP accessList entry/);

    const tx = new Transaction({
      nonce: 0,
      gasPrice: 1,
      gas: 21000,
      to: format.address(TESTNET_USER, 8888),
      value: 0,
      storageLimit: 0,
      epochHeight: 1,
      chainId: 9999,
    });
    tx.sign(TEST_PK, 8888);
    const originalRaw = tx.serialize();

    expect(() => tx.sign(TEST_PK, 1)).toThrow(/belongs to network 8888/);
    expect(tx.serialize()).toBe(originalRaw);

    const rebuilt = new Transaction({ ...tx, networkId: 8888 });
    expect(rebuilt.serialize()).toBe(originalRaw);
    expect(rebuilt.hash).toBe(tx.hash);
    expect(() => rebuilt.sign(TEST_PK)).not.toThrow();
    expect(rebuilt.serialize()).toBe(originalRaw);
  });
});
