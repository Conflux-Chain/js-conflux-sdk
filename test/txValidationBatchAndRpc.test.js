const { Conflux, Transaction, format } = require('../src');
const rlp = require('../src/util/rlp');
const cfxFormat = require('../src/rpc/types/formatter');

const TEST_PK = '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TESTNET_USER = 'cfxtest:aak2rra2njvd77ezwjvx04kkds9fzagfe6d5r8e957';
const MAINNET_USER = format.address(TESTNET_USER, 1029);

describe('Transaction signing, encoding, and RLP validation', () => {
  test('encode checks tx address networkId against chainId', () => {
    const tx = new Transaction({
      nonce: 0,
      gasPrice: 1,
      gas: 21000,
      to: TESTNET_USER,
      value: 0,
      storageLimit: 0,
      epochHeight: 1,
      chainId: 1029,
    });
    expect(() => tx.encode(false)).toThrow(/belongs to network 1/);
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
    expect(() => legacyWith1559.encode(false)).toThrow(/Legacy transaction cannot specify maxFeePerGas/);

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
    expect(() => eip1559WithGasPrice.encode(false)).toThrow(/EIP-1559 transaction cannot specify gasPrice/);
  });

  test('decodeLegacy rejects extra RLP fields and non-canonical integer encodings', () => {
    // Extra outer element
    const badOuter = rlp.encode([
      [Buffer.alloc(0), Buffer.from([1]), Buffer.from([0x52, 0x08]), Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0), Buffer.from([1]), Buffer.from([1]), Buffer.alloc(0)],
      Buffer.alloc(0),
      Buffer.from([1]),
      Buffer.from([1]),
      Buffer.from([99]),
    ]);
    expect(() => Transaction.decodeLegacy(badOuter)).toThrow(/4-element outer list/);

    // Extra inner element (10 instead of 9)
    const badInner = rlp.encode([
      [Buffer.alloc(0), Buffer.from([1]), Buffer.from([0x52, 0x08]), Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0), Buffer.from([1]), Buffer.from([1]), Buffer.alloc(0), Buffer.alloc(0)],
      Buffer.alloc(0),
      Buffer.from([1]),
      Buffer.from([1]),
    ]);
    expect(() => Transaction.decodeLegacy(badInner)).toThrow(/expected 9 fields/);

    // Non-canonical zero (0x00 instead of empty buffer) for nonce
    const nonCanonical = rlp.encode([
      [Buffer.from([0]), Buffer.from([1]), Buffer.from([0x52, 0x08]), Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0), Buffer.from([1]), Buffer.from([1]), Buffer.alloc(0)],
      Buffer.alloc(0),
      Buffer.from([1]),
      Buffer.from([1]),
    ]);
    expect(() => Transaction.decodeLegacy(nonCanonical)).toThrow(/Non-canonical RLP integer encoding/);
  });
});

describe('Conflux & Advanced & CFX RPC fixes', () => {
  test('conflux.estimateGasAndCollateralAdvance delegates to this.advanced and supports maxFeePerGas', async () => {
    const conflux = new Conflux({ networkId: 1 });
    conflux.cfx.estimateGasAndCollateral = async () => ({
      gasUsed: 21000n,
      gasLimit: 21000n,
      storageCollateralized: 0n,
    });
    conflux.cfx.getBalance = async () => 1000000000000000000n;
    let checkedGasPrice;
    conflux.cfx.checkBalanceAgainstTransaction = async (_from, _to, _gas, gasPrice) => {
      checkedGasPrice = gasPrice;
      return { isBalanceEnough: true, willPayTxFee: true, willPayCollateral: false };
    };

    const res = await conflux.estimateGasAndCollateralAdvance({
      from: TESTNET_USER,
      to: TESTNET_USER,
      maxFeePerGas: 5000000000n,
    });
    expect(checkedGasPrice).toBe(5000000000n);
    expect(res.isBalanceEnough).toBe(true);
    expect(res.isBalanceEnoughForValueAndFee).toBe(true);
  });

  test('cfx.populateTransaction and sendTransaction reject mismatched chainId vs conflux.networkId', async () => {
    const conflux = new Conflux({ networkId: 1 });
    await expect(conflux.cfx.populateTransaction({
      from: TESTNET_USER,
      to: TESTNET_USER,
      chainId: 1029,
    })).rejects.toThrow(/chainId.*does not match/);

    await expect(conflux.cfx.sendTransaction({
      from: TESTNET_USER,
      to: TESTNET_USER,
      chainId: 1029,
    })).rejects.toThrow(/chainId.*does not match/);
  });

  test('getLogs formatter preserves fromBlock and toBlock', () => {
    const formatted = cfxFormat.getLogs({
      fromBlock: 10,
      toBlock: 20,
      fromEpoch: 'earliest',
      toEpoch: 'latest_state',
    });
    expect(formatted.fromBlock).toBe('0xa');
    expect(formatted.toBlock).toBe('0x14');

    const adv = cfxFormat.getLogsAdvance(1)({
      fromBlock: 100,
      toBlock: 200,
    });
    expect(adv.fromBlock).toBe('0x64');
    expect(adv.toBlock).toBe('0xc8');
  });
});

describe('BatchRequester fixes', () => {
  test('addTransaction clones txOption so reusing a mutable object does not corrupt earlier items', () => {
    const conflux = new Conflux({ networkId: 1 });
    const batch = conflux.BatchRequest();
    const reusable = { from: TESTNET_USER, to: TESTNET_USER, value: 1 };
    batch.addTransaction(reusable);
    reusable.value = 2;
    batch.addTransaction(reusable);

    expect(batch.requests[0].params[0].value).toBe(1);
    expect(batch.requests[1].params[0].value).toBe(2);
  });

  test('execute catches per-item decoder errors without losing already-sent tx hashes', async () => {
    const conflux = new Conflux({ networkId: 1 });
    const signedRaw = new Transaction({
      nonce: 0,
      gasPrice: 1,
      gas: 21000,
      to: TESTNET_USER,
      value: 0,
      storageLimit: 0,
      epochHeight: 1,
      chainId: 1,
    }).sign(TEST_PK, 1).serialize();
    const batch = conflux.BatchRequest();
    batch.add({ request: { method: 'cfx_sendRawTransaction', params: [signedRaw] }, decoder: x => x });
    batch.add({
      request: { method: 'cfx_getBalance', params: [TESTNET_USER] },
      decoder: () => { throw new Error('decoder boom'); },
    });
    conflux.provider.batch = async () => ['0xtxhash', 'bad-balance'];

    const results = await batch.execute();
    expect(results[0]).toBe('0xtxhash');
    expect(results[1]).toBeInstanceOf(Error);
    expect(results[1].message).toBe('decoder boom');
  });

  test('_prepareTxCommonInfo respects conflux.defaultGasPrice for legacy transactions', async () => {
    const conflux = new Conflux({ networkId: 1, defaultGasPrice: 123456n });
    const gasPriceSpy = jest.fn(async () => 999999n);
    conflux.cfx.gasPrice = gasPriceSpy;
    conflux.cfx.epochNumber = async () => 10n;

    const batch = conflux.BatchRequest();
    batch.addTransaction({ from: TESTNET_USER, to: TESTNET_USER, type: 0 });
    await batch._prepareTxCommonInfo();

    expect(gasPriceSpy).not.toHaveBeenCalled();
    expect(batch.requests[0].params[0].gasPrice).toBe(123456n);
  });
});
