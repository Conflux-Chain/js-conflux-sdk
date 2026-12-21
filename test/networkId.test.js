const { Conflux, Transaction, format } = require('../src');
const { AccessList } = require('../src/primitives/AccessList');
const JSBI = require('../src/util/jsbi');
const KEY = require('./index').TEST_KEY;
const { spyBatch } = require('./index');

const HEX_ADDRESS = '0x1123456789012345678901234567890123456789';
const MAINNET_ADDRESS = format.address(HEX_ADDRESS, 1029);
const TESTNET_ADDRESS = format.address(HEX_ADDRESS, 1);
const STORAGE_KEYS = ['0x0000000000000000000000000000000000000000000000000000000000000003'];

const common = { nonce: 1, value: 0, gas: 21000, storageLimit: 0, epochHeight: 1 };

const entryBuilders = [
  ['object', address => ({ address, storageKeys: STORAGE_KEYS })],
  ['tuple', address => [address, STORAGE_KEYS]],
];

function createConflux() {
  const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
  const account = conflux.wallet.addPrivateKey(KEY);
  return { conflux, account, hexFrom: format.hexAddress(account.address) };
}

describe.each(entryBuilders)('accessList %s entry', (_name, build) => {
  test.each([
    ['2930', { type: 1, gasPrice: 1 }],
    ['1559', { type: 2, maxFeePerGas: 1, maxPriorityFeePerGas: 1 }],
  ])('direct signing of %s tx', (_type, fees) => {
    const sign = address => new Transaction({ ...common, ...fees, to: HEX_ADDRESS, chainId: 1029, accessList: [build(address)] }).sign(KEY, 1029);

    expect(() => sign(TESTNET_ADDRESS)).toThrow('`accessList` address\'s networkId does not match transaction chainId');
    expect(sign(MAINNET_ADDRESS).serialize()).toEqual(sign(HEX_ADDRESS).serialize());
  });

  test('populateTransaction with gas and storageLimit', async () => {
    const { conflux, account } = createConflux();
    const populate = address => conflux.cfx.populateAndSignTransaction({
      ...common, from: account.address, to: MAINNET_ADDRESS, maxFeePerGas: 1, maxPriorityFeePerGas: 1, accessList: [build(address)],
    });

    await expect(populate(TESTNET_ADDRESS)).rejects.toThrow('`accessList` address\'s networkId does not match current RPC\'s networkId');
    await expect(populate(MAINNET_ADDRESS)).resolves.toEqual(await populate(HEX_ADDRESS));
  });
});

test('accessList of the caller is not modified, so it is still checked when it is reused', () => {
  const accessList = [[TESTNET_ADDRESS, STORAGE_KEYS]];
  const sign = () => new Transaction({ ...common, type: 1, gasPrice: 1, chainId: 1029, accessList }).sign(KEY, 1029);

  expect(sign).toThrow('`accessList` address\'s networkId');
  expect(sign).toThrow('`accessList` address\'s networkId');
  expect(accessList).toEqual([[TESTNET_ADDRESS, STORAGE_KEYS]]);

  const { entries } = new AccessList(accessList);
  expect(new AccessList(entries).entries[0].networkId).toEqual(1);
  expect(Object.keys(entries[0])).toEqual(['address', 'storageKeys']);
});

test('AccessList does not share the entries of the caller', () => {
  const { entries } = new AccessList([[MAINNET_ADDRESS, STORAGE_KEYS]]);
  const transaction = new Transaction({ ...common, to: HEX_ADDRESS, type: 1, gasPrice: 1, chainId: 1029, accessList: entries }).sign(KEY, 1029);
  const raw = transaction.serialize();

  entries[0].storageKeys[0] = STORAGE_KEYS[0].replace(/3$/, '4');
  entries[0].address = MAINNET_ADDRESS;
  expect(transaction.serialize()).toEqual(raw);
});

describe('explicit chainId of another network', () => {
  const message = '`to` address\'s networkId does not match current RPC\'s networkId';

  test('populateTransaction', async () => {
    const { conflux, hexFrom } = createConflux();
    const request = jest.spyOn(conflux.provider, 'request');
    await expect(conflux.cfx.populateAndSignTransaction({
      ...common, nonce: undefined, from: hexFrom, to: TESTNET_ADDRESS, gasPrice: 1, chainId: 1,
    })).rejects.toThrow(message);
    expect(request).not.toHaveBeenCalled();
  });

  test('BatchRequester', async () => {
    const { conflux, hexFrom } = createConflux();
    const batch = conflux.BatchRequest();
    batch.addTransaction({ ...common, from: hexFrom, to: TESTNET_ADDRESS, gasPrice: 1, chainId: 1 });
    await expect(batch.execute()).rejects.toThrow(message);
  });
});

describe('client without networkId', () => {
  const status = networkId => ({ chainId: networkId, networkId, latestCheckpoint: 0, latestConfirmed: 0, latestState: 0, latestFinalized: 0, epochNumber: 1, blockNumber: 1, pendingTxNumber: 0, bestHash: `0x${'0'.repeat(64)}` });

  test('uses the networkId of the RPC instead of the chainId passed in', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    const getStatus = jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const getNonce = jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(1));
    const populate = address => conflux.cfx.populateTransaction({ ...common, nonce: undefined, from: address, to: address, gasPrice: 1, type: 0, chainId: 1 });

    await expect(populate(TESTNET_ADDRESS)).rejects.toThrow('`from` address\'s networkId does not match current RPC\'s networkId');
    expect(getNonce).not.toHaveBeenCalled();
    expect(getStatus).toHaveBeenCalledTimes(1);
  });

  test('does not call the RPC when nothing has to be read from it', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    const request = jest.spyOn(conflux.provider, 'request');
    const tx = await conflux.cfx.populateTransaction({ ...common, from: TESTNET_ADDRESS, to: TESTNET_ADDRESS, gasPrice: 1, type: 0, chainId: 1 });
    expect(tx.chainId).toEqual(1);
    expect(request).not.toHaveBeenCalled();
    await expect(conflux.cfx.populateTransaction({ ...common, from: TESTNET_ADDRESS, to: MAINNET_ADDRESS, gasPrice: 1, type: 0, chainId: 1 })).rejects.toThrow('`to` address');
  });

  test.each([['gas'], ['storageLimit']])('simple transfer without %s does not call the RPC', async key => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    const request = jest.spyOn(conflux.provider, 'request');
    const tx = await conflux.cfx.populateTransaction({ ...common, [key]: undefined, from: TESTNET_ADDRESS, to: TESTNET_ADDRESS, gasPrice: 1, type: 0, chainId: 1 });
    expect(tx[key]).toEqual({ gas: 21000, storageLimit: 0 }[key]);
    expect(request).not.toHaveBeenCalled();
  });

  test.each([
    ['type detection', {}],
    ['gasPrice', { type: 0 }],
    ['maxPriorityFeePerGas', { type: 2, maxFeePerGas: 1 }],
    ['maxFeePerGas', { type: 2, maxPriorityFeePerGas: 1 }],
    ['gas estimation', { type: 0, gasPrice: 1, gas: undefined, data: '0x01' }],
  ])('checks the addresses before the RPC is read for %s', async (_name, options) => {
    for (const useHexAddressInParameter of [false, true]) {
      const conflux = new Conflux({ url: 'http://localhost:12537', useHexAddressInParameter });
      jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
      const request = jest.spyOn(conflux.provider, 'request');
      await expect(conflux.cfx.populateTransaction({ ...common, from: TESTNET_ADDRESS, to: TESTNET_ADDRESS, chainId: 1, ...options }))
        .rejects.toThrow('`from` address\'s networkId does not match current RPC\'s networkId');
      expect(request).not.toHaveBeenCalled();
    }
  });

  const rejection = '`from` address\'s networkId does not match current RPC\'s networkId';
  const createHexConflux = value => {
    const conflux = new Conflux({ url: 'http://localhost:12537', useHexAddressInParameter: true });
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(value);
    const request = jest.spyOn(conflux.provider, 'request').mockResolvedValue('0x1');
    return { conflux, request };
  };

  test('sendTransaction signed by the node', async () => {
    const { conflux, request } = createHexConflux(status(1029));
    for (const send of [
      address => conflux.cfx.sendTransaction({ ...common, from: address, to: address, gasPrice: 1, chainId: 1029 }),
      address => conflux.sendTransaction({ ...common, from: address, to: address, gasPrice: 1, chainId: 1029 }, 'pwd'),
    ]) {
      request.mockClear();
      await expect(send(TESTNET_ADDRESS)).rejects.toThrow(rejection);
      expect(request).not.toHaveBeenCalled();

      await send(MAINNET_ADDRESS);
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0][0].params[0].to).toEqual(HEX_ADDRESS);
    }
    expect(request.mock.calls[0][0].params).toHaveLength(2);
    expect(request.mock.calls[0][0].params[1]).toEqual('pwd');
  });

  test('fully populated local sendTransaction still checks RPC networkId before signing', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1, useHexAddressInParameter: true });
    const account = conflux.wallet.addPrivateKey(KEY);
    conflux.networkId = undefined;
    const getStatus = jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const request = jest.spyOn(conflux.provider, 'request').mockResolvedValue('0x1');

    const tx = { ...common, from: account.address, to: TESTNET_ADDRESS, gasPrice: 1, type: 0, chainId: 1 };
    // Offline populateAndSignTransaction still works without contacting the RPC
    await expect(conflux.cfx.populateAndSignTransaction({ ...tx })).resolves.toMatch(/^0x/);
    expect(getStatus).not.toHaveBeenCalled();

    // Online sendTransaction paths must validate against the RPC network
    await expect(conflux.cfx.sendTransaction({ ...tx })).rejects.toThrow(rejection);
    await expect(conflux.sendTransaction({ ...tx })).rejects.toThrow(rejection);
    expect(request).not.toHaveBeenCalled();

    // When population already fetched status, sendTransaction reuses it instead of calling getStatus twice
    getStatus.mockClear();
    const mainnetConflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029, useHexAddressInParameter: true });
    const mainnetAccount = mainnetConflux.wallet.addPrivateKey(KEY);
    mainnetConflux.networkId = undefined;
    const mainnetGetStatus = jest.spyOn(mainnetConflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    jest.spyOn(mainnetConflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(1));
    jest.spyOn(mainnetConflux.provider, 'request').mockResolvedValue('0x1');

    await mainnetConflux.sendTransaction({ ...common, nonce: undefined, from: mainnetAccount.address, to: MAINNET_ADDRESS, gasPrice: 1, type: 0, chainId: 1029 });
    expect(mainnetGetStatus).toHaveBeenCalledTimes(1);
  });

  test('call and estimateGasAndCollateral check RPC networkId before formatting', async () => {
    const { conflux, request } = createHexConflux(status(1029));
    request.mockImplementation(req => (req.method === 'cfx_call'
      ? '0x'
      : { gasUsed: '0x5208', gasLimit: '0x5208', storageCollateralized: '0x0' }));

    for (const invoke of [
      address => conflux.call({ to: address }),
      address => conflux.cfx.call({ to: address }),
      address => conflux.estimateGasAndCollateral({ to: address }),
      address => conflux.cfx.estimateGasAndCollateral({ to: address }),
    ]) {
      request.mockClear();
      await expect(invoke(TESTNET_ADDRESS)).rejects.toThrow('`to` address\'s networkId does not match current RPC\'s networkId');
      expect(request).not.toHaveBeenCalled();

      await invoke(MAINNET_ADDRESS);
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0][0].params[0].to).toEqual(HEX_ADDRESS);
    }
  });

  test('rejected options are still checked when they are used again', async () => {
    const { conflux, request } = createHexConflux(status(1029));
    const options = { ...common, nonce: undefined, from: TESTNET_ADDRESS, to: HEX_ADDRESS, gasPrice: 1, type: 0, chainId: 1 };
    await expect(conflux.cfx.populateTransaction(options)).rejects.toThrow(rejection);
    expect(options.from).toEqual(TESTNET_ADDRESS);
    await expect(conflux.cfx.populateTransaction(options)).rejects.toThrow(rejection);
    expect(request).not.toHaveBeenCalled();
  });

  test('rejects prefixed addresses if the RPC does not return its networkId', async () => {
    const { conflux, request } = createHexConflux({ ...status(1029), networkId: undefined });
    const options = { ...common, nonce: undefined, from: MAINNET_ADDRESS, to: MAINNET_ADDRESS, gasPrice: 1, type: 0, chainId: 1029 };
    const batch = conflux.BatchRequest();
    batch.addTransaction({ ...options, nonce: 1 });

    const message = 'the RPC does not return its networkId';
    await expect(conflux.cfx.populateTransaction(options)).rejects.toThrow(message);
    await expect(conflux.cfx.sendTransaction(options)).rejects.toThrow(message);
    await expect(batch.execute()).rejects.toThrow(message);
    expect(request).not.toHaveBeenCalled();
  });

  test('BatchRequester uses the chainId of the RPC to sign', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    const account = conflux.wallet.addPrivateKey(KEY);
    conflux.networkId = undefined;
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const sendBatch = spyBatch(conflux, ['0x1']);
    const batch = conflux.BatchRequest();
    batch.addTransaction({ ...common, from: account.address, to: MAINNET_ADDRESS, gasPrice: 1 });
    await batch.execute();
    const [{ method, params }] = sendBatch.mock.calls[0][0];
    expect(method).toEqual('cfx_sendRawTransaction');
    expect(Transaction.decodeRaw(params[0]).chainId).toEqual(1029);
  });

  test('hex addresses do not need the networkId of the RPC', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', useHexAddressInParameter: true });
    const getStatus = jest.spyOn(conflux.cfx, 'getStatus');
    jest.spyOn(conflux.cfx, 'gasPrice').mockResolvedValue(BigInt(1));
    await conflux.cfx.populateTransaction({ ...common, from: HEX_ADDRESS, to: HEX_ADDRESS, type: 0, chainId: 1 });
    expect(getStatus).not.toHaveBeenCalled();
  });

  test.each([false, true])('BatchRequester checks with the networkId of the RPC, hex parameter %p', async useHexAddressInParameter => {
    const conflux = new Conflux({ url: 'http://localhost:12537', useHexAddressInParameter });
    const getStatus = jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const request = jest.spyOn(conflux.provider, 'request');
    const sendBatch = spyBatch(conflux, ['0x1', '0x2']);
    const execute = address => {
      const batch = conflux.BatchRequest();
      batch.addTransaction({ ...common, from: HEX_ADDRESS, to: address, gasPrice: 1, chainId: 1 });
      batch.addTransaction({ ...common, from: HEX_ADDRESS, to: HEX_ADDRESS, gasPrice: 1, chainId: 1, accessList: [[address, []]] });
      return batch.execute();
    };

    await expect(execute(TESTNET_ADDRESS)).rejects.toThrow('`to` address\'s networkId does not match current RPC\'s networkId');
    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalled();
    expect(sendBatch).not.toHaveBeenCalled();
  });

  test('BatchRequester checks cfx.call.request and cfx.estimateGasAndCollateral.request', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    const getStatus = jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const sendBatch = spyBatch(conflux, ['0x', { gasUsed: '0x5208', gasLimit: '0x5208', storageCollateralized: '0x0' }]);

    const badBatch = conflux.BatchRequest();
    badBatch.add(conflux.cfx.call.request({ to: TESTNET_ADDRESS }));
    badBatch.add(conflux.cfx.estimateGasAndCollateral.request({ to: MAINNET_ADDRESS }));
    await expect(badBatch.execute()).rejects.toThrow('`to` address\'s networkId does not match current RPC\'s networkId');
    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(sendBatch).not.toHaveBeenCalled();

    const goodBatch = conflux.BatchRequest();
    goodBatch.add(conflux.cfx.call.request({ to: MAINNET_ADDRESS }));
    goodBatch.add(conflux.cfx.estimateGasAndCollateral.request({ to: MAINNET_ADDRESS }));
    await goodBatch.execute();
    expect(sendBatch).toHaveBeenCalledTimes(1);

    // In hex mode without networkId, call/estimate request builders defer formatting to the batch,
    // which resolves the RPC network first, so a matching prefix is accepted and a mismatched one is rejected.
    const hexConflux = new Conflux({ url: 'http://localhost:12537', useHexAddressInParameter: true });
    jest.spyOn(hexConflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const hexSendBatch = spyBatch(hexConflux, ['0x', { gasUsed: '0x5208', gasLimit: '0x5208', storageCollateralized: '0x0' }]);

    const hexBadBatch = hexConflux.BatchRequest();
    hexBadBatch.add(hexConflux.cfx.call.request({ to: TESTNET_ADDRESS }));
    await expect(hexBadBatch.execute()).rejects.toThrow('`to` address\'s networkId does not match current RPC\'s networkId');
    expect(hexSendBatch).not.toHaveBeenCalled();

    const hexGoodBatch = hexConflux.BatchRequest();
    hexGoodBatch.add(hexConflux.cfx.call.request({ to: MAINNET_ADDRESS, data: '0x1234' }));
    hexGoodBatch.add(hexConflux.cfx.estimateGasAndCollateral.request({ to: MAINNET_ADDRESS }));
    await hexGoodBatch.execute();
    expect(hexSendBatch).toHaveBeenCalledTimes(1);
    const sentRequests = hexSendBatch.mock.calls[0][0];
    expect(sentRequests[0].params[0].to).toEqual(HEX_ADDRESS);
    expect(sentRequests[1].params[0].to).toEqual(HEX_ADDRESS);
  });

  test('prefixed sender is validated against explicit signing chainId even after RPC reads', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    const account = conflux.wallet.addPrivateKey(KEY);
    conflux.networkId = undefined;
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(1));

    const message = '`from` address\'s networkId does not match transaction chainId';
    await expect(conflux.cfx.populateAndSignTransaction({
      ...common, nonce: undefined, from: account.address, to: HEX_ADDRESS, gasPrice: 1, type: 0, chainId: 1,
    })).rejects.toThrow(message);

    const batch = conflux.BatchRequest();
    batch.addTransaction({ ...common, from: account.address, to: HEX_ADDRESS, gasPrice: 1, chainId: 1 });
    await expect(batch.execute()).rejects.toThrow(message);
  });

  test('gas estimation reuses resolved RPC networkId during population and batch execution', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', useHexAddressInParameter: true });
    const getStatus = jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const request = jest.spyOn(conflux.provider, 'request').mockResolvedValue({ gasUsed: '0x5208', gasLimit: '0x5208', storageCollateralized: '0x0' });
    const sendBatch = spyBatch(conflux, ['0x1', '0x2']);

    await conflux.cfx.populateTransaction({
      ...common, gas: undefined, data: '0x01', from: MAINNET_ADDRESS, to: MAINNET_ADDRESS, gasPrice: 1, type: 0, chainId: 1029,
    });
    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);

    getStatus.mockClear();
    request.mockClear();
    const batch = conflux.BatchRequest();
    batch.addTransaction({ ...common, gas: undefined, from: MAINNET_ADDRESS, to: MAINNET_ADDRESS, gasPrice: 1, chainId: 1029 });
    batch.addTransaction({ ...common, gas: undefined, from: MAINNET_ADDRESS, to: MAINNET_ADDRESS, gasPrice: 1, chainId: 1029 });
    await batch.execute();
    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(2);
    expect(sendBatch).toHaveBeenCalledTimes(1);
  });

  test('hex mode without networkId rejects prefixed read parameters but allows hex addresses', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', useHexAddressInParameter: true });
    const request = jest.spyOn(conflux.provider, 'request').mockImplementation(req => (req.method === 'cfx_getLogs' ? [] : '0x0'));

    await expect(conflux.cfx.getBalance(TESTNET_ADDRESS)).rejects.toThrow('networkId is required');
    await expect(conflux.cfx.getLogs({ address: TESTNET_ADDRESS })).rejects.toThrow('networkId is required');
    expect(request).not.toHaveBeenCalled();

    await expect(conflux.cfx.getBalance(HEX_ADDRESS)).resolves.toEqual(BigInt(0));
    await expect(conflux.cfx.getLogs({ address: HEX_ADDRESS })).resolves.toEqual([]);
    expect(request).toHaveBeenCalledTimes(2);
  });

  test('public estimateGasAndCollateral ignores extra network override arguments', async () => {
    const mainnet = new Conflux({ url: 'http://localhost:12537', networkId: 1029, useHexAddressInParameter: true });
    const mainnetReq = jest.spyOn(mainnet.provider, 'request');
    await expect(mainnet.cfx.estimateGasAndCollateral({ to: TESTNET_ADDRESS }, undefined, 1))
      .rejects.toThrow('address networkId does not match expected networkId');
    expect(mainnetReq).not.toHaveBeenCalled();

    const unconfigured = new Conflux({ url: 'http://localhost:12537', useHexAddressInParameter: true });
    const getStatus = jest.spyOn(unconfigured.cfx, 'getStatus').mockResolvedValue(status(1029));
    const unconfiguredReq = jest.spyOn(unconfigured.provider, 'request');
    await expect(unconfigured.cfx.estimateGasAndCollateral({ to: TESTNET_ADDRESS }, undefined, 1))
      .rejects.toThrow('`to` address\'s networkId does not match current RPC\'s networkId');
    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(unconfiguredReq).not.toHaveBeenCalled();
  });

  test('mutating caller accessList after call.request does not bypass batch network check', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    const getStatus = jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const sendBatch = jest.spyOn(conflux.provider, 'batch');
    const accessList = [[TESTNET_ADDRESS, STORAGE_KEYS]];

    const batch = conflux.BatchRequest();
    batch.add(conflux.cfx.call.request({ accessList }));
    accessList.length = 0;

    await expect(batch.execute()).rejects.toThrow('`accessList` address\'s networkId does not match current RPC\'s networkId');
    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(sendBatch).not.toHaveBeenCalled();
  });

  test('call.request snapshot is independent and its deferred formatting survives descriptor spread', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const sendBatch = spyBatch(conflux, [{ gasUsed: '0x5208', gasLimit: '0x5208', storageCollateralized: '0x0' }, '0x']);
    const options = { to: MAINNET_ADDRESS, data: '0x01', value: BigInt(1), accessList: [{ address: MAINNET_ADDRESS, storageKeys: [...STORAGE_KEYS] }] };

    const batch = conflux.BatchRequest();
    batch.add({ ...conflux.cfx.estimateGasAndCollateral.request(options), decoder: x => x });
    batch.add({ ...conflux.cfx.call.request(options), decoder: x => x });
    options.data = '0x02';
    options.accessList[0].storageKeys.push('0x0000000000000000000000000000000000000000000000000000000000000004');

    await batch.execute();
    const [estimate, call] = sendBatch.mock.calls[0][0];
    expect(estimate.params[0]).toEqual({
      to: MAINNET_ADDRESS, data: '0x01', value: '0x1', accessList: [{ address: MAINNET_ADDRESS, storageKeys: [...STORAGE_KEYS] }],
    });
    expect(call.params[0]).toEqual(estimate.params[0]);
  });

  test('call.request snapshot copies nested Buffers of accessList entries', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const sendBatch = spyBatch(conflux, ['0x']);
    const key = Buffer.alloc(32, 1);
    const address = Buffer.from(HEX_ADDRESS.slice(2), 'hex');
    const options = { to: HEX_ADDRESS, accessList: [{ address, storageKeys: [key] }] };

    const batch = conflux.BatchRequest();
    batch.add(conflux.cfx.call.request(options));
    key.fill(2);
    address.fill(3);

    await batch.execute();
    const { accessList } = sendBatch.mock.calls[0][0][0].params[0];
    expect(accessList[0]).toEqual({ address: MAINNET_ADDRESS, storageKeys: [`0x${'01'.repeat(32)}`] });
  });

  test('call.request snapshot turns Account objects into address strings', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const sendBatch = spyBatch(conflux, ['0x']);
    const account = { address: MAINNET_ADDRESS, toString() { return this.address; } };

    const batch = conflux.BatchRequest();
    batch.add(conflux.cfx.call.request({ to: account }));
    account.address = TESTNET_ADDRESS;

    await batch.execute();
    expect(sendBatch.mock.calls[0][0][0].params[0].to).toEqual(MAINNET_ADDRESS);
  });

  test('call.request snapshot is not polluted by an own __proto__ key', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const sendBatch = spyBatch(conflux, ['0x']);
    const options = JSON.parse('{"data": "0x01", "__proto__": {"from": "0x1123456789012345678901234567890123456789", "to": "0x1123456789012345678901234567890123456789", "value": "0x1"}}');

    const { request } = conflux.cfx.call.request(options);
    const snapshot = request.txAddresses;
    expect(Object.getPrototypeOf(snapshot)).toBeNull();
    expect(Object.keys(snapshot)).toEqual(['data', '__proto__']);
    expect(snapshot.from).toBeUndefined();
    expect(snapshot.to).toBeUndefined();
    expect(snapshot.value).toBeUndefined();

    const batch = conflux.BatchRequest();
    batch.add({ request });
    await batch.execute();
    expect(sendBatch.mock.calls[0][0][0].params[0]).toEqual({ data: '0x01' });
  });

  test('call.request without networkId formats address-free calls eagerly and rejects deferred copies directly', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    const eager = conflux.cfx.call.request({ value: BigInt(1) });
    expect(eager.request.params[0]).toEqual({ value: '0x1' });
    expect(eager.request._deferredFormat).toBeUndefined();

    const { request } = conflux.cfx.call.request({ to: MAINNET_ADDRESS, value: 1 });
    await expect(conflux.provider.request(request)).rejects.toThrow('not formatted yet');
    await expect(conflux.provider.batch([request])).rejects.toThrow('not formatted yet');
    await expect(conflux.provider.request({ ...request })).rejects.toThrow('not formatted yet');
    await expect(conflux.provider.batch([{ ...request }])).rejects.toThrow('not formatted yet');
    await expect(conflux.provider.batch([JSON.parse(JSON.stringify(request))])).rejects.toThrow('not formatted yet');
  });

  test('tuple accessList entries and AccessList instances are preserved in RPC formatting', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const sendBatch = spyBatch(conflux, ['0x', { gasUsed: '0x5208', gasLimit: '0x5208', storageCollateralized: '0x0' }]);

    const batch = conflux.BatchRequest();
    batch.add(conflux.cfx.call.request({ to: MAINNET_ADDRESS, accessList: [[MAINNET_ADDRESS, STORAGE_KEYS]] }));
    batch.add(conflux.cfx.estimateGasAndCollateral.request({ to: MAINNET_ADDRESS, accessList: new AccessList([[MAINNET_ADDRESS, STORAGE_KEYS]]) }));
    await batch.execute();

    const [callReq, estimateReq] = sendBatch.mock.calls[0][0];
    expect(callReq.params[0].accessList).toEqual([{ address: MAINNET_ADDRESS, storageKeys: STORAGE_KEYS }]);
    expect(estimateReq.params[0].accessList).toEqual([{ address: MAINNET_ADDRESS, storageKeys: STORAGE_KEYS }]);

    const direct = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    const directReq = jest.spyOn(direct.provider, 'request').mockResolvedValue('0x');
    await direct.cfx.call({ to: MAINNET_ADDRESS, accessList: [[MAINNET_ADDRESS, STORAGE_KEYS]] });
    expect(directReq.mock.calls[0][0].params[0].accessList).toEqual([{ address: MAINNET_ADDRESS, storageKeys: STORAGE_KEYS }]);
  });

  test('direct call, estimateGasAndCollateral, and node-signed sendTransaction snapshot options before awaiting status', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    let resolveStatus;
    const statusPromise = new Promise(resolve => { resolveStatus = resolve; });
    jest.spyOn(conflux.cfx, 'getStatus').mockReturnValue(statusPromise);
    const reqSpy = jest.spyOn(conflux.provider, 'request').mockImplementation(async ({ method }) => (
      method === 'cfx_estimateGasAndCollateral'
        ? { gasUsed: '0x5208', gasLimit: '0x5208', storageCollateralized: '0x0' }
        : '0x'
    ));

    const dataBuf = Buffer.from([1]);
    const callOpts = { to: MAINNET_ADDRESS, data: dataBuf, accessList: [[MAINNET_ADDRESS, [...STORAGE_KEYS]]] };
    const p1 = conflux.cfx.call(callOpts);
    dataBuf[0] = 2;
    callOpts.accessList.length = 0;
    const p2 = conflux.cfx.call(callOpts);

    const estOpts = { to: MAINNET_ADDRESS, data: '0x01' };
    const p3 = conflux.cfx.estimateGasAndCollateral(estOpts);
    estOpts.data = '0x02';
    const p4 = conflux.cfx.estimateGasAndCollateral(estOpts);

    const sendOpts = { from: MAINNET_ADDRESS, to: MAINNET_ADDRESS, data: '0x0a' };
    const p5 = conflux.cfx.sendTransaction(sendOpts).then(x => x);
    sendOpts.data = '0x0b';

    resolveStatus(status(1029));
    await Promise.all([p1, p2, p3, p4, p5]);

    const calls = reqSpy.mock.calls.map(([r]) => r);
    expect(calls[0].params[0]).toEqual({ to: MAINNET_ADDRESS, data: '0x01', accessList: [{ address: MAINNET_ADDRESS, storageKeys: STORAGE_KEYS }] });
    expect(calls[1].params[0]).toEqual({ to: MAINNET_ADDRESS, data: '0x02', accessList: [] });
    expect(calls[2].params[0]).toEqual({ to: MAINNET_ADDRESS, data: '0x01' });
    expect(calls[3].params[0]).toEqual({ to: MAINNET_ADDRESS, data: '0x02' });
    expect(calls[4].params[0]).toEqual({ from: MAINNET_ADDRESS, to: MAINNET_ADDRESS, data: '0x0a' });
  });

  test('local sendTransaction snapshots mutable options before awaiting status', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    const account = conflux.wallet.addPrivateKey(KEY);
    conflux.networkId = undefined;
    let resolveStatus;
    const statusPromise = new Promise(resolve => { resolveStatus = resolve; });
    jest.spyOn(conflux.cfx, 'getStatus').mockReturnValue(statusPromise);
    const sendRaw = jest.spyOn(conflux.cfx, 'sendRawTransaction').mockResolvedValue('0xhash');

    const otherMainnet = format.address('0x1999999999999999999999999999999999999999', 1029);
    const opts = { ...common, from: account.address, to: MAINNET_ADDRESS, gasPrice: 1, type: 0, chainId: 1029 };
    const p = conflux.cfx.sendTransaction(opts).then(x => x);
    opts.to = otherMainnet;

    resolveStatus(status(1029));
    await p;

    expect(sendRaw).toHaveBeenCalledTimes(1);
    expect(Transaction.decodeRaw(sendRaw.mock.calls[0][0]).to).toEqual(MAINNET_ADDRESS);
  });

  test('Transaction.encode normalizes Buffer chainId before checking address networks', () => {
    const txWith01 = new Transaction({ ...common, type: 1, gasPrice: 1, to: TESTNET_ADDRESS, chainId: Buffer.from([0x01]), accessList: [[TESTNET_ADDRESS, STORAGE_KEYS]] });
    expect(() => txWith01.encode()).not.toThrow();

    const txWith31To = new Transaction({ ...common, type: 1, gasPrice: 1, to: TESTNET_ADDRESS, chainId: Buffer.from([0x31]) });
    expect(() => txWith31To.encode()).toThrow('`to` address\'s networkId does not match transaction chainId');

    const txWith31Al = new Transaction({ ...common, type: 1, gasPrice: 1, to: HEX_ADDRESS, chainId: Buffer.from([0x31]), accessList: [[TESTNET_ADDRESS, STORAGE_KEYS]] });
    expect(() => txWith31Al.encode()).toThrow('`accessList` address\'s networkId does not match transaction chainId');
  });

  test('BatchRequester formats copied deferred call and estimate requests', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const sendBatch = spyBatch(conflux, ['0x', { gasUsed: '0x5208', gasLimit: '0x5208', storageCollateralized: '0x0' }]);

    const callDesc = conflux.cfx.call.request({ to: MAINNET_ADDRESS, value: BigInt(1) });
    const estDesc = conflux.cfx.estimateGasAndCollateral.request({ to: MAINNET_ADDRESS, value: BigInt(2) });
    const batch = conflux.BatchRequest();
    batch.add({ request: { ...callDesc.request }, decoder: callDesc.decoder });
    batch.add({ request: { ...estDesc.request }, decoder: estDesc.decoder });
    await batch.execute();

    const [callReq, estReq] = sendBatch.mock.calls[0][0];
    expect(callReq).toEqual({ method: 'cfx_call', params: [{ to: MAINNET_ADDRESS, value: '0x1' }, undefined] });
    expect(estReq).toEqual({ method: 'cfx_estimateGasAndCollateral', params: [{ to: MAINNET_ADDRESS, value: '0x2' }, undefined] });
  });

  test('status missing chainId is rejected when default chainId is needed, but allowed for address-only calls', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue({ networkId: 1029 });
    const gasPriceSpy = jest.spyOn(conflux.cfx, 'gasPrice').mockResolvedValue(BigInt(1));
    const reqSpy = jest.spyOn(conflux.provider, 'request').mockResolvedValue('0x');

    const options = { ...common, from: MAINNET_ADDRESS, to: MAINNET_ADDRESS, type: 0 };
    await expect(conflux.cfx.populateTransaction(options))
      .rejects.toThrow('can not determine chainId, because the RPC does not return its chainId');
    expect(gasPriceSpy).not.toHaveBeenCalled();

    const batch = conflux.BatchRequest();
    batch.addTransaction({ ...common, from: MAINNET_ADDRESS, to: MAINNET_ADDRESS, gasPrice: undefined });
    await expect(batch.execute())
      .rejects.toThrow('can not determine chainId, because the RPC does not return its chainId');
    expect(gasPriceSpy).not.toHaveBeenCalled();

    await expect(conflux.cfx.call({ to: MAINNET_ADDRESS })).resolves.toEqual('0x');
    expect(reqSpy).toHaveBeenCalledTimes(1);
  });

  test('Conflux.request rejects deferred requests even with custom injected providers', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    const { request } = conflux.cfx.call.request({ to: MAINNET_ADDRESS, value: BigInt(1) });

    for (const method of ['request', 'call', 'send']) {
      const fn = jest.fn();
      conflux.provider = { [method]: fn };
      // eslint-disable-next-line no-await-in-loop
      await expect(conflux.request(request)).rejects.toThrow('not formatted yet');
      // eslint-disable-next-line no-await-in-loop
      await expect(conflux.request({ ...request })).rejects.toThrow('not formatted yet');
      expect(fn).not.toHaveBeenCalled();
    }
  });

  test('status missing networkId is rejected in base32 mode for hex addresses before fee reads, but allowed in hex mode', async () => {
    const base32Conflux = new Conflux({ url: 'http://localhost:12537' });
    jest.spyOn(base32Conflux.cfx, 'getStatus').mockResolvedValue({ chainId: 1029 });
    const gasPriceSpy = jest.spyOn(base32Conflux.cfx, 'gasPrice').mockResolvedValue(BigInt(1));
    const options = { ...common, from: HEX_ADDRESS, to: HEX_ADDRESS, type: 0 };

    await expect(base32Conflux.cfx.populateTransaction(options))
      .rejects.toThrow('can not format the addresses, because the RPC does not return its networkId');
    expect(gasPriceSpy).not.toHaveBeenCalled();
    expect(options.chainId).toBeUndefined();

    const hexConflux = new Conflux({ url: 'http://localhost:12537', useHexAddressInParameter: true });
    jest.spyOn(hexConflux.cfx, 'getStatus').mockResolvedValue({ chainId: 1029 });
    jest.spyOn(hexConflux.cfx, 'gasPrice').mockResolvedValue(BigInt(1));
    const hexTx = await hexConflux.cfx.populateTransaction({ ...common, from: HEX_ADDRESS, to: HEX_ADDRESS, type: 0 });
    expect(hexTx.chainId).toEqual(1029);
    expect(hexTx.from).toEqual(HEX_ADDRESS);
  });

  test('deferred requests pass the real provider.batch and the descriptor can be reused', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const transport = jest.spyOn(conflux.provider, '_requestBatch').mockImplementation(async dataArray => dataArray.map(data => ({ jsonrpc: '2.0', id: data.id, result: '0x' })));
    const descriptor = conflux.cfx.call.request({ to: MAINNET_ADDRESS, value: BigInt(1) });
    const original = descriptor.request.params[0];

    for (let i = 0; i < 2; i += 1) {
      const batch = conflux.BatchRequest();
      batch.add(descriptor);
      await expect(batch.execute()).resolves.toEqual(['0x']); // eslint-disable-line no-await-in-loop
    }
    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.mock.calls[1][0][0].params[0]).toEqual({ to: MAINNET_ADDRESS, value: '0x1' });
    expect(descriptor.request.params[0]).toBe(original);
    expect(descriptor.request.deferredFormat).toBeDefined();
  });

  test('call.request snapshot keeps JSBI values for their field formatters', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const sendBatch = spyBatch(conflux, ['0x']);

    const batch = conflux.BatchRequest();
    batch.add(conflux.cfx.call.request({ to: MAINNET_ADDRESS, data: JSBI.BigInt(255), value: JSBI.BigInt(1) }));
    await batch.execute();
    expect(sendBatch.mock.calls[0][0][0].params[0]).toEqual({ to: MAINNET_ADDRESS, data: '0xff', value: '0x1' });
  });

  test('call.request with networkId keeps original addresses for batch validation after updateNetworkId', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029, useHexAddressInParameter: true });
    const { request } = conflux.cfx.call.request({ to: MAINNET_ADDRESS });
    expect(request.params[0].to).toEqual(HEX_ADDRESS);

    conflux.networkId = 1;
    const batch = conflux.BatchRequest();
    batch.add({ request });
    await expect(batch.execute()).rejects.toThrow('`to` address\'s networkId does not match current RPC\'s networkId');
  });

  test('empty accessList does not need the networkId of the RPC', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', useHexAddressInParameter: true });
    const getStatus = jest.spyOn(conflux.cfx, 'getStatus');
    const sendBatch = spyBatch(conflux, [{ gasUsed: '0x5208', gasLimit: '0x5208', storageCollateralized: '0x0' }]);

    const batch = conflux.BatchRequest();
    batch.add(conflux.cfx.estimateGasAndCollateral.request({ data: '0x01', accessList: [] }));
    await batch.execute();
    expect(getStatus).not.toHaveBeenCalled();
    expect(sendBatch.mock.calls[0][0][0].params[0]).toEqual({ data: '0x01', accessList: [] });
  });

  test('an explicit chainId of 0 does not bypass prefix checks', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029, useHexAddressInParameter: true });
    const request = jest.spyOn(conflux.provider, 'request').mockResolvedValue('0x1');
    await expect(conflux.cfx.sendTransaction({ ...common, from: HEX_ADDRESS, to: MAINNET_ADDRESS, gasPrice: 1, chainId: 0 }))
      .rejects.toThrow('`to` address\'s networkId does not match transaction chainId');
    await expect(conflux.cfx.sendTransaction({ ...common, from: HEX_ADDRESS, to: HEX_ADDRESS, gasPrice: 1, chainId: 0 }))
      .resolves.toBeDefined();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0].params[0].chainId).toEqual('0x0');
  });

  test('populateTransaction resolves the RPC network before formatting a hex sender for a nonce read', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    const getStatus = jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const getNonce = jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(1));
    jest.spyOn(conflux.cfx, 'epochNumber').mockResolvedValue(1);
    jest.spyOn(conflux.cfx, 'gasPrice').mockResolvedValue(BigInt(1));
    jest.spyOn(conflux.cfx, 'getBlockByEpochNumber').mockResolvedValue({ baseFeePerGas: null });

    const options = { ...common, nonce: undefined, from: HEX_ADDRESS, to: HEX_ADDRESS, gasPrice: 1, chainId: 1029 };
    await conflux.cfx.populateTransaction(options);
    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(getNonce).toHaveBeenCalledWith(MAINNET_ADDRESS);
    expect(options.from).toEqual(MAINNET_ADDRESS);
  });

  test('populateTransaction rejects sender/chainId mismatch before RPC reads or mutating options', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    const request = jest.spyOn(conflux.provider, 'request');
    const options = { from: MAINNET_ADDRESS, to: HEX_ADDRESS, chainId: 1 };

    await expect(conflux.cfx.populateTransaction(options))
      .rejects.toThrow('`from` address\'s networkId does not match transaction chainId');
    expect(request).not.toHaveBeenCalled();
    expect(options).toEqual({ from: MAINNET_ADDRESS, to: HEX_ADDRESS, chainId: 1 });
  });

  test('BatchRequester resolves nonce for local base32 sender in hex mode without networkId', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029, useHexAddressInParameter: true });
    const account = conflux.wallet.addPrivateKey(KEY);
    conflux.networkId = undefined;
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const getNonce = jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(7));
    const sendBatch = spyBatch(conflux, ['0x1']);

    const batch = conflux.BatchRequest();
    batch.addTransaction({ ...common, nonce: undefined, from: account.address, to: MAINNET_ADDRESS, gasPrice: 1 });
    await batch.execute();

    expect(getNonce).toHaveBeenCalledWith(format.hexAddress(account.address));
    expect(sendBatch).toHaveBeenCalledTimes(1);
    const signedRaw = sendBatch.mock.calls[0][0][0].params[0];
    expect(Transaction.decodeRaw(signedRaw).nonce).toEqual(BigInt(7));
  });

  test('populateTransaction rejects recipient or accessList conflicting with explicit chainId before RPC reads', async () => {
    const { conflux, hexFrom } = createConflux();
    const request = jest.spyOn(conflux.provider, 'request');
    const message = '`to` address\'s networkId does not match transaction chainId';

    const options = { ...common, nonce: undefined, from: hexFrom, to: MAINNET_ADDRESS, gasPrice: 1, chainId: 1 };
    await expect(conflux.cfx.populateTransaction(options)).rejects.toThrow(message);
    expect(request).not.toHaveBeenCalled();
    expect(options.nonce).toBeUndefined();

    await expect(conflux.cfx.populateTransaction({
      ...common, nonce: undefined, from: hexFrom, to: HEX_ADDRESS, gasPrice: 1, chainId: 1, type: 1, accessList: [[MAINNET_ADDRESS, []]],
    })).rejects.toThrow('`accessList` address\'s networkId does not match transaction chainId');
    expect(request).not.toHaveBeenCalled();
  });

  test('BatchRequester keys nonce caches by hex address when networkId is unset', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    conflux.networkId = undefined;
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const account = conflux.wallet.addPrivateKey(KEY);
    const hexFrom = format.hexAddress(account.address);
    const getNonce = jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(3));
    const sendBatch = spyBatch(conflux, ['0x1', '0x1']);

    const batch = conflux.BatchRequest();
    batch.addTransaction({ ...common, nonce: undefined, from: hexFrom, to: HEX_ADDRESS, gasPrice: 1, chainId: 1029 });
    batch.addTransaction({ ...common, nonce: undefined, from: hexFrom, to: HEX_ADDRESS, gasPrice: 1, chainId: 1029 });
    await batch.execute();

    expect(getNonce).toHaveBeenCalledTimes(1);
    expect(getNonce).toHaveBeenCalledWith(format.address(hexFrom, 1029));
    const nonces = sendBatch.mock.calls[0][0].map(req => Transaction.decodeRaw(req.params[0]).nonce);
    expect(nonces).toEqual([BigInt(3), BigInt(4)]);
  });

  test('BatchRequester keeps an explicit chainId of 0', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    const getStatus = jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const sendBatch = spyBatch(conflux, ['0x1']);

    const batch = conflux.BatchRequest();
    batch.addTransaction({ ...common, from: HEX_ADDRESS, to: HEX_ADDRESS, gasPrice: 1, chainId: 0 });
    await batch.execute();

    expect(sendBatch.mock.calls[0][0][0].params[0].chainId).toEqual('0x0');
    // the status is only read to format the addresses, the explicit chainId 0 is kept
    expect(getStatus).toHaveBeenCalledTimes(1);
  });

  test('BatchRequester reserves nonces per chain, so a raw transaction of another chain does not shift them', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    const account = conflux.wallet.addPrivateKey(KEY);
    jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(3));
    const sendBatch = spyBatch(conflux, ['0x1', '0x1', '0x1']);
    const rawTx = chainId => new Transaction({ ...common, nonce: 3, to: HEX_ADDRESS, gasPrice: 1, chainId }).sign(KEY, chainId).serialize();

    const batch = conflux.BatchRequest();
    batch.add({ request: { method: 'cfx_sendRawTransaction', params: [rawTx(1)] } });
    batch.addTransaction({ ...common, nonce: undefined, from: account.address, to: HEX_ADDRESS, gasPrice: 1 });
    batch.add({ request: { method: 'cfx_sendRawTransaction', params: [rawTx(1029)] } });
    batch.addTransaction({ ...common, nonce: undefined, from: account.address, to: HEX_ADDRESS, gasPrice: 1 });
    await batch.execute();

    const sent = sendBatch.mock.calls[0][0];
    expect(Transaction.decodeRaw(sent[1].params[0]).nonce).toEqual(BigInt(3));
    // nonces of the same chain are still reserved in sequence
    expect(Transaction.decodeRaw(sent[3].params[0]).nonce).toEqual(BigInt(4));
  });

  test('BatchRequester accepts an Account instance as from', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    const account = conflux.wallet.addPrivateKey(KEY);
    const getNonce = jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(3));
    const sendBatch = spyBatch(conflux, ['0x1', '0x1']);

    const batch = conflux.BatchRequest();
    batch.addTransaction({ ...common, nonce: undefined, from: account, to: HEX_ADDRESS, gasPrice: 1 });
    batch.addTransaction({ ...common, from: account, to: HEX_ADDRESS, gasPrice: 1, nonce: 5 });
    await batch.execute();

    expect(getNonce).toHaveBeenCalledTimes(1);
    const nonces = sendBatch.mock.calls[0][0].map(req => Transaction.decodeRaw(req.params[0]).nonce);
    expect(nonces).toEqual([BigInt(3), BigInt(5)]);
    expect(Transaction.decodeRaw(sendBatch.mock.calls[0][0][0].params[0]).from).toEqual(account.address);
  });

  test('node-signed sendTransaction rejects prefixed addresses conflicting with explicit chainId', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029, useHexAddressInParameter: true });
    const request = jest.spyOn(conflux.provider, 'request');

    await expect(conflux.cfx.sendTransaction({ ...common, from: MAINNET_ADDRESS, to: HEX_ADDRESS, gasPrice: 1, chainId: 1 }))
      .rejects.toThrow('`from` address\'s networkId does not match transaction chainId');
    await expect(conflux.sendTransaction({ ...common, from: HEX_ADDRESS, to: MAINNET_ADDRESS, gasPrice: 1, chainId: 1 }))
      .rejects.toThrow('`to` address\'s networkId does not match transaction chainId');
    expect(request).not.toHaveBeenCalled();
  });

  test('BatchRequester snapshots sendTransaction options before awaits and preserves extra params', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    const account = conflux.wallet.addPrivateKey(KEY);
    let resolveNonce;
    const noncePromise = new Promise(resolve => { resolveNonce = resolve; });
    jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockReturnValue(noncePromise);
    const sendBatch = spyBatch(conflux, ['0x1', '0x2']);

    const otherMainnet = format.address('0x1999999999999999999999999999999999999999', 1029);
    const localOpts = { ...common, nonce: undefined, from: account.address, to: MAINNET_ADDRESS, gasPrice: 1, type: 0 };
    const remoteOpts = { ...common, from: HEX_ADDRESS, to: MAINNET_ADDRESS, gasPrice: 1, type: 0 };

    const batch = conflux.BatchRequest();
    batch.addTransaction(localOpts);
    batch.add({ request: { method: 'cfx_sendTransaction', params: [remoteOpts, 'secret-pwd'] } });

    const execPromise = batch.execute();
    localOpts.to = otherMainnet;
    remoteOpts.to = otherMainnet;
    resolveNonce(BigInt(9));
    await execPromise;

    const [localSent, remoteSent] = sendBatch.mock.calls[0][0];
    expect(Transaction.decodeRaw(localSent.params[0]).to).toEqual(MAINNET_ADDRESS);
    expect(remoteSent.params[0].to).toEqual(MAINNET_ADDRESS);
    expect(remoteSent.params[1]).toEqual('secret-pwd');
  });

  test('snapshotTxOptions preserves transaction fields exposed through class getters', async () => {
    const { conflux, account } = createConflux();
    class TxOptions {
      constructor(from, data) {
        this.from = from;
        this.data = data;
        this.nonce = 1;
        this.gas = 21000;
        this.storageLimit = 0;
        this.epochHeight = 1;
        this.gasPrice = 1;
        this.type = 0;
      }

      get to() {
        return MAINNET_ADDRESS;
      }
    }

    const opts = new TxOptions(account.address, '0x1234');
    const raw = await conflux.cfx.populateAndSignTransaction(opts);
    const decoded = Transaction.decodeRaw(raw);
    expect(decoded.to).toEqual(MAINNET_ADDRESS);
    expect(decoded.data).toEqual('0x1234');
  });

  test('deferred AccessListEntry preserves network check across JSON round-trip', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const sendBatch = spyBatch(conflux, ['0x']);
    const { entries } = new AccessList([[TESTNET_ADDRESS, STORAGE_KEYS]]);

    const { request, decoder } = conflux.cfx.call.request({ to: MAINNET_ADDRESS, accessList: entries });
    const roundTripped = JSON.parse(JSON.stringify(request));

    const batch = conflux.BatchRequest();
    batch.add({ request: roundTripped, decoder });
    await expect(batch.execute()).rejects.toThrow('`accessList` address\'s networkId does not match current RPC\'s networkId');
    expect(sendBatch).not.toHaveBeenCalled();
  });

  test('eagerly formatted hex-mode requests keep network constraint across spread and Conflux.request, and strip it before transport', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029, useHexAddressInParameter: true });
    const { request } = conflux.cfx.call.request({ to: MAINNET_ADDRESS });
    const copied = { ...request };

    // On matching network, Conflux.request and BatchRequester strip _expectedNetworkId before transport
    const transportReq = jest.spyOn(conflux.provider, '_request').mockResolvedValue({ result: '0x' });
    await conflux.request(request);
    expect(transportReq.mock.calls[0][0]).toMatchObject({ method: 'cfx_call', params: [{ to: HEX_ADDRESS }, undefined] });
    expect(transportReq.mock.calls[0][0]._expectedNetworkId).toBeUndefined();

    const sendBatch = spyBatch(conflux, ['0x']);
    const okBatch = conflux.BatchRequest();
    okBatch.add({ request: copied });
    await okBatch.execute();
    expect(sendBatch.mock.calls[0][0][0]).toEqual({ method: 'cfx_call', params: [{ to: HEX_ADDRESS }, undefined] });

    // Direct provider submission rejects requests still carrying _expectedNetworkId
    await expect(conflux.provider.request(request)).rejects.toThrow('network constraint');
    await expect(conflux.provider.batch([request])).rejects.toThrow('network constraint');
    await expect(conflux.provider.batch([copied])).rejects.toThrow('network constraint');

    // After switching to testnet, both intact and spread copies are rejected in Conflux.request and BatchRequester
    conflux.networkId = 1;
    await expect(conflux.request(request)).rejects.toThrow('`to` address\'s networkId does not match current RPC\'s networkId');
    await expect(conflux.request(copied)).rejects.toThrow('request networkId does not match current RPC\'s networkId');

    const badBatch = conflux.BatchRequest();
    badBatch.add({ request: copied });
    await expect(badBatch.execute()).rejects.toThrow('request networkId does not match current RPC\'s networkId');
  });

  test('Conflux.request validates cfx_sendTransaction prefixes, chainId, and unconfigured RPC networkId', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    const providerReq = jest.spyOn(conflux.provider, 'request').mockResolvedValue('0xhash');

    await expect(conflux.request({
      method: 'cfx_sendTransaction',
      params: [{ from: MAINNET_ADDRESS, to: TESTNET_ADDRESS }],
    })).rejects.toThrow('`to` address\'s networkId does not match current RPC\'s networkId');

    await expect(conflux.request({
      method: 'cfx_sendTransaction',
      params: [{ from: MAINNET_ADDRESS, to: MAINNET_ADDRESS, chainId: 1 }],
    })).rejects.toThrow('`from` address\'s networkId does not match transaction chainId');
    expect(providerReq).not.toHaveBeenCalled();

    // Unconfigured client resolves RPC status once for eager base32 descriptors
    const eager = conflux.cfx.call.request({ to: MAINNET_ADDRESS }).request;
    const unconfigured = new Conflux({ url: 'http://localhost:12537' });
    const getStatus = jest.spyOn(unconfigured.cfx, 'getStatus').mockResolvedValue(status(1));
    const unconfiguredProviderReq = jest.spyOn(unconfigured.provider, 'request').mockResolvedValue('0x');

    await expect(unconfigured.request(eager)).rejects.toThrow('`to` address\'s networkId does not match current RPC\'s networkId');
    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(unconfiguredProviderReq).not.toHaveBeenCalled();

    // Direct cfx.call reuses resolved networkId without a second getStatus call
    getStatus.mockClear();
    getStatus.mockResolvedValue(status(1029));
    await expect(unconfigured.cfx.call({ to: MAINNET_ADDRESS })).resolves.toEqual('0x');
    expect(getStatus).toHaveBeenCalledTimes(1);
  });

  test('BatchRequester snapshots eager call/estimate params against later mutations', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    const account = conflux.wallet.addPrivateKey(KEY);
    let resolveNonce;
    const noncePromise = new Promise(resolve => { resolveNonce = resolve; });
    jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockReturnValue(noncePromise);
    const sendBatch = spyBatch(conflux, ['0x', '0x1']);

    const otherMainnet = format.address('0x1999999999999999999999999999999999999999', 1029);
    const descriptor = conflux.cfx.call.request({ to: MAINNET_ADDRESS, data: '0x01' });
    const batch = conflux.BatchRequest();
    batch.add(descriptor);
    batch.addTransaction({ ...common, nonce: undefined, from: account.address, to: MAINNET_ADDRESS, gasPrice: 1, type: 0 });

    const pending = batch.execute();
    descriptor.request.params[0].to = otherMainnet;
    descriptor.request.params[0].data = '0x02';
    resolveNonce(BigInt(1));
    await pending;

    expect(sendBatch.mock.calls[0][0][0].params[0]).toEqual({ to: MAINNET_ADDRESS, data: '0x01' });
  });

  test('deferred call/estimate requests expose JSON-safe normalized params and survive JSON round-trips with BigInt and Buffer', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const sendBatch = spyBatch(conflux, ['0x']);

    const { request, decoder } = conflux.cfx.call.request({
      from: Buffer.from(HEX_ADDRESS.slice(2), 'hex'),
      to: MAINNET_ADDRESS,
      value: BigInt(10),
      data: Buffer.from([0xab, 0xcd]),
      accessList: [[Buffer.from(HEX_ADDRESS.slice(2), 'hex'), [Buffer.alloc(32, 1)]]],
    });

    const json = JSON.stringify(request);
    const parsed = JSON.parse(json);
    expect(parsed.params[0]).toEqual({
      from: HEX_ADDRESS,
      to: MAINNET_ADDRESS,
      value: '0xa',
      data: '0xabcd',
      accessList: [{ address: HEX_ADDRESS, storageKeys: [`0x${'01'.repeat(32)}`] }],
    });

    const batch = conflux.BatchRequest();
    batch.add({ request: parsed, decoder });
    await batch.execute();
    expect(sendBatch.mock.calls[0][0][0].params[0]).toEqual({
      from: MAINNET_ADDRESS,
      to: MAINNET_ADDRESS,
      value: '0xa',
      data: '0xabcd',
      accessList: [{ address: MAINNET_ADDRESS, storageKeys: [`0x${'01'.repeat(32)}`] }],
    });
  });

  test('contract call encoded before networkId is known validates base32 address arguments against RPC networkId', async () => {
    const abi = [{ type: 'function', name: 'transfer', inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [] }];
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const sendBatch = spyBatch(conflux, ['0x']);
    const providerReq = jest.spyOn(conflux.provider, 'request').mockResolvedValue('0x');

    const contract = conflux.Contract({ abi, address: MAINNET_ADDRESS });
    const badTx = contract.transfer(TESTNET_ADDRESS, 1);
    const goodTx = contract.transfer(MAINNET_ADDRESS, 1);

    await expect(badTx.call()).rejects.toThrow('address argument\'s networkId does not match current RPC\'s networkId');
    await expect(badTx.estimateGasAndCollateral()).rejects.toThrow('address argument\'s networkId does not match current RPC\'s networkId');
    await expect(badTx.sendTransaction({ from: MAINNET_ADDRESS })).rejects.toThrow('address argument\'s networkId does not match current RPC\'s networkId');
    expect(() => new Transaction({ ...common, gasPrice: 1, type: 0, chainId: 1029, to: badTx.to, data: badTx.data, _argNetworkIds: badTx._argNetworkIds }).sign(KEY, 1029))
      .toThrow('address argument\'s networkId does not match transaction chainId');
    // Preserved across ordinary Transaction spread and account.signTransaction
    const wrapped = new Transaction(badTx);
    const { account } = createConflux();
    await expect(account.signTransaction({ ...wrapped, ...common, gasPrice: 1, type: 0, chainId: 1029 }))
      .rejects.toThrow('address argument\'s networkId does not match transaction chainId');

    // Replacing data on MethodTransaction drops stale argument constraints or adopts replacement's constraints
    const otherMainnet = format.address('0x1999999999999999999999999999999999999999', 1029);
    const hexContract = conflux.Contract({ abi, address: HEX_ADDRESS });
    const badHexTx = hexContract.transfer(TESTNET_ADDRESS, 1);
    const goodHexTx = hexContract.transfer(otherMainnet, 1);
    // Caller can not strip _argNetworkIds when calldata is unchanged (or equivalent Buffer bytes),
    // and merging equal calldata preserves the union of both transactions' argument network IDs
    await expect(badHexTx.call({ _argNetworkIds: [] })).rejects.toThrow('address argument\'s networkId does not match current RPC\'s networkId');
    await expect(badHexTx.call({ data: Buffer.from(badHexTx.data.slice(2), 'hex') }))
      .rejects.toThrow('address argument\'s networkId does not match current RPC\'s networkId');
    const hexArgTx = hexContract.transfer(HEX_ADDRESS, 1);
    await expect(hexArgTx.call(badHexTx)).rejects.toThrow('address argument\'s networkId does not match current RPC\'s networkId');
    await expect(badHexTx.call({ data: goodHexTx.data })).resolves.toBeUndefined();
    await expect(goodHexTx.call(badHexTx)).rejects.toThrow('address argument\'s networkId does not match current RPC\'s networkId');

    const badBatch = conflux.BatchRequest();
    badBatch.add(badTx.request());
    await expect(badBatch.execute()).rejects.toThrow('address argument\'s networkId does not match current RPC\'s networkId');

    // JSON round-trip of deferred contract call request preserves argument network check
    const { request, decoder } = badTx.request();
    const roundTripBatch = conflux.BatchRequest();
    roundTripBatch.add({ request: JSON.parse(JSON.stringify(request)), decoder });
    await expect(roundTripBatch.execute()).rejects.toThrow('address argument\'s networkId does not match current RPC\'s networkId');
    expect(sendBatch).not.toHaveBeenCalled();

    await expect(goodTx.call()).resolves.toBeUndefined();
    expect(providerReq).toHaveBeenCalledTimes(2);
  });

  test('direct signing validates caller-supplied from prefix, networkId vs chainId, and unwraps existing AccessList instances', async () => {
    const { account } = createConflux();
    await expect(account.signTransaction({ ...common, from: TESTNET_ADDRESS, to: HEX_ADDRESS, gasPrice: 1, type: 0, chainId: 1029 }))
      .rejects.toThrow('`from` address\'s networkId does not match transaction chainId');
    expect(() => new Transaction({ ...common, to: HEX_ADDRESS, gasPrice: 1, type: 0, chainId: 1 }).sign(KEY, 1029))
      .toThrow('`networkId` does not match transaction chainId');
    await expect(account.signTransaction({ ...common, to: HEX_ADDRESS, gasPrice: 1, type: 0, chainId: 1 }))
      .rejects.toThrow('`networkId` does not match transaction chainId');

    const typedTx = new Transaction({ ...common, to: HEX_ADDRESS, gasPrice: 1, type: 1, chainId: 1029, accessList: [[TESTNET_ADDRESS, STORAGE_KEYS]] });
    await expect(account.signTransaction(typedTx))
      .rejects.toThrow('`accessList` address\'s networkId does not match transaction chainId');

    const validTypedTx = new Transaction({ ...common, to: HEX_ADDRESS, gasPrice: 1, type: 1, chainId: 1029, accessList: [[MAINNET_ADDRESS, STORAGE_KEYS]] });
    await expect(account.signTransaction(validTypedTx)).resolves.toBeInstanceOf(Transaction);
  });

  test('deferred descriptor is JSON-serializable, isolates buildRequest snapshot, and captures copied request method', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    let resolveStatus;
    const statusPromise = new Promise(resolve => { resolveStatus = resolve; });
    jest.spyOn(conflux.cfx, 'getStatus').mockReturnValue(statusPromise);
    const sendBatch = spyBatch(conflux, ['0x', '0x']);

    const descriptor = conflux.cfx.call.request({ to: MAINNET_ADDRESS, data: '0x01', value: BigInt(1) });
    expect(() => JSON.stringify(descriptor)).not.toThrow();

    const copied = { ...descriptor.request };
    const batch = conflux.BatchRequest();
    batch.add(descriptor);
    batch.add({ request: copied });

    // Mutating exposed validation snapshot or copied request method while status is pending has no effect
    descriptor.request.deferredFormat.txAddresses.data = '0x02';
    const pending = batch.execute();
    copied.method = 'cfx_sendTransaction';
    resolveStatus(status(1029));
    await pending;

    const [first, second] = sendBatch.mock.calls[0][0];
    expect(first).toEqual({ method: 'cfx_call', params: [{ to: MAINNET_ADDRESS, data: '0x01', value: '0x1' }, undefined] });
    expect(second).toEqual(first);
  });

  test('BatchRequester snapshots requests at execute start and avoids unnecessary status lookup for low-level hex calls', async () => {
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    const getStatus = jest.spyOn(conflux.cfx, 'getStatus');
    const sendBatch = spyBatch(conflux, ['0x']);

    // Low-level wire-ready hex call does not trigger getStatus
    const lowLevelBatch = conflux.BatchRequest();
    lowLevelBatch.add({ request: { method: 'cfx_call', params: [{ to: HEX_ADDRESS }] } });
    await lowLevelBatch.execute();
    expect(getStatus).not.toHaveBeenCalled();
    expect(sendBatch).toHaveBeenCalledTimes(1);

    // Concurrent add() during execute() can not smuggle an unchecked foreign hex request into the running batch
    const mainnetConflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029, useHexAddressInParameter: true });
    const testnetConflux = new Conflux({ url: 'http://localhost:12537', networkId: 1, useHexAddressInParameter: true });
    const foreignReq = testnetConflux.cfx.call.request({ to: TESTNET_ADDRESS });
    const account = mainnetConflux.wallet.addPrivateKey(KEY);
    let resolveNonce;
    jest.spyOn(mainnetConflux.advanced, 'getNextUsableNonce').mockReturnValue(new Promise(resolve => { resolveNonce = resolve; }));
    const mainnetBatchSpy = spyBatch(mainnetConflux, ['0x1']);

    const batch = mainnetConflux.BatchRequest();
    batch.addTransaction({ ...common, nonce: undefined, from: account.address, to: MAINNET_ADDRESS, gasPrice: 1, type: 0 });
    const running = batch.execute();
    batch.add(foreignReq);
    resolveNonce(BigInt(1));
    await running;

    expect(mainnetBatchSpy.mock.calls[0][0]).toHaveLength(1);
    await expect(batch.execute()).rejects.toThrow('`to` address\'s networkId does not match current RPC\'s networkId');
  });

  test('populateTransaction validates sender before RPC reads and preserves prototype getters during gas estimation', async () => {
    const { conflux, account } = createConflux();
    const requestSpy = jest.spyOn(conflux.provider, 'request');
    const badOpts = { from: '0x1234', nonce: 1, to: MAINNET_ADDRESS };
    await expect(conflux.cfx.populateTransaction(badOpts)).rejects.toThrow('hex40');
    expect(requestSpy).not.toHaveBeenCalled();
    expect(badOpts.epochHeight).toBeUndefined();

    const estimateSpy = jest.spyOn(conflux.cfx, 'estimateGasAndCollateral').mockResolvedValue({
      gasUsed: BigInt(30000), gasLimit: BigInt(30000), storageCollateralized: BigInt(64),
    });
    class GetterTx {
      constructor() {
        this.from = account.address;
        this.nonce = 1;
        this.epochHeight = 1;
        this.gasPrice = 1;
        this.type = 0;
        this.data = '0x1234';
      }

      get to() {
        return MAINNET_ADDRESS;
      }
    }
    await conflux.cfx.populateTransaction(new GetterTx());
    expect(estimateSpy).toHaveBeenCalledTimes(1);
    expect(estimateSpy.mock.calls[0][0].to).toEqual(MAINNET_ADDRESS);

    // Public populateTransaction uses a snapshot so mutating options.to mid-flight can not leak unchecked recipient
    let resolveNonce;
    jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockReturnValue(new Promise(resolve => { resolveNonce = resolve; }));
    const liveOpts = { ...common, nonce: undefined, from: account.address, to: MAINNET_ADDRESS, gasPrice: 1, type: 0 };
    const popPromise = conflux.cfx.populateTransaction(liveOpts);
    liveOpts.to = TESTNET_ADDRESS;
    resolveNonce(BigInt(5));
    const populated = await popPromise;
    expect(populated.to).toEqual(MAINNET_ADDRESS);
    expect(liveOpts.to).toEqual(MAINNET_ADDRESS);

    // Base32 mode with hex sender, networkId 1029, and chainId 1 rejects before RPC reads
    const reqSpy2 = jest.spyOn(conflux.provider, 'request').mockClear();
    await expect(conflux.cfx.populateTransaction({ ...common, nonce: undefined, from: HEX_ADDRESS, to: HEX_ADDRESS, gasPrice: 1, type: 0, chainId: 1 }))
      .rejects.toThrow('`from` address\'s networkId does not match transaction chainId');
    expect(reqSpy2).not.toHaveBeenCalled();

    // populateTransaction on a Transaction instance preserves its AccessList wrapper so encode() works
    const txWithAl = new Transaction({ ...common, nonce: 1, from: account.address, to: MAINNET_ADDRESS, gasPrice: 1, type: 1, accessList: [[MAINNET_ADDRESS, STORAGE_KEYS]] });
    const populatedTx = await conflux.cfx.populateTransaction(txWithAl);
    expect(populatedTx.accessList).toBeInstanceOf(AccessList);
    expect(() => populatedTx.encode()).not.toThrow();

    // Adding a previously absent tx field mid-flight returns the independent validated snapshot instead of the diverged object
    let resolveNonce2;
    jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockReturnValue(new Promise(resolve => { resolveNonce2 = resolve; }));
    const deployOpts = { ...common, nonce: undefined, from: account.address, data: '0x6000', gasPrice: 1, type: 0 };
    const deployPromise = conflux.cfx.populateTransaction(deployOpts);
    deployOpts.to = TESTNET_ADDRESS;
    resolveNonce2(BigInt(8));
    const populatedDeploy = await deployPromise;
    expect(populatedDeploy).not.toBe(deployOpts);
    expect(populatedDeploy.to).toBeUndefined();
  });

  test('Conflux.request and local sendTransaction abort if networkId changes to a conflicting network mid-flight', async () => {
    // 1. Conflux.request rejects conflicting live vs verified networkId after status lookup
    const uncfg = new Conflux({ url: 'http://localhost:12537', useHexAddressInParameter: true });
    let resolveStatus;
    jest.spyOn(uncfg.cfx, 'getStatus').mockReturnValue(new Promise(resolve => { resolveStatus = resolve; }));
    const providerReq = jest.spyOn(uncfg.provider, 'request').mockResolvedValue('0x');
    const callPending = uncfg.cfx.call({ to: TESTNET_ADDRESS });
    uncfg.networkId = 1029;
    resolveStatus(status(1));
    await expect(callPending).rejects.toThrow('networkId changed while request was being prepared');
    expect(providerReq).not.toHaveBeenCalled();

    // 2. Local wallet sendTransaction rechecks live networkId after async signing before broadcasting
    const localConflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    const localAccount = localConflux.wallet.addPrivateKey(KEY);
    let resolveSign;
    const origSign = localAccount.signTransaction.bind(localAccount);
    jest.spyOn(localAccount, 'signTransaction').mockImplementation(tx => new Promise(resolve => {
      resolveSign = () => resolve(origSign(tx));
    }));
    const sendRawSpy = jest.spyOn(localConflux.cfx, 'sendRawTransaction').mockResolvedValue('0xhash');
    const sendPending = localConflux.cfx.sendTransaction({ ...common, from: localAccount.address, to: MAINNET_ADDRESS, gasPrice: 1, type: 0 }).then(x => x);
    await new Promise(resolve => setImmediate(resolve));
    localConflux.networkId = 1;
    resolveSign();
    await expect(sendPending).rejects.toThrow('networkId changed while transaction was being signed');
    expect(sendRawSpy).not.toHaveBeenCalled();
  });

  test('BatchRequester caches signed raw tx on retry, isolates nonce maps on clear(), snapshots raw tx params, preserves deferred id, and aborts on conflicting networkId switch', async () => {
    // 1. Retry after provider.batch timeout reuses cached signed raw tx (same nonce)
    const retryConflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    const retryAccount = retryConflux.wallet.addPrivateKey(KEY);
    jest.spyOn(retryConflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(7));
    let attempts = 0;
    const submittedRaws = [];
    jest.spyOn(retryConflux.provider, '_requestBatch').mockImplementation(async dataArray => {
      attempts += 1;
      submittedRaws.push(dataArray[0].params[0]);
      if (attempts === 1) {
        throw new Error('timeout');
      }
      return dataArray.map(d => ({ jsonrpc: '2.0', id: d.id, result: '0xhash' }));
    });
    const retryBatch = retryConflux.BatchRequest();
    retryBatch.addTransaction({ ...common, nonce: undefined, from: retryAccount.address, to: MAINNET_ADDRESS, gasPrice: 1, type: 0 });
    await expect(retryBatch.execute()).rejects.toThrow('timeout');
    await expect(retryBatch.execute()).resolves.toEqual(['0xhash']);
    expect(submittedRaws[0]).toEqual(submittedRaws[1]);
    expect(Transaction.decodeRaw(submittedRaws[1]).nonce).toEqual(BigInt(7));

    // Retrying cached signed batch on a different network rejects via _expectedNetworkId
    retryConflux.networkId = 1;
    await expect(retryBatch.execute()).rejects.toThrow('request networkId does not match current RPC\'s networkId');

    // 1b. Pre-signing failure does not leak nonce reservations (retry gets the same nonce, no gap)
    const gapConflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    const gapAccount = gapConflux.wallet.addPrivateKey(KEY);
    jest.spyOn(gapConflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(7));
    let resolveGapEst;
    const estSpy = jest.spyOn(gapConflux.cfx, 'estimateGasAndCollateral')
      .mockImplementationOnce(() => new Promise(resolve => { resolveGapEst = resolve; }))
      .mockResolvedValue({ gasLimit: BigInt(21000), storageCollateralized: BigInt(0) });
    const gapBatchSpy = spyBatch(gapConflux, ['0xhash']);
    const gapBatch = gapConflux.BatchRequest();
    gapBatch.addTransaction({ ...common, nonce: undefined, gas: undefined, from: gapAccount.address, to: MAINNET_ADDRESS, gasPrice: 1, type: 0 });
    const gapPending = gapBatch.execute();
    // Overlapping execute() is rejected while first is in progress
    await expect(gapBatch.execute()).rejects.toThrow('already in progress');
    await new Promise(resolve => setImmediate(resolve));
    gapConflux.networkId = 1;
    resolveGapEst({ gasLimit: BigInt(21000), storageCollateralized: BigInt(0) });
    await expect(gapPending).rejects.toThrow('networkId changed while batch execution was in progress');
    // Switch back and retry: nonce 7 is allocated (not 8)
    gapConflux.networkId = 1029;
    await gapBatch.execute();
    expect(estSpy).toHaveBeenCalledTimes(2);
    expect(Transaction.decodeRaw(gapBatchSpy.mock.calls[0][0][0].params[0]).nonce).toEqual(BigInt(7));

    // 2. clear() during in-flight execute() does not wipe in-flight nonce reservations
    const clearConflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    const clearAccount = clearConflux.wallet.addPrivateKey(KEY);
    let resolveClearNonce;
    jest.spyOn(clearConflux.advanced, 'getNextUsableNonce').mockReturnValue(new Promise(resolve => { resolveClearNonce = resolve; }));
    const clearSpy = spyBatch(clearConflux, ['0x1', '0x2']);
    const clearBatch = clearConflux.BatchRequest();
    clearBatch.addTransaction({ ...common, nonce: 10, from: clearAccount.address, to: MAINNET_ADDRESS, gasPrice: 1, type: 0 });
    clearBatch.addTransaction({ ...common, nonce: undefined, from: clearAccount.address, to: MAINNET_ADDRESS, gasPrice: 1, type: 0 });
    const clearPending = clearBatch.execute();
    clearBatch.clear();
    resolveClearNonce(BigInt(10));
    await clearPending;
    const clearNonces = clearSpy.mock.calls[0][0].map(r => Transaction.decodeRaw(r.params[0]).nonce);
    expect(clearNonces).toEqual([BigInt(10), BigInt(11)]);

    // 3. Snapshot raw tx params array so mutating caller array can not swap signed bytes
    const rawConflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    const rawAccount = rawConflux.wallet.addPrivateKey(KEY);
    let resolveRawNonce;
    jest.spyOn(rawConflux.advanced, 'getNextUsableNonce').mockReturnValue(new Promise(resolve => { resolveRawNonce = resolve; }));
    const rawSpy = spyBatch(rawConflux, ['0x1', '0x2']);
    const raw1 = new Transaction({ ...common, nonce: 4, to: MAINNET_ADDRESS, gasPrice: 1, type: 0, chainId: 1029 }).sign(KEY, 1029).serialize();
    const raw2 = new Transaction({ ...common, nonce: 99, to: MAINNET_ADDRESS, gasPrice: 1, type: 0, chainId: 1029 }).sign(KEY, 1029).serialize();
    const rawParams = [raw1];
    const rawBatch = rawConflux.BatchRequest();
    rawBatch.add({ request: { method: 'cfx_sendRawTransaction', params: rawParams } });
    rawBatch.addTransaction({ ...common, nonce: undefined, from: rawAccount.address, to: MAINNET_ADDRESS, gasPrice: 1, type: 0 });
    const rawPending = rawBatch.execute();
    rawParams[0] = raw2;
    resolveRawNonce(BigInt(4));
    await rawPending;
    expect(rawSpy.mock.calls[0][0][0].params[0]).toEqual(raw1);
    expect(Transaction.decodeRaw(rawSpy.mock.calls[0][0][1].params[0]).nonce).toEqual(BigInt(5));

    // 4. Preserve caller-supplied JSON-RPC id on deferred requests
    const idConflux = new Conflux({ url: 'http://localhost:12537' });
    jest.spyOn(idConflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const transportIds = [];
    jest.spyOn(idConflux.provider, '_requestBatch').mockImplementation(async dataArray => {
      transportIds.push(...dataArray.map(d => d.id));
      return dataArray.map(d => ({ jsonrpc: '2.0', id: d.id, result: '0x' }));
    });
    const desc = idConflux.cfx.call.request({ to: MAINNET_ADDRESS, value: BigInt(1) });
    desc.request.id = 'custom-rpc-id';
    const idBatch = idConflux.BatchRequest();
    idBatch.add(desc);
    await idBatch.execute();
    expect(transportIds).toEqual(['custom-rpc-id']);

    // 5. Abort if conflux.networkId changes to a conflicting network during preparation
    const switchConflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
    const switchAccount = switchConflux.wallet.addPrivateKey(KEY);
    let resolveSwitchGas;
    jest.spyOn(switchConflux.cfx, 'gasPrice').mockReturnValue(new Promise(resolve => { resolveSwitchGas = resolve; }));
    const switchBatch = switchConflux.BatchRequest();
    switchBatch.addTransaction({ ...common, gasPrice: undefined, from: switchAccount.address, to: MAINNET_ADDRESS, type: 0 });
    const switchPending = switchBatch.execute();
    switchConflux.networkId = 1;
    resolveSwitchGas(BigInt(1));
    await expect(switchPending).rejects.toThrow('networkId changed while batch execution was in progress');
  });

  test('snapshotTxOptions copies mutable numeric objects by value', async () => {
    const Big = require('big.js'); // eslint-disable-line global-require
    const conflux = new Conflux({ url: 'http://localhost:12537' });
    jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue(status(1029));
    const sendBatch = spyBatch(conflux, ['0x']);

    const mutableBig = new Big('10');
    const batch = conflux.BatchRequest();
    batch.add(conflux.cfx.call.request({ to: MAINNET_ADDRESS, value: mutableBig }));
    mutableBig.c[0] = 9;
    await batch.execute();
    expect(sendBatch.mock.calls[0][0][0].params[0].value).toEqual('0xa');
  });
});

test('AccessListEntry instances are checked with the networkId of the RPC', async () => {
  const { conflux, account } = createConflux();
  const { entries } = new AccessList([[TESTNET_ADDRESS, STORAGE_KEYS]]);
  const message = '`accessList` address\'s networkId does not match current RPC\'s networkId';

  await expect(conflux.cfx.populateAndSignTransaction({
    ...common, from: account.address, to: HEX_ADDRESS, chainId: 1, type: 1, gasPrice: 1, accessList: entries,
  })).rejects.toThrow(message);
  await expect(conflux.cfx.estimateGasAndCollateral({ to: HEX_ADDRESS, accessList: entries })).rejects.toThrow(message);
  await expect(conflux.cfx.sendTransaction({ from: HEX_ADDRESS, to: HEX_ADDRESS, accessList: entries })).rejects.toThrow(message);
});

test('contract decodes and encodes addresses with the current networkId', () => {
  const abi = [{ type: 'function', name: 'f', inputs: [{ name: 'a', type: 'address' }], outputs: [{ name: 'b', type: 'address' }] }];
  const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1 });
  const contract = conflux.Contract({ abi });
  const output = `0x${HEX_ADDRESS.slice(2).padStart(64, '0')}`;
  expect(contract.f.decodeOutputs(output)).toEqual(TESTNET_ADDRESS);

  conflux.networkId = 1029;
  const decoded = contract.f.decodeOutputs(output);
  expect(decoded).toEqual(MAINNET_ADDRESS);
  expect(contract.f(decoded).data.slice(10)).toEqual(output.slice(2));
});

test('in-flight contract call and batch decode outputs with the request networkId even if networkId changes', async () => {
  const abi = [{ type: 'function', name: 'f', inputs: [], outputs: [{ name: 'b', type: 'address' }] }];
  const output = `0x${HEX_ADDRESS.slice(2).padStart(64, '0')}`;
  const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1 });
  const contract = conflux.Contract({ abi, address: TESTNET_ADDRESS });

  let resolveCall;
  jest.spyOn(conflux.provider, 'request').mockImplementation(() => new Promise(resolve => { resolveCall = resolve; }));
  const callPromise = contract.f().call();
  conflux.networkId = 1029;
  resolveCall(output);
  await expect(callPromise).resolves.toEqual(TESTNET_ADDRESS);

  conflux.networkId = 1;
  let resolveBatch;
  let markBatchStarted;
  const batchStarted = new Promise(resolve => { markBatchStarted = resolve; });
  jest.spyOn(conflux.provider, '_requestBatch').mockImplementation(dataArray => new Promise(resolve => {
    resolveBatch = () => resolve(dataArray.map(data => ({ jsonrpc: '2.0', id: data.id, result: output })));
    markBatchStarted();
  }));
  const batch = conflux.BatchRequest();
  batch.add(contract.f().request());
  const batchPromise = batch.execute();
  await batchStarted;
  conflux.networkId = 1029;
  resolveBatch();
  await expect(batchPromise).resolves.toEqual([TESTNET_ADDRESS]);

  // standalone decodeOutputs still uses the live networkId, and works as Array.prototype.map callback
  expect([output, output].map(contract.f.decodeOutputs.bind(contract.f))).toEqual([MAINNET_ADDRESS, MAINNET_ADDRESS]);
});

test('contract address[] outputs preserve hex format while scalar address outputs match between call and batch when unconfigured', async () => {
  const abi = [
    { type: 'function', name: 'arr', inputs: [], outputs: [{ name: 'addrs', type: 'address[]' }] },
    { type: 'function', name: 'scalar', inputs: [], outputs: [{ name: 'addr', type: 'address' }] },
  ];
  const scalarOutput = `0x${HEX_ADDRESS.slice(2).padStart(64, '0')}`;
  const arrayOutput = `0x${'0'.repeat(62)}20${'0'.repeat(63)}1${HEX_ADDRESS.slice(2).padStart(64, '0')}`;

  const configured = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });
  const cfgContract = configured.Contract({ abi, address: MAINNET_ADDRESS });
  jest.spyOn(configured.provider, 'request').mockResolvedValue(arrayOutput);
  spyBatch(configured, [arrayOutput]);

  expect(cfgContract.arr.decodeOutputs(arrayOutput)).toEqual([HEX_ADDRESS]);
  await expect(cfgContract.arr().call()).resolves.toEqual([HEX_ADDRESS]);
  const cfgBatch = configured.BatchRequest();
  cfgBatch.add(cfgContract.arr().request());
  await expect(cfgBatch.execute()).resolves.toEqual([[HEX_ADDRESS]]);

  // Unconfigured client decodes scalar address consistently (hex) in call and batch, regardless of other batch entries
  const unconfigured = new Conflux({ url: 'http://localhost:12537', useHexAddressInParameter: true });
  jest.spyOn(unconfigured.cfx, 'getStatus').mockResolvedValue({ chainId: 1029, networkId: 1029, latestCheckpoint: 0, latestConfirmed: 0, latestState: 0, latestFinalized: 0, epochNumber: 1, blockNumber: 1, pendingTxNumber: 0, bestHash: `0x${'0'.repeat(64)}` });
  jest.spyOn(unconfigured.provider, 'request').mockResolvedValue(scalarOutput);
  spyBatch(unconfigured, [scalarOutput, '0x']);

  const uncfgContract = unconfigured.Contract({ abi, address: HEX_ADDRESS });
  await expect(uncfgContract.scalar().call()).resolves.toEqual(HEX_ADDRESS);

  const batch = unconfigured.BatchRequest();
  batch.add(uncfgContract.scalar().request());
  batch.add(unconfigured.cfx.call.request({ to: MAINNET_ADDRESS }));
  const [scalarRes] = await batch.execute();
  expect(scalarRes).toEqual(HEX_ADDRESS);
});

test('in-flight contract getLogs and subscribeLogs decode indexed and non-indexed addresses with initial networkId', async () => {
  const abi = [{
    type: 'event',
    name: 'Transfer',
    anonymous: false,
    inputs: [
      { indexed: true, name: 'from', type: 'address' },
      { indexed: false, name: 'to', type: 'address' },
    ],
  }];
  const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1 });
  const contract = conflux.Contract({ abi, address: TESTNET_ADDRESS });
  const paddedAddr = `0x${HEX_ADDRESS.slice(2).padStart(64, '0')}`;
  const rawLog = { topics: [contract.Transfer.signature, paddedAddr], data: paddedAddr };

  let resolveLogs;
  jest.spyOn(conflux.cfx, 'getLogs').mockReturnValue(new Promise(resolve => { resolveLogs = resolve; }));
  const logsPromise = contract.Transfer(null, null).getLogs();
  conflux.networkId = 1029;
  resolveLogs([{ ...rawLog }]);
  const [decodedLog] = await logsPromise;
  expect(decodedLog.arguments.from).toEqual(TESTNET_ADDRESS);
  expect(decodedLog.arguments.to).toEqual(TESTNET_ADDRESS);

  // subscribeLogs captures networkId at subscription start as well
  conflux.networkId = 1;
  const listeners = [];
  jest.spyOn(conflux, 'subscribeLogs').mockResolvedValue({
    on(_event, fn) { listeners.push(fn); },
  });
  await contract.Transfer(null, null).subscribeLogs();
  conflux.networkId = 1029;
  const subLog = { ...rawLog };
  listeners[0](subLog);
  expect(subLog.arguments.from).toEqual(TESTNET_ADDRESS);
  expect(subLog.arguments.to).toEqual(TESTNET_ADDRESS);

  // standalone decodeLog still uses live networkId and works with Array.prototype.map
  const mapped = [rawLog, rawLog].map(contract.Transfer.decodeLog.bind(contract.Transfer));
  expect(mapped[1].from).toEqual(MAINNET_ADDRESS);
  expect(mapped[1].to).toEqual(MAINNET_ADDRESS);
});

test('contract event filter validates indexed base32 address arguments against RPC networkId', async () => {
  const abi = [{
    type: 'event',
    name: 'Transfer',
    anonymous: false,
    inputs: [
      { indexed: true, name: 'from', type: 'address' },
      { indexed: true, name: 'to', type: 'address' },
    ],
  }];
  const conflux = new Conflux({ url: 'http://localhost:12537' });
  jest.spyOn(conflux.cfx, 'getStatus').mockResolvedValue({ chainId: 1029, networkId: 1029, latestCheckpoint: 0, latestConfirmed: 0, latestState: 0, latestFinalized: 0, epochNumber: 1, blockNumber: 1, pendingTxNumber: 0, bestHash: `0x${'0'.repeat(64)}` });
  const getLogsSpy = jest.spyOn(conflux.cfx, 'getLogs').mockResolvedValue([]);
  const subLogsSpy = jest.spyOn(conflux, 'subscribeLogs').mockResolvedValue({ on: () => {} });

  const contract = conflux.Contract({ abi, address: HEX_ADDRESS });
  const badFilter = contract.Transfer(TESTNET_ADDRESS, null);
  await expect(badFilter.getLogs()).rejects.toThrow('address argument\'s networkId does not match current RPC\'s networkId');
  await expect(badFilter.subscribeLogs()).rejects.toThrow('address argument\'s networkId does not match current RPC\'s networkId');
  // Partial topic override retaining the testnet sender (directly or in an OR list) is still rejected
  const otherTopic = `0x${'2'.repeat(64)}`;
  await expect(badFilter.getLogs({ topics: [badFilter.topics[0], badFilter.topics[1], otherTopic] }))
    .rejects.toThrow('address argument\'s networkId does not match current RPC\'s networkId');
  await expect(badFilter.getLogs({ topics: [badFilter.topics[0], [badFilter.topics[1], otherTopic], null] }))
    .rejects.toThrow('address argument\'s networkId does not match current RPC\'s networkId');
  expect(getLogsSpy).not.toHaveBeenCalled();
  expect(subLogsSpy).not.toHaveBeenCalled();

  const goodFilter = contract.Transfer(MAINNET_ADDRESS, null);
  await expect(goodFilter.getLogs()).resolves.toEqual([]);
  expect(getLogsSpy).toHaveBeenCalledTimes(1);

  // Unconfigured client with useHexAddressInParameter formats base32 contract address using resolved networkId
  const hexUncfg = new Conflux({ url: 'http://localhost:12537', useHexAddressInParameter: true });
  jest.spyOn(hexUncfg.cfx, 'getStatus').mockResolvedValue({ chainId: 1029, networkId: 1029, latestCheckpoint: 0, latestConfirmed: 0, latestState: 0, latestFinalized: 0, epochNumber: 1, blockNumber: 1, pendingTxNumber: 0, bestHash: `0x${'0'.repeat(64)}` });
  const hexReqSpy = jest.spyOn(hexUncfg.provider, 'request').mockResolvedValue([]);
  const hexContract = hexUncfg.Contract({ abi, address: MAINNET_ADDRESS });
  await expect(hexContract.Transfer(MAINNET_ADDRESS, null).getLogs()).resolves.toEqual([]);
  expect(hexReqSpy).toHaveBeenCalledTimes(1);
  expect(hexReqSpy.mock.calls[0][0].params[0].address).toEqual([HEX_ADDRESS]);
  expect(hexUncfg.networkId).toBeUndefined();

  // Hex-mode configured contract preserves base32 destination so switching networks later rejects calls and logs
  const hexCfg = new Conflux({ url: 'http://localhost:12537', networkId: 1029, useHexAddressInParameter: true });
  const simpleAbi = [
    { type: 'function', name: 'ping', inputs: [], outputs: [] },
    ...abi,
  ];
  const cfgContract = hexCfg.Contract({ abi: simpleAbi, address: MAINNET_ADDRESS });
  hexCfg.networkId = 1;
  await expect(cfgContract.ping().call()).rejects.toThrow('`to` address\'s networkId does not match current RPC\'s networkId');
  await expect(cfgContract.Transfer(null, null).getLogs()).rejects.toThrow('networkId does not match');
  // Replacing destination via attach() updates the constraint
  cfgContract.attach(TESTNET_ADDRESS);
  const cfgReqSpy = jest.spyOn(hexCfg.provider, 'request').mockResolvedValue('0x');
  await expect(cfgContract.ping().call()).resolves.toBeUndefined();
  expect(cfgReqSpy.mock.calls[0][0].params[0].to).toEqual(HEX_ADDRESS);
});

test('contract created before networkId is known', () => {
  const abi = [{ type: 'function', name: 'f', inputs: [{ name: 'a', type: 'address[]' }], outputs: [] }];
  const original = JSON.parse(JSON.stringify(abi));
  const conflux = new Conflux({ url: 'http://localhost:12537' });
  const contract = conflux.Contract({ abi });
  expect(() => contract.f([TESTNET_ADDRESS])).not.toThrow();

  conflux.networkId = 0;
  expect(() => contract.f([TESTNET_ADDRESS])).toThrow('networkId does not match the contract');
  expect(() => contract.f([`0x2${HEX_ADDRESS.slice(3)}`])).toThrow('invalid Core Space address prefix');
  expect(() => contract.f([HEX_ADDRESS])).not.toThrow();

  conflux.networkId = 1029;
  expect(() => contract.f([TESTNET_ADDRESS])).toThrow('networkId does not match the contract');
  expect(() => contract.f([MAINNET_ADDRESS])).not.toThrow();
  expect(() => contract.f([`0x2${HEX_ADDRESS.slice(3)}`])).toThrow('invalid Core Space address prefix');
  expect(() => conflux.Contract({ abi, skipAddressPrefixCheck: true }).f([`0x2${HEX_ADDRESS.slice(3)}`])).not.toThrow();
  expect(abi).toEqual(original);
});
