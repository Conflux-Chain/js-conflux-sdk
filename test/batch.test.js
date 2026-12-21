const { Conflux, format } = require('../src');
const cfxFormat = require('../src/rpc/types/formatter');
const BatchRequester = require('../src/rpc/BatchRequester');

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

test('RPC methods request builder', () => {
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

  expect(conflux.cfx.call.request({
    from: account.address,
    to: targetAddress,
    value: 1,
  })).toEqual({
    request: {
      method: 'cfx_call',
      params: [{
        from: account.address,
        to: targetAddress,
        value: '0x1',
      }, undefined],
    },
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
