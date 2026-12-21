const { Conflux, Transaction, CONST, format } = require('../src');
const cfxFormat = require('../src/rpc/types/formatter');
const BatchRequester = require('../src/rpc/BatchRequester');
const BaseProvider = require('../src/provider/BaseProvider');
const RPCError = require('../src/provider/RPCError');
const { spyBatch } = require('./index');

const conflux = new Conflux({
  url: 'http://localhost:12537',
  // url: 'https://test.confluxrpc.com',
  networkId: 1,
});
const account = conflux.wallet.addPrivateKey('0x7d2fb0bafa614aa26c1776b7dc2f79e1d0598aeaf57c6e526c35e9e427ac823f');
const targetAddress = 'cfxtest:aasm4c231py7j34fghntcfkdt2nm9xv1tu6jd3r1s7';

/* test('Populate tx', async () => {
  async function populate() {
    const tx = await conflux.cfx.populateTransaction({
      from: account.address,
      to: targetAddress,
      value: 1,
    });
    return tx;
  }

  await expect(populate()).resolves.toEqual({
    from: account.address,
  });
}); */

test('RPC methods request builder', async () => {
  /**
   * RPC method request template
    expect(conflux.cfx.epochNumber.request()).toEqual({
      request: {
        method: '',
        params: [],
      },
      decoder: format.any,
    });
  */
  expect(conflux.cfx.getStatus.request()).toEqual({
    request: {
      method: 'cfx_getStatus',
      params: [],
    },
    decoder: cfxFormat.status,
  });

  expect(conflux.cfx.getBalance.request(format.hexAddress(account.address))).toEqual({
    request: {
      method: 'cfx_getBalance',
      params: [account.address],
    },
    decoder: format.bigUInt,
  });

  expect(conflux.cfx.getBalance.request(account.address)).toEqual({
    request: {
      method: 'cfx_getBalance',
      params: [account.address],
    },
    decoder: format.bigUInt,
  });

  expect(conflux.cfx.epochNumber.request()).toEqual({
    request: {
      method: 'cfx_epochNumber',
      params: [],
    },
    decoder: format.uInt,
  });

  expect(conflux.cfx.epochNumber.request('latest_state')).toEqual({
    request: {
      method: 'cfx_epochNumber',
      params: ['latest_state'],
    },
    decoder: format.uInt,
  });

  // With a configured networkId the request is formatted immediately
  const callOptions = { from: account.address, to: targetAddress, value: 1 };
  const callRequest = conflux.cfx.call.request(callOptions);
  expect(callRequest).toEqual({
    request: {
      method: 'cfx_call',
      params: [{
        from: account.address,
        to: targetAddress,
        value: '0x1',
      }, undefined],
    },
  });

  // Without a configured networkId the addresses are formatted by the batch, after the RPC network is resolved.
  // The deferred metadata lives on the request object, so it survives destructuring into `{ request, decoder }`.
  const unconfigured = new Conflux({ url: 'http://localhost:12537' });
  jest.spyOn(unconfigured.cfx, 'getStatus').mockResolvedValue({ chainId: 1, networkId: 1, latestCheckpoint: 0, latestConfirmed: 0, latestState: 0, latestFinalized: 0, epochNumber: 1, blockNumber: 1, pendingTxNumber: 0, bestHash: `0x${'0'.repeat(64)}` });
  const sendBatch = spyBatch(unconfigured, ['0x']);
  const deferredOptions = { to: targetAddress, data: '0x01', value: BigInt(1) };
  const { request, decoder } = unconfigured.cfx.call.request(deferredOptions);
  expect(request.params[0]).toEqual({ to: targetAddress, data: '0x01', value: '0x1' });
  expect(request.params[0]).not.toBe(deferredOptions);
  expect(() => JSON.stringify(request)).not.toThrow();
  deferredOptions.data = '0x02';

  const batch = new BatchRequester(unconfigured);
  batch.add({ request, decoder });
  await batch.execute();
  expect(sendBatch.mock.calls[0][0][0].params[0]).toEqual({
    to: targetAddress,
    data: '0x01',
    value: '0x1',
  });
});

test('BatchRequester preserves explicit nonce 0', async () => {
  const batch = new BatchRequester(conflux);
  const spy = jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(5));

  batch.addTransaction({
    from: account.address,
    to: targetAddress,
    value: 1,
    nonce: 0,
  });
  batch.addTransaction({
    from: account.address,
    to: targetAddress,
    value: 2,
    nonce: 0,
  });
  batch.addTransaction({
    from: account.address,
    to: targetAddress,
    value: 3,
  });

  await batch._prepareTxNonce();

  expect(batch.requests[0].params[0].nonce).toEqual(0);
  expect(batch.requests[1].params[0].nonce).toEqual(BigInt(5));
  expect(batch.requests[2].params[0].nonce).toEqual(BigInt(6));
  expect(spy).toHaveBeenCalledTimes(1);

  spy.mockRestore();
});

test('BatchRequester preserves explicit BigInt nonce 0n', async () => {
  const batch = new BatchRequester(conflux);
  const spy = jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(3));

  batch.addTransaction({
    from: account.address,
    to: targetAddress,
    value: 1,
    nonce: BigInt(0),
  });

  await batch._prepareTxNonce();

  expect(batch.requests[0].params[0].nonce).toEqual(BigInt(0));
  expect(spy).not.toHaveBeenCalled();

  spy.mockRestore();
});

test('BatchRequester normalizes address formats when assigning nonces', async () => {
  const batch = new BatchRequester(conflux);
  const spy = jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(10));
  const hexFrom = format.hexAddress(account.address);

  batch.addTransaction({
    from: account.address,
    to: targetAddress,
    value: 1,
  });
  batch.addTransaction({
    from: hexFrom,
    to: targetAddress,
    value: 2,
  });
  batch.addTransaction({
    from: account.address.toUpperCase(),
    to: targetAddress,
    value: 3,
  });

  await batch._prepareTxNonce();

  expect(batch.requests[0].params[0].nonce).toEqual(BigInt(10));
  expect(batch.requests[1].params[0].nonce).toEqual(BigInt(11));
  expect(batch.requests[2].params[0].nonce).toEqual(BigInt(12));
  expect(spy).toHaveBeenCalledTimes(1);

  spy.mockRestore();
});

test('BatchRequester preserves explicit gas and storageLimit including 0', async () => {
  const batch = new BatchRequester(conflux);
  const spy = jest.spyOn(conflux.cfx, 'estimateGasAndCollateral').mockResolvedValue({
    gasLimit: BigInt(21000),
    storageCollateralized: BigInt(64),
  });

  batch.addTransaction({
    from: account.address,
    to: targetAddress,
    value: 1,
    gas: 50000,
    storageLimit: 0,
  });
  batch.addTransaction({
    from: account.address,
    to: targetAddress,
    value: 2,
    gas: 30000,
  });
  batch.addTransaction({
    from: account.address,
    to: targetAddress,
    value: 3,
    storageLimit: 0,
  });

  await batch._prepareGasAndStorage();

  expect(batch.requests[0].params[0].gas).toEqual(50000);
  expect(batch.requests[0].params[0].storageLimit).toEqual(0);
  expect(batch.requests[1].params[0].gas).toEqual(30000);
  expect(batch.requests[1].params[0].storageLimit).toEqual(BigInt(64));
  expect(batch.requests[2].params[0].gas).toEqual(BigInt(21000));
  expect(batch.requests[2].params[0].storageLimit).toEqual(0);
  expect(spy).toHaveBeenCalledTimes(2);

  spy.mockRestore();
});

test('BatchRequester omits null gas and storageLimit when estimating', async () => {
  const batch = new BatchRequester(conflux);
  const requestSpy = jest.spyOn(conflux, 'request').mockResolvedValue({
    gasUsed: '0x5208',
    gasLimit: '0x5208',
    storageCollateralized: '0x40',
  });

  batch.addTransaction({
    from: account.address,
    to: targetAddress,
    value: 1,
    gas: null,
    storageLimit: 0,
  });
  batch.addTransaction({
    from: account.address,
    to: targetAddress,
    value: 2,
    gas: 30000,
    storageLimit: null,
  });
  batch.addTransaction({
    from: account.address,
    to: targetAddress,
    value: 3,
    gas: null,
    storageLimit: null,
  });

  await batch._prepareGasAndStorage();

  expect(requestSpy).toHaveBeenCalledTimes(3);
  expect(requestSpy.mock.calls[0][0].params[0]).not.toHaveProperty('gas');
  expect(requestSpy.mock.calls[0][0].params[0].storageLimit).toEqual('0x0');
  expect(requestSpy.mock.calls[1][0].params[0].gas).toEqual('0x7530');
  expect(requestSpy.mock.calls[1][0].params[0]).not.toHaveProperty('storageLimit');
  expect(requestSpy.mock.calls[2][0].params[0]).not.toHaveProperty('gas');
  expect(requestSpy.mock.calls[2][0].params[0]).not.toHaveProperty('storageLimit');

  expect(batch.requests[0].params[0].gas).toEqual(BigInt(0x5208));
  expect(batch.requests[0].params[0].storageLimit).toEqual(0);
  expect(batch.requests[1].params[0].gas).toEqual(30000);
  expect(batch.requests[1].params[0].storageLimit).toEqual(BigInt(0x40));
  expect(batch.requests[2].params[0].gas).toEqual(BigInt(0x5208));
  expect(batch.requests[2].params[0].storageLimit).toEqual(BigInt(0x40));

  requestSpy.mockRestore();
});

describe('BatchRequester EIP-1559 fee handling', () => {
  const BASE_FEE = BigInt('20000000000'); // 20 GDrip
  const PRIORITY_FEE = BigInt('1000000000'); // 1 GDrip
  const NETWORK_GAS_PRICE = BigInt('50000000000'); // 50 GDrip
  const STORAGE_KEY = '0x0000000000000000000000000000000000000000000000000000000000000001';

  function createMockBatchConflux() {
    const mockConflux = new Conflux({
      url: 'http://localhost:12537',
      networkId: 1,
    });
    const mockAccount = mockConflux.wallet.addPrivateKey('0x7d2fb0bafa614aa26c1776b7dc2f79e1d0598aeaf57c6e526c35e9e427ac823f');
    jest.spyOn(mockConflux.cfx, 'epochNumber').mockResolvedValue(100);
    jest.spyOn(mockConflux.cfx, 'gasPrice').mockResolvedValue(NETWORK_GAS_PRICE);
    jest.spyOn(mockConflux.cfx, 'maxPriorityFeePerGas').mockResolvedValue(PRIORITY_FEE);
    jest.spyOn(mockConflux.cfx, 'getBlockByEpochNumber').mockResolvedValue({
      baseFeePerGas: BASE_FEE,
    });
    jest.spyOn(mockConflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(0));
    jest.spyOn(mockConflux.cfx, 'estimateGasAndCollateral').mockResolvedValue({
      gasLimit: BigInt(21000),
      storageCollateralized: BigInt(0),
    });
    const batchSpy = jest.spyOn(mockConflux.provider, 'batch').mockImplementation(
      async reqs => reqs.map((_, i) => `0x${String(i + 1).padStart(64, '0')}`),
    );
    return { mockConflux, mockAccount, batchSpy };
  }

  test('signs as EIP-1559 when only maxFeePerGas is set', async () => {
    const { mockConflux, mockAccount, batchSpy } = createMockBatchConflux();
    const batch = new BatchRequester(mockConflux);
    const maxFeePerGas = BigInt('5000000000');

    batch.addTransaction({
      from: mockAccount.address,
      to: targetAddress,
      value: 1,
      maxFeePerGas,
    });

    await batch.execute();

    const sentReq = batchSpy.mock.calls[0][0][0];
    expect(sentReq.method).toEqual('cfx_sendRawTransaction');
    const decoded = Transaction.decodeRaw(sentReq.params[0]);
    expect(decoded.type).toEqual(CONST.TRANSACTION_TYPE_EIP1559);
    expect(decoded.maxFeePerGas).toEqual(maxFeePerGas);
    expect(decoded.maxPriorityFeePerGas).toEqual(PRIORITY_FEE);
    expect(decoded.gasPrice).toBeUndefined();
    expect(mockConflux.cfx.gasPrice).not.toHaveBeenCalled();
  });

  test('signs as EIP-1559 when only maxPriorityFeePerGas is set', async () => {
    const { mockConflux, mockAccount, batchSpy } = createMockBatchConflux();
    const batch = new BatchRequester(mockConflux);
    const maxPriorityFeePerGas = BigInt('2000000000');

    batch.addTransaction({
      from: mockAccount.address,
      to: targetAddress,
      value: 1,
      maxPriorityFeePerGas,
    });

    await batch.execute();

    const sentReq = batchSpy.mock.calls[0][0][0];
    const decoded = Transaction.decodeRaw(sentReq.params[0]);
    expect(decoded.type).toEqual(CONST.TRANSACTION_TYPE_EIP1559);
    expect(decoded.maxPriorityFeePerGas).toEqual(maxPriorityFeePerGas);
    expect(decoded.maxFeePerGas).toEqual(maxPriorityFeePerGas + BASE_FEE * BigInt(2));
    expect(decoded.gasPrice).toBeUndefined();
    expect(mockConflux.cfx.gasPrice).not.toHaveBeenCalled();
  });

  test('signs as EIP-1559 when accessList and maxFeePerGas are set', async () => {
    const { mockConflux, mockAccount, batchSpy } = createMockBatchConflux();
    const batch = new BatchRequester(mockConflux);
    const maxFeePerGas = BigInt('6000000000');

    batch.addTransaction({
      from: mockAccount.address,
      to: targetAddress,
      value: 1,
      accessList: [{ address: targetAddress, storageKeys: [STORAGE_KEY] }],
      maxFeePerGas,
    });

    await batch.execute();

    const sentReq = batchSpy.mock.calls[0][0][0];
    const decoded = Transaction.decodeRaw(sentReq.params[0]);
    expect(decoded.type).toEqual(CONST.TRANSACTION_TYPE_EIP1559);
    expect(decoded.maxFeePerGas).toEqual(maxFeePerGas);
    expect(decoded.maxPriorityFeePerGas).toEqual(PRIORITY_FEE);
    expect(decoded.gasPrice).toBeUndefined();
  });

  test('signs as EIP-1559 when type: 2 and maxFeePerGas are set', async () => {
    const { mockConflux, mockAccount, batchSpy } = createMockBatchConflux();
    const batch = new BatchRequester(mockConflux);
    const maxFeePerGas = BigInt('7000000000');

    batch.addTransaction({
      from: mockAccount.address,
      to: targetAddress,
      value: 1,
      type: 2,
      maxFeePerGas,
    });

    await batch.execute();

    const sentReq = batchSpy.mock.calls[0][0][0];
    const decoded = Transaction.decodeRaw(sentReq.params[0]);
    expect(decoded.type).toEqual(CONST.TRANSACTION_TYPE_EIP1559);
    expect(decoded.maxFeePerGas).toEqual(maxFeePerGas);
    expect(decoded.maxPriorityFeePerGas).toEqual(PRIORITY_FEE);
    expect(decoded.gasPrice).toBeUndefined();
  });

  test('signs as EIP-1559 when both maxFeePerGas and maxPriorityFeePerGas are set', async () => {
    const { mockConflux, mockAccount, batchSpy } = createMockBatchConflux();
    const batch = new BatchRequester(mockConflux);
    const maxFeePerGas = BigInt('8000000000');
    const maxPriorityFeePerGas = BigInt('1500000000');

    batch.addTransaction({
      from: mockAccount.address,
      to: targetAddress,
      value: 1,
      maxFeePerGas,
      maxPriorityFeePerGas,
    });

    await batch.execute();

    const sentReq = batchSpy.mock.calls[0][0][0];
    const decoded = Transaction.decodeRaw(sentReq.params[0]);
    expect(decoded.type).toEqual(CONST.TRANSACTION_TYPE_EIP1559);
    expect(decoded.maxFeePerGas).toEqual(maxFeePerGas);
    expect(decoded.maxPriorityFeePerGas).toEqual(maxPriorityFeePerGas);
    expect(decoded.gasPrice).toBeUndefined();
    expect(mockConflux.cfx.gasPrice).not.toHaveBeenCalled();
    expect(mockConflux.cfx.maxPriorityFeePerGas).not.toHaveBeenCalled();
    expect(mockConflux.cfx.getBlockByEpochNumber).not.toHaveBeenCalled();
  });

  test('rejects gasPrice combined with EIP-1559 fields or type 2', async () => {
    const { mockConflux, mockAccount } = createMockBatchConflux();

    for (const tx of [
      { from: mockAccount.address, to: targetAddress, value: 1, gasPrice: 1e9, maxFeePerGas: 2e9 },
      { from: mockAccount.address, to: targetAddress, value: 1, gasPrice: 1e9, maxPriorityFeePerGas: 1e9 },
      { from: mockAccount.address, to: targetAddress, value: 1, type: 2, gasPrice: 1e9 },
    ]) {
      const batch = new BatchRequester(mockConflux);
      batch.addTransaction(tx);
      await expect(batch.execute()).rejects.toThrow('`gasPrice`');
    }
  });

  test('keeps legacy behavior when no fee fields are set', async () => {
    const { mockConflux, mockAccount, batchSpy } = createMockBatchConflux();
    const batch = new BatchRequester(mockConflux);

    batch.addTransaction({
      from: mockAccount.address,
      to: targetAddress,
      value: 1,
    });

    await batch.execute();

    const sentReq = batchSpy.mock.calls[0][0][0];
    const decoded = Transaction.decodeRaw(sentReq.params[0]);
    expect(decoded.type).toEqual(CONST.TRANSACTION_TYPE_LEGACY);
    expect(decoded.gasPrice).toEqual(NETWORK_GAS_PRICE);
  });

  test('throws when getBlockByEpochNumber returns null', async () => {
    const { mockConflux, mockAccount } = createMockBatchConflux();
    mockConflux.cfx.getBlockByEpochNumber.mockResolvedValue(null);
    const batch = new BatchRequester(mockConflux);

    batch.addTransaction({
      from: mockAccount.address,
      to: targetAddress,
      value: 1,
      epochHeight: 205,
      maxPriorityFeePerGas: BigInt('1000000000'),
    });

    await expect(batch.execute()).rejects.toThrow('Block not found for epoch 205');
  });

  test('rejects explicit non-1559 type combined with maxFeePerGas or maxPriorityFeePerGas', async () => {
    const { mockConflux, mockAccount } = createMockBatchConflux();

    for (const tx of [
      { from: mockAccount.address, to: targetAddress, value: 1, type: 0, maxFeePerGas: BigInt('2000000000') },
      { from: mockAccount.address, to: targetAddress, value: 1, type: '0x0', maxPriorityFeePerGas: BigInt('1000000000') },
      { from: mockAccount.address, to: targetAddress, value: 1, type: 1, maxFeePerGas: BigInt('2000000000') },
      { from: mockAccount.address, to: targetAddress, value: 1, type: '0x1', maxPriorityFeePerGas: BigInt(0) },
    ]) {
      const batch = new BatchRequester(mockConflux);
      batch.addTransaction(tx);
      // eslint-disable-next-line no-await-in-loop
      await expect(batch.execute()).rejects.toThrow('`maxFeePerGas` and `maxPriorityFeePerGas` should not be set for non-EIP-1559 transaction');
    }
  });

  test('clears null fee fields and null type before local signing', async () => {
    const { mockConflux, mockAccount, batchSpy } = createMockBatchConflux();
    const batch = new BatchRequester(mockConflux);

    batch.addTransaction({
      from: mockAccount.address,
      to: targetAddress,
      value: 1,
      type: null,
      gasPrice: null,
      maxFeePerGas: null,
      maxPriorityFeePerGas: null,
    });

    await batch.execute();

    const sentReq = batchSpy.mock.calls[0][0][0];
    expect(sentReq.method).toEqual('cfx_sendRawTransaction');
    const decoded = Transaction.decodeRaw(sentReq.params[0]);
    expect(decoded.type).toEqual(CONST.TRANSACTION_TYPE_LEGACY);
    expect(decoded.gasPrice).toEqual(NETWORK_GAS_PRICE);
  });

  test('formats remotely-signed transactions as JSON-RPC hex strings and preserves extra params', async () => {
    const { mockConflux, batchSpy } = createMockBatchConflux();
    const remoteFrom = 'cfxtest:aak2rra2njvd77ezwjvx04kkds9fzagfe6d5r8e957';
    const batch = new BatchRequester(mockConflux);

    batch.add({
      request: {
        method: 'cfx_sendTransaction',
        params: [
          {
            from: remoteFrom,
            to: targetAddress,
            value: 1,
            type: '0x0',
          },
          'remote-password-0',
        ],
      },
    });
    batch.add({
      request: {
        method: 'cfx_sendTransaction',
        params: [
          {
            from: remoteFrom,
            to: targetAddress,
            value: 2,
            type: '0x1',
            accessList: [{ address: targetAddress, storageKeys: [STORAGE_KEY] }],
          },
          'remote-password-1',
        ],
      },
    });
    batch.add({
      request: {
        method: 'cfx_sendTransaction',
        params: [
          {
            from: remoteFrom,
            to: targetAddress,
            value: 3,
            maxFeePerGas: BigInt('5000000000'),
          },
          'remote-password-2',
        ],
      },
    });

    await batch.execute();

    const sentReqs = batchSpy.mock.calls[0][0];
    expect(() => JSON.stringify(sentReqs)).not.toThrow();

    expect(sentReqs[0].method).toEqual('cfx_sendTransaction');
    expect(sentReqs[0].params[1]).toEqual('remote-password-0');
    expect(sentReqs[0].params[0].type).toEqual('0x0');
    expect(sentReqs[0].params[0].gasPrice).toEqual(format.bigUIntHex(NETWORK_GAS_PRICE));
    expect(sentReqs[0].params[0].gas).toEqual('0x5208');
    expect(sentReqs[0].params[0].storageLimit).toEqual('0x0');
    expect(sentReqs[0].params[0].epochHeight).toEqual('0x64');
    expect(sentReqs[0].params[0].chainId).toEqual('0x1');

    expect(sentReqs[1].method).toEqual('cfx_sendTransaction');
    expect(sentReqs[1].params[1]).toEqual('remote-password-1');
    expect(sentReqs[1].params[0].type).toEqual('0x1');
    expect(sentReqs[1].params[0].gasPrice).toEqual(format.bigUIntHex(NETWORK_GAS_PRICE));

    expect(sentReqs[2].method).toEqual('cfx_sendTransaction');
    expect(sentReqs[2].params[1]).toEqual('remote-password-2');
    expect(sentReqs[2].params[0].type).toEqual('0x2');
    expect(sentReqs[2].params[0].maxFeePerGas).toEqual(format.bigUIntHex(BigInt('5000000000')));
    expect(sentReqs[2].params[0].maxPriorityFeePerGas).toEqual(format.bigUIntHex(PRIORITY_FEE));
    expect(sentReqs[2].params[0].gasPrice).toBeUndefined();
  });

  test('pre-fetches distinct epochs concurrently with deduplication for tip-only 1559 transactions', async () => {
    const { mockConflux, mockAccount, batchSpy } = createMockBatchConflux();
    let inFlight = 0;
    let maxInFlight = 0;
    const requestedEpochs = [];

    mockConflux.cfx.getBlockByEpochNumber.mockImplementation(async epoch => {
      requestedEpochs.push(epoch);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 10));
      inFlight -= 1;
      return { baseFeePerGas: BigInt(epoch) * BigInt('1000000000') };
    });

    const batch = new BatchRequester(mockConflux);
    for (const epochHeight of [101, 102, '0x65', 103, 104]) {
      batch.addTransaction({
        from: mockAccount.address,
        to: targetAddress,
        value: 1,
        epochHeight,
        maxPriorityFeePerGas: PRIORITY_FEE,
      });
    }

    await batch.execute();

    expect(requestedEpochs).toEqual([101, 102, 103, 104]);
    expect(maxInFlight).toBeGreaterThan(1);

    const sentReqs = batchSpy.mock.calls[0][0];
    const nonces = sentReqs.map(req => Transaction.decodeRaw(req.params[0]).nonce);
    expect(nonces).toEqual([BigInt(0), BigInt(1), BigInt(2), BigInt(3), BigInt(4)]);
    expect(Transaction.decodeRaw(sentReqs[0].params[0]).maxFeePerGas).toEqual(
      PRIORITY_FEE + BigInt(101) * BigInt('1000000000') * BigInt(2),
    );
    expect(Transaction.decodeRaw(sentReqs[1].params[0]).maxFeePerGas).toEqual(
      PRIORITY_FEE + BigInt(102) * BigInt('1000000000') * BigInt(2),
    );
  });

  test('clamps auto-estimated priority fee to explicit maxFeePerGas and leaves tx untouched on validation failure', async () => {
    const { mockConflux, mockAccount } = createMockBatchConflux();
    mockConflux.cfx.maxPriorityFeePerGas.mockResolvedValue(BigInt('4000000000'));

    const batchOk = new BatchRequester(mockConflux);
    batchOk.addTransaction({
      from: mockAccount.address,
      to: targetAddress,
      value: 1,
      maxFeePerGas: BigInt('3000000000'),
    });
    await batchOk._prepareTxCommonInfo();
    expect(batchOk.requests[0].params[0].maxFeePerGas).toEqual(BigInt('3000000000'));
    expect(batchOk.requests[0].params[0].maxPriorityFeePerGas).toEqual(BigInt('3000000000'));

    const batchFail = new BatchRequester(mockConflux);
    const firstTx = {
      from: mockAccount.address,
      to: targetAddress,
      value: 1,
      maxFeePerGas: BigInt('3000000000'),
    };
    const badTx = {
      from: mockAccount.address,
      to: targetAddress,
      value: 2,
      maxFeePerGas: BigInt('1000000000'),
      maxPriorityFeePerGas: BigInt('2000000000'),
    };
    batchFail.addTransaction(firstTx);
    batchFail.addTransaction(badTx);

    await expect(batchFail._prepareTxCommonInfo())
      .rejects.toThrow('`maxFeePerGas` should not be less than `maxPriorityFeePerGas`');
    expect(firstTx.maxPriorityFeePerGas).toBeUndefined();
    expect(firstTx.type).toBeUndefined();
  });

  test('stops starting new epoch lookups after a block lookup fails', async () => {
    const { mockConflux, mockAccount } = createMockBatchConflux();
    let callCount = 0;

    mockConflux.cfx.getBlockByEpochNumber.mockImplementation(async epoch => {
      callCount += 1;
      if (epoch === 101) {
        return null;
      }
      await new Promise(resolve => setTimeout(resolve, 20));
      return { baseFeePerGas: BigInt('1000000000') };
    });

    const batch = new BatchRequester(mockConflux);
    // 20 distinct epochs > BASE_FEE_FETCH_CONCURRENCY (8)
    for (let epochHeight = 101; epochHeight <= 120; epochHeight += 1) {
      batch.addTransaction({
        from: mockAccount.address,
        to: targetAddress,
        value: 1,
        epochHeight,
        maxPriorityFeePerGas: PRIORITY_FEE,
      });
    }

    await expect(batch._prepareTxCommonInfo()).rejects.toThrow('Block not found for epoch 101');
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(callCount).toBeLessThanOrEqual(8);
  });

  test('does not start block lookups if maxPriorityFeePerGas rejects while epochNumber is pending', async () => {
    const { mockConflux, mockAccount } = createMockBatchConflux();
    let resolveEpoch;
    mockConflux.cfx.epochNumber.mockImplementation(
      () => new Promise(resolve => { resolveEpoch = resolve; }),
    );
    mockConflux.cfx.maxPriorityFeePerGas.mockRejectedValue(new Error('priority fee RPC failed'));

    const batch = new BatchRequester(mockConflux);
    batch.addTransaction({
      from: mockAccount.address,
      to: targetAddress,
      value: 1,
      type: 2,
    });

    await expect(batch._prepareTxCommonInfo()).rejects.toThrow('priority fee RPC failed');
    resolveEpoch(100);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(mockConflux.cfx.getBlockByEpochNumber).not.toHaveBeenCalled();
  });

  test('formats hex addresses in accessList for remote transactions with networkId and with useHexAddressInParameter', async () => {
    const remoteFrom = 'cfxtest:aak2rra2njvd77ezwjvx04kkds9fzagfe6d5r8e957';
    const hexTarget = format.hexAddress(targetAddress);

    // Case 1: networkId set (base32 output)
    const { mockConflux, batchSpy } = createMockBatchConflux();
    const batchBase32 = new BatchRequester(mockConflux);
    batchBase32.addTransaction({
      from: remoteFrom,
      to: hexTarget,
      value: 1,
      type: 1,
      accessList: [{ address: hexTarget, storageKeys: [STORAGE_KEY] }],
    });

    await batchBase32.execute();

    const sentBase32 = batchSpy.mock.calls[0][0][0];
    expect(sentBase32.method).toEqual('cfx_sendTransaction');
    expect(sentBase32.params[0].to).toEqual(targetAddress);
    expect(sentBase32.params[0].accessList).toEqual([
      { address: targetAddress, storageKeys: [STORAGE_KEY] },
    ]);

    // Case 2: useHexAddressInParameter: true (hex output)
    const hexConflux = new Conflux({
      url: 'http://localhost:12537',
      networkId: 1,
      useHexAddressInParameter: true,
    });
    jest.spyOn(hexConflux.cfx, 'epochNumber').mockResolvedValue(100);
    jest.spyOn(hexConflux.cfx, 'gasPrice').mockResolvedValue(NETWORK_GAS_PRICE);
    jest.spyOn(hexConflux.cfx, 'estimateGasAndCollateral').mockResolvedValue({
      gasLimit: BigInt(21000),
      storageCollateralized: BigInt(0),
    });
    const hexBatchSpy = spyBatch(hexConflux, [
      `0x${'1'.padStart(64, '0')}`,
    ]);

    const batchHex = new BatchRequester(hexConflux);
    batchHex.addTransaction({
      from: remoteFrom,
      to: targetAddress,
      value: 1,
      type: 1,
      accessList: [
        { address: hexTarget, storageKeys: [STORAGE_KEY] },
        { address: targetAddress, storageKeys: [STORAGE_KEY] },
      ],
    });

    await batchHex.execute();

    const sentHex = hexBatchSpy.mock.calls[0][0][0];
    expect(sentHex.method).toEqual('cfx_sendTransaction');
    expect(sentHex.params[0].to).toEqual(hexTarget);
    expect(sentHex.params[0].accessList).toEqual([
      { address: hexTarget, storageKeys: [STORAGE_KEY] },
      { address: hexTarget, storageKeys: [STORAGE_KEY] },
    ]);
  });
});

describe('BatchRequester local signing parameter stripping', () => {
  test('strips extra password param when rewriting cfx_sendTransaction to cfx_sendRawTransaction', async () => {
    const infoLogs = [];
    const errorLogs = [];
    const sentBatches = [];

    class MockBatchProvider extends BaseProvider {
      async _requestBatch(dataArray) {
        sentBatches.push(dataArray);
        return dataArray.map(item => ({
          jsonrpc: '2.0',
          id: item.id,
          error: { code: -32000, message: 'tx rejected' },
        }));
      }
    }

    const mockConflux = new Conflux({ networkId: 1 });
    mockConflux.provider = new MockBatchProvider({
      url: 'http://localhost:12537',
      logger: {
        info: entry => infoLogs.push(entry),
        error: entry => errorLogs.push(entry),
      },
    });
    const mockAccount = mockConflux.wallet.addPrivateKey('0x7d2fb0bafa614aa26c1776b7dc2f79e1d0598aeaf57c6e526c35e9e427ac823f');
    jest.spyOn(mockConflux.cfx, 'epochNumber').mockResolvedValue(100);
    jest.spyOn(mockConflux.cfx, 'gasPrice').mockResolvedValue(BigInt('1000000000'));
    jest.spyOn(mockConflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(0));
    jest.spyOn(mockConflux.cfx, 'estimateGasAndCollateral').mockResolvedValue({
      gasLimit: BigInt(21000),
      storageCollateralized: BigInt(0),
    });

    const secretPassword = 'super-secret-unlock-password';
    const batch = new BatchRequester(mockConflux);
    batch.add({
      request: {
        method: 'cfx_sendTransaction',
        params: [
          {
            from: mockAccount.address,
            to: targetAddress,
            value: 1,
          },
          secretPassword,
        ],
      },
    });

    const results = await batch.execute();

    expect(sentBatches).toHaveLength(1);
    expect(sentBatches[0][0].method).toEqual('cfx_sendRawTransaction');
    expect(sentBatches[0][0].params).toHaveLength(1);
    expect(JSON.stringify(sentBatches)).not.toContain(secretPassword);
    expect(JSON.stringify(infoLogs)).not.toContain(secretPassword);
    expect(JSON.stringify(errorLogs)).not.toContain(secretPassword);
    expect(results[0]).toBeInstanceOf(RPCError);
    expect(JSON.stringify(results[0])).not.toContain(secretPassword);
  });
});
