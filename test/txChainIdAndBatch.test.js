const { Conflux, Transaction, format } = require('../src');
const { AccessListEntry } = require('../src/primitives/AccessList');

const TEST_PK = '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TESTNET_USER = 'cfxtest:aak2rra2njvd77ezwjvx04kkds9fzagfe6d5r8e957';

describe('Conflux & CFX chainId validation', () => {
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
    // and blocks subsequent sends against that mismatched provider/URL
    const pinned = new Conflux({ networkId: 1, chainId: 1 });
    pinned.getStatus = jest.fn(async () => ({ networkId: 1029, chainId: 1029 }));
    pinned.request = jest.fn(async () => '0xhash');
    await expect(pinned.updateNetworkId()).rejects.toThrow(/chainId.*does not match/);
    expect(pinned.networkId).toBe(1);
    expect(pinned.chainId).toBe(1);
    await expect(pinned.sendTransaction({
      from: TESTNET_USER,
      to: TESTNET_USER,
    }, 'password')).rejects.toThrow(/chainId.*does not match/);
    expect(pinned.request).not.toHaveBeenCalled();

    // populateTransaction returns a populated snapshot unaffected by caller mutating options mid-flight
    const popConflux = new Conflux({ networkId: 1, chainId: 1 });
    const liveOptions = { from: TESTNET_USER, to: TESTNET_USER, value: 1, gasPrice: 1 };
    popConflux.advanced.getNextUsableNonce = async () => {
      liveOptions.data = '0xdeadbeef';
      return BigInt(1);
    };
    popConflux.cfx.epochNumber = async () => BigInt(10);
    popConflux.cfx.getBlockByEpochNumber = async () => ({ baseFeePerGas: null });
    popConflux.cfx.estimateGasAndCollateral = async () => ({
      gasLimit: BigInt(21000),
      storageCollateralized: BigInt(0),
    });
    const populated = await popConflux.cfx.populateTransaction(liveOptions);
    expect(populated.data).toBeUndefined();
    expect(populated.gas).toBe(21000);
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
    const mutableValue = { n: 100, toString() { return String(this.n); } };
    const reusable = {
      from: TESTNET_USER,
      to: toBuf,
      value: mutableValue,
      data: sharedData,
      accessList: [
        { address: toBuf, storageKeys: sharedKeys },
        entry,
      ],
    };
    batch.addTransaction(reusable);
    mutableValue.n = 999;
    reusable.value = 2;
    sharedData[0] = 0xff;
    toBuf[0] = 0xfe;
    keyBuf[0] = 0xff;
    sharedKeys.push(`0x${'0'.repeat(63)}2`);
    batch.addTransaction(reusable);

    expect(batch.requests[0].params[0].value).toBe('100');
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

  test('execute aborts if wallet signing eligibility changes mid-flight and snapshots non-tx requests', async () => {
    const conflux = new Conflux({ networkId: 1, chainId: 1 });
    const account = conflux.wallet.addPrivateKey(TEST_PK);
    conflux.cfx.epochNumber = async () => {
      conflux.wallet.delete(account.address);
      return BigInt(10);
    };
    conflux.cfx.gasPrice = async () => BigInt(1);
    conflux.cfx.getNextNonce = async () => BigInt(0);
    conflux.provider.batch = jest.fn(async () => ['0xhash']);

    const batch = conflux.BatchRequest();
    batch.addTransaction({ from: account.address, to: TESTNET_USER, gas: 21000, storageLimit: 0, gasPrice: 1 });
    await expect(batch.execute()).rejects.toThrow(/removed from wallet during batch execute/);
    expect(conflux.provider.batch).not.toHaveBeenCalled();

    // Non-tx request mutation (including nested params like cfx_getLogs topics) during execute()
    // must not alter the submitted method/params
    const conflux2 = new Conflux({ networkId: 1, chainId: 1 });
    const logFilter = { topics: ['0x1'] };
    const readReq = { method: 'cfx_getLogs', params: [logFilter] };
    conflux2.cfx.epochNumber = async () => {
      readReq.method = 'cfx_sendRawTransaction';
      logFilter.topics.push('0x2');
      readReq.params[0] = '0xbad';
      return BigInt(10);
    };
    conflux2.cfx.gasPrice = async () => BigInt(1);
    const seenBatch = [];
    conflux2.provider.batch = async reqs => {
      seenBatch.push(...reqs);
      return [[], '0xtxhash'];
    };
    const batch2 = conflux2.BatchRequest();
    batch2.add({ request: readReq, decoder: x => x });
    batch2.addTransaction({ from: TESTNET_USER, to: TESTNET_USER, gas: 21000, storageLimit: 0, gasPrice: 1 });
    await batch2.execute();
    expect(seenBatch[0].method).toBe('cfx_getLogs');
    expect(seenBatch[0].params).toEqual([{ topics: ['0x1'] }]);
  });
});
