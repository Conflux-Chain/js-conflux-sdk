const { Conflux, Transaction, format } = require('../src');
const { AccessListEntry } = require('../src/primitives/AccessList');
const rlp = require('../src/util/rlp');
const cfxFormat = require('../src/rpc/types/formatter');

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

    // Failed re-sign with wrong network must not corrupt cached _networkId
    expect(() => tx.sign(TEST_PK, 1)).toThrow(/belongs to network 8888/);
    expect(tx.serialize()).toBe(originalRaw);

    // Reconstructing with explicit networkId preserves serialize(), hash, and sign(pk) without networkId arg
    const rebuilt = new Transaction({ ...tx, networkId: 8888 });
    expect(rebuilt.serialize()).toBe(originalRaw);
    expect(rebuilt.hash).toBe(tx.hash);
    expect(() => rebuilt.sign(TEST_PK)).not.toThrow();
    expect(rebuilt.serialize()).toBe(originalRaw);
  });
});

describe('Conflux & Advanced & CFX RPC fixes', () => {
  test('conflux.estimateGasAndCollateralAdvance delegates to this.advanced and supports maxFeePerGas', async () => {
    const conflux = new Conflux({ networkId: 1 });
    conflux.cfx.estimateGasAndCollateral = async () => ({
      gasUsed: BigInt(21000),
      gasLimit: BigInt(21000),
      storageCollateralized: BigInt(0),
    });
    conflux.cfx.getBalance = async () => BigInt('1000000000000000000');
    let checkedGasPrice;
    conflux.cfx.checkBalanceAgainstTransaction = async (_from, _to, _gas, gasPrice) => {
      checkedGasPrice = gasPrice;
      return { isBalanceEnough: true, willPayTxFee: true, willPayCollateral: false };
    };

    const res = await conflux.estimateGasAndCollateralAdvance({
      from: TESTNET_USER,
      to: TESTNET_USER,
      maxFeePerGas: BigInt('5000000000'),
    });
    expect(checkedGasPrice).toBe(BigInt('5000000000'));
    expect(res.isBalanceEnough).toBe(true);
    expect(res.isBalanceEnoughForValueAndFee).toBe(true);
  });

  test('conflux.sendTransaction, cfx.populateTransaction, and cfx.sendTransaction validate chainId against expected chainId', async () => {
    const conflux = new Conflux({ networkId: 1, chainId: 1 });
    await expect(conflux.sendTransaction({
      from: TESTNET_USER,
      to: TESTNET_USER,
      chainId: 1029,
    })).rejects.toThrow(/chainId.*does not match/);

    // Buffer('1') is 0x31 = 49 in format.uInt, must not match expected chainId 1
    await expect(conflux.sendTransaction({
      from: TESTNET_USER,
      to: TESTNET_USER,
      chainId: Buffer.from('1'),
    })).rejects.toThrow(/chainId \(49\) does not match/);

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

    // Custom network where networkId !== chainId populated via updateNetworkId()
    const custom = new Conflux();
    custom.getStatus = jest.fn(async () => ({ networkId: 8888, chainId: 9999 }));
    await custom.updateNetworkId();
    custom.request = jest.fn(async () => '0xhash');
    const addr8888 = format.address(TESTNET_USER, 8888);
    await expect(custom.sendTransaction({
      from: addr8888,
      to: addr8888,
      chainId: 9999,
    })).resolves.toBe('0xhash');
    await expect(custom.sendTransaction({
      from: addr8888,
      to: addr8888,
      chainId: 8888,
    })).rejects.toThrow(/chainId.*does not match/);

    // Omitted chainId defaults to expectedChainId on node-signed sendTransaction
    await custom.sendTransaction({ from: addr8888, to: addr8888 });
    expect(custom.request).toHaveBeenLastCalledWith({
      method: 'cfx_sendTransaction',
      params: [expect.objectContaining({ chainId: '0x270f' })],
    });

    // Configured chainId mismatch during updateNetworkId rejects before mutating state
    const pinned = new Conflux({ networkId: 1, chainId: 1 });
    pinned.getStatus = jest.fn(async () => ({ networkId: 1029, chainId: 1029 }));
    await expect(pinned.updateNetworkId()).rejects.toThrow(/chainId.*does not match/);
    expect(pinned.networkId).toBe(1);
    expect(pinned.chainId).toBe(1);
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
  test('addTransaction clones txOption, binary data/addresses, AccessListEntry networkId, and byte storageKeys', () => {
    const conflux = new Conflux({ networkId: 1 });
    const batch = conflux.BatchRequest();
    const sharedData = Buffer.from([0x01, 0x02]);
    const toBuf = Buffer.alloc(20, 0x10);
    const keyBuf = Buffer.alloc(32, 0x11);
    const sharedKeys = [keyBuf];
    const entry = new AccessListEntry(format.address(TESTNET_USER, 1029), [Buffer.alloc(32, 0x22)]);
    const reusable = {
      from: TESTNET_USER,
      to: toBuf,
      value: 1,
      data: sharedData,
      accessList: [
        { address: toBuf, storageKeys: sharedKeys },
        entry,
      ],
    };
    batch.addTransaction(reusable);
    reusable.value = 2;
    sharedData[0] = 0xff;
    toBuf[0] = 0xfe;
    keyBuf[0] = 0xff;
    sharedKeys.push(`0x${'0'.repeat(63)}2`);
    batch.addTransaction(reusable);

    expect(batch.requests[0].params[0].value).toBe(1);
    expect(batch.requests[0].params[0].to).toBe(`0x${'10'.repeat(20)}`);
    expect(batch.requests[0].params[0].data).toBe('0x0102');
    expect(batch.requests[0].params[0].accessList[0].address).toBe(`0x${'10'.repeat(20)}`);
    expect(batch.requests[0].params[0].accessList[0].storageKeys).toEqual([`0x${'11'.repeat(32)}`]);
    expect(batch.requests[0].params[0].accessList[1]).toBeInstanceOf(AccessListEntry);
    expect(batch.requests[0].params[0].accessList[1].networkId).toBe(1029);
    expect(batch.requests[1].params[0].value).toBe(2);
    expect(batch.requests[1].params[0].to).toBe(`0xfe${'10'.repeat(19)}`);
    expect(batch.requests[1].params[0].data).toBe('0xff02');
    expect(batch.requests[1].params[0].accessList[0].storageKeys.length).toBe(2);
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
    const conflux = new Conflux({ networkId: 1, defaultGasPrice: BigInt(123456) });
    const gasPriceSpy = jest.fn(async () => BigInt(999999));
    conflux.cfx.gasPrice = gasPriceSpy;
    conflux.cfx.epochNumber = async () => BigInt(10);

    const batch = conflux.BatchRequest();
    batch.addTransaction({ from: TESTNET_USER, to: TESTNET_USER, type: 0 });
    await batch._prepareTxCommonInfo();

    expect(gasPriceSpy).not.toHaveBeenCalled();
    expect(batch.requests[0].params[0].gasPrice).toBe(BigInt(123456));
  });
});
