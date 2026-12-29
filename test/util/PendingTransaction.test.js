const { Conflux } = require('../../src');
const MockProvider = require('../../mock/MockProvider');

const conflux = new Conflux({
  defaultGasPrice: 1000000,
});
conflux.provider = new MockProvider();

test('PendingTransaction', async () => {
  const pending = conflux.sendRawTransaction('0x');
  const txHash = await pending;

  const getTransactionByHash = jest.spyOn(conflux, 'getTransactionByHash');
  getTransactionByHash
    .mockResolvedValueOnce(null)
    .mockResolvedValue({ hash: txHash, blockHash: 'blockHash' });

  const getTransactionReceipt = jest.spyOn(conflux, 'getTransactionReceipt');
  getTransactionReceipt
    .mockResolvedValueOnce(null)
    .mockResolvedValue({ transactionHash: txHash, outcomeStatus: 0, contractCreated: 'address' });

  const getConfirmationRiskByHash = jest.spyOn(conflux, 'getConfirmationRiskByHash');
  getConfirmationRiskByHash
    .mockResolvedValueOnce(1)
    .mockResolvedValue(0);

  expect(txHash.startsWith('0x')).toEqual(true);
  expect(await pending.mined({ delta: 0 })).toEqual({ hash: txHash, blockHash: 'blockHash' });
  expect(await pending.executed({ delta: 0 })).toEqual({ transactionHash: txHash, outcomeStatus: 0, contractCreated: 'address' });
  expect(await pending.confirmed({ delta: 0 })).toEqual({ transactionHash: txHash, outcomeStatus: 0, contractCreated: 'address' });

  getTransactionByHash.mockRestore();
  getTransactionReceipt.mockRestore();
  getConfirmationRiskByHash.mockRestore();
});

test('PendingTransaction failed', async () => {
  const getTransactionByHash = jest.spyOn(conflux, 'getTransactionByHash');
  getTransactionByHash.mockResolvedValue({ blockHash: 'blockHash' });

  const pending = conflux.sendRawTransaction('0x');
  const txHash = await pending;

  const getTransactionReceipt = jest.spyOn(conflux, 'getTransactionReceipt');
  getTransactionReceipt.mockResolvedValue({ transactionHash: txHash, outcomeStatus: 1 });

  await expect(pending.confirmed()).rejects.toThrow('executed failed, outcomeStatus 1');

  getTransactionByHash.mockRestore();
  getTransactionReceipt.mockRestore();
});

test('PendingTransaction confirmed ignores null risk and keeps polling', async () => {
  const pending = conflux.sendRawTransaction('0x');
  const txHash = await pending;

  const getTransactionReceipt = jest.spyOn(conflux, 'getTransactionReceipt');
  getTransactionReceipt.mockResolvedValue({
    transactionHash: txHash,
    blockHash: '0xblock',
    outcomeStatus: 0,
  });

  const getConfirmationRiskByHash = jest.spyOn(conflux, 'getConfirmationRiskByHash');
  getConfirmationRiskByHash
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(1e-9);

  const receipt = await pending.confirmed({ delta: 0, timeout: 1000 });
  expect(receipt.transactionHash).toEqual(txHash);
  expect(getConfirmationRiskByHash).toHaveBeenCalledTimes(2);

  getTransactionReceipt.mockRestore();
  getConfirmationRiskByHash.mockRestore();
});

test('PendingTransaction confirmed times out when risk is always null', async () => {
  const pending = conflux.sendRawTransaction('0x');
  const txHash = await pending;

  const getTransactionReceipt = jest.spyOn(conflux, 'getTransactionReceipt');
  getTransactionReceipt.mockResolvedValue({
    transactionHash: txHash,
    blockHash: '0xblock',
    outcomeStatus: 0,
  });

  const getConfirmationRiskByHash = jest.spyOn(conflux, 'getConfirmationRiskByHash');
  getConfirmationRiskByHash.mockResolvedValue(null);

  await expect(pending.confirmed({ delta: 10, timeout: 50 })).rejects.toThrow('confirmed timeout');

  getTransactionReceipt.mockRestore();
  getConfirmationRiskByHash.mockRestore();
});

test('PendingTransaction executed rejects mismatched receipt transactionHash', async () => {
  const pending = conflux.sendRawTransaction('0x');
  await pending;

  const getTransactionReceipt = jest.spyOn(conflux, 'getTransactionReceipt');
  getTransactionReceipt.mockResolvedValue({
    transactionHash: '0x0000000000000000000000000000000000000000000000000000000000000000',
    outcomeStatus: 0,
  });

  await expect(pending.executed({ delta: 0, timeout: 1000 })).rejects.toThrow('mismatch');

  getTransactionReceipt.mockResolvedValue({
    outcomeStatus: 1,
  });

  await expect(pending.executed({ delta: 0, timeout: 1000 })).rejects.toThrow('mismatch');

  getTransactionReceipt.mockRestore();
});

test('PendingTransaction executed accepts matching transactionHash with different case', async () => {
  const pending = conflux.sendRawTransaction('0x');
  const txHash = await pending;
  const upperHash = `0x${txHash.slice(2).toUpperCase()}`;

  const getTransactionReceipt = jest.spyOn(conflux, 'getTransactionReceipt');
  getTransactionReceipt.mockResolvedValue({
    transactionHash: upperHash,
    outcomeStatus: 0,
  });

  const receipt = await pending.executed({ delta: 0, timeout: 1000 });
  expect(receipt.transactionHash).toEqual(upperHash);

  getTransactionReceipt.mockRestore();
});

test('PendingTransaction catch', async () => {
  const call = jest.spyOn(conflux.provider, 'call');

  const hash = await conflux.sendRawTransaction('0x').catch(v => v);
  expect(hash).toMatch(/0x.{64}/);

  call.mockRejectedValueOnce(new Error('XXX'));
  const e = await conflux.sendRawTransaction('0x').catch(v => v);
  expect(e.message).toEqual('XXX');

  call.mockRestore();
});

test('PendingTransaction finally', async () => {
  const call = jest.spyOn(conflux.provider, 'call');
  let called;

  called = false;
  await conflux.sendRawTransaction('0x').finally(() => {
    called = true;
  });
  expect(called).toEqual(true);

  called = false;
  call.mockRejectedValueOnce(new Error('XXX'));
  await expect(
    conflux.sendRawTransaction('0x').finally(() => {
      called = true;
    }),
  ).rejects.toThrow('XXX');
  expect(called).toEqual(true);

  call.mockRestore();
});

test('PendingTransaction then optional reject fn', async () => {
  const call = jest.spyOn(conflux.provider, 'call');
  let called = false;

  call.mockRejectedValueOnce(new Error('XXX'));
  await expect(
    conflux.sendRawTransaction('0x').then(() => {
      called = true;
    }),
  ).rejects.toThrow('XXX');
  expect(called).toEqual(false);
});
