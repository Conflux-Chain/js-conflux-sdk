const { Conflux, Drip, CONST } = require('../../src');

const FROM = 'cfxtest:aasm4c231py7j34fghntcfkdt2nm9xv1tu6jd3r1s7';
const TO = 'cfxtest:aak2rra2njvd77ezwjvx04kkds9fzagfe6d5r8e957';
const BASE_FEE = BigInt('20000000000'); // 20 GDrip

function createMockConflux() {
  const conflux = new Conflux({ networkId: CONST.TESTNET_ID });
  jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(1));
  jest.spyOn(conflux.cfx, 'epochNumber').mockResolvedValue(100);
  jest.spyOn(conflux.cfx, 'getBlockByEpochNumber').mockResolvedValue({
    baseFeePerGas: BASE_FEE,
  });
  jest.spyOn(conflux.cfx, 'maxPriorityFeePerGas').mockResolvedValue(BigInt('1000000000'));
  return conflux;
}

describe('CFX.populateTransaction EIP-1559 fee normalization', () => {
  test('computes numeric BigInt maxFeePerGas when maxPriorityFeePerGas is Drip, decimal string, hex string, or number', async () => {
    const conflux = createMockConflux();
    const expectedPriority = BigInt('1000000000'); // 1 GDrip
    const expectedMaxFee = expectedPriority + BASE_FEE * BigInt(2); // 41 GDrip

    for (const input of [
      Drip.fromGDrip(1),
      '1000000000',
      '0x3b9aca00',
      1000000000,
      BigInt('1000000000'),
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const populated = await conflux.cfx.populateTransaction({
        from: FROM,
        to: TO,
        value: 1,
        maxPriorityFeePerGas: input,
      });

      expect(populated.type).toEqual(CONST.TRANSACTION_TYPE_EIP1559);
      expect(populated.maxPriorityFeePerGas).toEqual(expectedPriority);
      expect(populated.maxFeePerGas).toEqual(expectedMaxFee);
    }
  });

  test('preserves explicit zero maxPriorityFeePerGas without overwriting from RPC', async () => {
    const conflux = createMockConflux();

    for (const zero of [0, BigInt(0), '0', '0x0', Drip.fromGDrip(0)]) {
      // eslint-disable-next-line no-await-in-loop
      const populated = await conflux.cfx.populateTransaction({
        from: FROM,
        to: TO,
        value: 1,
        maxPriorityFeePerGas: zero,
      });

      expect(populated.maxPriorityFeePerGas).toEqual(BigInt(0));
      expect(populated.maxFeePerGas).toEqual(BASE_FEE * BigInt(2));
    }

    expect(conflux.cfx.maxPriorityFeePerGas).not.toHaveBeenCalled();
  });

  test('compares maxFeePerGas and maxPriorityFeePerGas numerically rather than lexicographically', async () => {
    const conflux = createMockConflux();

    await expect(conflux.cfx.populateTransaction({
      from: FROM,
      to: TO,
      value: 1,
      maxFeePerGas: '900000000',
      maxPriorityFeePerGas: '1000000000',
    })).rejects.toThrow('`maxFeePerGas` should not be less than `maxPriorityFeePerGas`');

    const ok = await conflux.cfx.populateTransaction({
      from: FROM,
      to: TO,
      value: 1,
      maxFeePerGas: '1000000000',
      maxPriorityFeePerGas: '900000000',
    });
    expect(ok.maxFeePerGas).toEqual(BigInt('1000000000'));
    expect(ok.maxPriorityFeePerGas).toEqual(BigInt('900000000'));
  });

  test('rejects gasPrice combined with zero maxPriorityFeePerGas', async () => {
    const conflux = createMockConflux();

    await expect(conflux.cfx.populateTransaction({
      from: FROM,
      to: TO,
      value: 1,
      gasPrice: '1000000000',
      maxPriorityFeePerGas: BigInt(0),
    })).rejects.toThrow('`gasPrice` should not be set with `maxFeePerGas` or `maxPriorityFeePerGas`');
  });

  test('preserves explicit maxFeePerGas when baseFeePerGas is 0n, null, or 1e9', async () => {
    for (const baseFee of [BigInt(0), null, BigInt(1e9)]) {
      const conflux = createMockConflux();
      conflux.cfx.getBlockByEpochNumber.mockResolvedValue({ baseFeePerGas: baseFee });
      const gasPriceSpy = jest.spyOn(conflux.cfx, 'gasPrice').mockResolvedValue(BigInt('50000000000'));

      const populated = await conflux.cfx.populateTransaction({
        from: FROM,
        to: TO,
        value: 1,
        maxFeePerGas: BigInt('5000000000'),
      });

      expect(populated.type).toEqual(CONST.TRANSACTION_TYPE_EIP1559);
      expect(populated.maxFeePerGas).toEqual(BigInt('5000000000'));
      expect(populated.maxPriorityFeePerGas).toEqual(BigInt('1000000000'));
      expect(populated.gasPrice).toBeUndefined();
      expect(gasPriceSpy).not.toHaveBeenCalled();
    }
  });

  test('populates default maxFeePerGas when baseFeePerGas is 0n and rejects null baseFeePerGas when estimating maxFeePerGas', async () => {
    const confluxZero = createMockConflux();
    confluxZero.cfx.getBlockByEpochNumber.mockResolvedValue({ baseFeePerGas: BigInt(0) });

    const populated = await confluxZero.cfx.populateTransaction({
      from: FROM,
      to: TO,
      value: 1,
      maxPriorityFeePerGas: BigInt('2000000000'),
    });

    expect(populated.type).toEqual(CONST.TRANSACTION_TYPE_EIP1559);
    expect(populated.maxPriorityFeePerGas).toEqual(BigInt('2000000000'));
    expect(populated.maxFeePerGas).toEqual(BigInt('2000000000'));

    const confluxNull = createMockConflux();
    confluxNull.cfx.getBlockByEpochNumber.mockResolvedValue({ baseFeePerGas: null });
    const tx = {
      from: FROM,
      to: TO,
      value: 1,
      type: 2,
    };

    await expect(confluxNull.cfx.populateTransaction(tx))
      .rejects.toThrow('Block baseFeePerGas is not available for EIP-1559 fee estimation');
    expect(tx.maxPriorityFeePerGas).toBeUndefined();
    expect(tx.maxFeePerGas).toBeUndefined();
  });

  test('clamps auto-estimated maxPriorityFeePerGas to explicit maxFeePerGas', async () => {
    const conflux = createMockConflux();
    conflux.cfx.maxPriorityFeePerGas.mockResolvedValue(BigInt('4000000000'));

    const populated = await conflux.cfx.populateTransaction({
      from: FROM,
      to: TO,
      value: 1,
      maxFeePerGas: BigInt('3000000000'),
    });

    expect(populated.type).toEqual(CONST.TRANSACTION_TYPE_EIP1559);
    expect(populated.maxFeePerGas).toEqual(BigInt('3000000000'));
    expect(populated.maxPriorityFeePerGas).toEqual(BigInt('3000000000'));
  });

  test('selects EIP-1559 when baseFeePerGas is 0n and type/fees are omitted', async () => {
    const conflux = createMockConflux();
    conflux.cfx.getBlockByEpochNumber.mockResolvedValue({ baseFeePerGas: BigInt(0) });
    const gasPriceSpy = jest.spyOn(conflux.cfx, 'gasPrice').mockResolvedValue(BigInt('50000000000'));

    const populated = await conflux.cfx.populateTransaction({
      from: FROM,
      to: TO,
      value: 1,
    });

    expect(populated.type).toEqual(CONST.TRANSACTION_TYPE_EIP1559);
    expect(populated.maxPriorityFeePerGas).toEqual(BigInt('1000000000'));
    expect(populated.maxFeePerGas).toEqual(BigInt('1000000000'));
    expect(populated.gasPrice).toBeUndefined();
    expect(gasPriceSpy).not.toHaveBeenCalled();
  });

  test('normalizes hex type "0x2" identically to numeric type 2', async () => {
    const conflux = createMockConflux();

    const txNum = await conflux.cfx.populateTransaction({
      from: FROM,
      to: TO,
      value: 1,
      type: 2,
    });
    const txHex = await conflux.cfx.populateTransaction({
      from: FROM,
      to: TO,
      value: 1,
      type: '0x2',
    });

    expect(txHex.type).toEqual(CONST.TRANSACTION_TYPE_EIP1559);
    expect(txHex).toEqual(txNum);
  });

  test('rejects maxFeePerGas < maxPriorityFeePerGas for both type 2 and hex type "0x2"', async () => {
    const conflux = createMockConflux();

    for (const type of [2, '0x2']) {
      await expect(conflux.cfx.populateTransaction({
        from: FROM,
        to: TO,
        value: 1,
        type,
        maxFeePerGas: BigInt('500000000'),
        maxPriorityFeePerGas: BigInt('1000000000'),
      })).rejects.toThrow('`maxFeePerGas` should not be less than `maxPriorityFeePerGas`');
    }
  });

  test('populates gasPrice when gasPrice is null on legacy transaction', async () => {
    const conflux = createMockConflux();
    conflux.cfx.getBlockByEpochNumber.mockResolvedValue({ baseFeePerGas: null });
    jest.spyOn(conflux.cfx, 'gasPrice').mockResolvedValue(BigInt('3000000000'));

    const populated = await conflux.cfx.populateTransaction({
      from: FROM,
      to: TO,
      value: 1,
      gasPrice: null,
    });

    expect(populated.type).toEqual(CONST.TRANSACTION_TYPE_LEGACY);
    expect(populated.gasPrice).toEqual(BigInt('3000000000'));
  });

  test('throws when getBlockByEpochNumber returns null', async () => {
    const conflux = createMockConflux();
    conflux.cfx.getBlockByEpochNumber.mockResolvedValue(null);

    await expect(conflux.cfx.populateTransaction({
      from: FROM,
      to: TO,
      value: 1,
    })).rejects.toThrow('Block not found for epoch 100');

    await expect(conflux.cfx.populateTransaction({
      from: FROM,
      to: TO,
      value: 1,
      epochHeight: 123,
      type: 2,
      maxPriorityFeePerGas: BigInt('1000000000'),
    })).rejects.toThrow('Block not found for epoch 123');
  });

  test('rejects explicit non-1559 type combined with maxFeePerGas or maxPriorityFeePerGas', async () => {
    const conflux = createMockConflux();

    for (const tx of [
      { type: 0, maxFeePerGas: BigInt('2000000000') },
      { type: '0x0', maxPriorityFeePerGas: BigInt('1000000000') },
      { type: 1, maxFeePerGas: BigInt('2000000000') },
      { type: '0x1', maxPriorityFeePerGas: BigInt(0) },
    ]) {
      // eslint-disable-next-line no-await-in-loop
      await expect(conflux.cfx.populateTransaction({
        from: FROM,
        to: TO,
        value: 1,
        ...tx,
      })).rejects.toThrow('`maxFeePerGas` and `maxPriorityFeePerGas` should not be set for non-EIP-1559 transaction');
    }
  });

  test('normalizes null type and fee fields cleanly for signing', async () => {
    const conflux = createMockConflux();
    conflux.cfx.getBlockByEpochNumber.mockResolvedValue({ baseFeePerGas: null });
    jest.spyOn(conflux.cfx, 'gasPrice').mockResolvedValue(BigInt('3000000000'));
    const account = conflux.wallet.addPrivateKey('0x7d2fb0bafa614aa26c1776b7dc2f79e1d0598aeaf57c6e526c35e9e427ac823f');

    const populated = await conflux.cfx.populateTransaction({
      from: account.address,
      to: TO,
      value: 1,
      type: null,
      gasPrice: null,
      maxFeePerGas: null,
      maxPriorityFeePerGas: null,
    });

    expect(populated.type).toEqual(CONST.TRANSACTION_TYPE_LEGACY);
    expect(populated.gasPrice).toEqual(BigInt('3000000000'));
    expect(populated.maxFeePerGas).toBeUndefined();
    expect(populated.maxPriorityFeePerGas).toBeUndefined();
    const signed = await account.signTransaction(populated);
    expect(signed.serialize()).toMatch(/^0x/);
  });
});
