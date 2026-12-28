const { Conflux, Transaction, Message, PersonalMessage, CONST, format, sign } = require('../src');
const PendingTransaction = require('../src/subscribe/PendingTransaction');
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
    const signedTx = new Transaction({
      nonce: 0,
      gasPrice: 1,
      gas: 21000,
      to: TESTNET_USER,
      value: 0,
      storageLimit: 0,
      epochHeight: 1,
      chainId: 1,
    }).sign(TEST_PK, 1);
    const signedRaw = signedTx.serialize();
    const batch = conflux.BatchRequest();
    batch.add({ request: { method: 'cfx_sendRawTransaction', params: [signedRaw] }, decoder: x => x });
    batch.add({
      request: { method: 'cfx_getBalance', params: [TESTNET_USER] },
      decoder: () => { throw new Error('decoder boom'); },
    });
    conflux.provider.batch = async () => [signedTx.hash, 'bad-balance'];

    const results = await batch.execute();
    expect(results[0]).toBe(signedTx.hash);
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

describe('defaultGasPrice for EIP-1559 transactions (single and batch)', () => {
  const BASE_FEE = BigInt('20000000000');
  const PRIORITY_FEE = BigInt('1000000000');
  const NETWORK_GAS_PRICE = BigInt('50000000000');
  const DEFAULT_GAS_PRICE = BigInt('1000000000');

  function makeConflux(defaultGasPrice) {
    const conflux = new Conflux({ networkId: 1, defaultGasPrice });
    const account = conflux.wallet.addPrivateKey(TEST_PK);
    jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(0));
    jest.spyOn(conflux.cfx, 'epochNumber').mockResolvedValue(100);
    jest.spyOn(conflux.cfx, 'gasPrice').mockResolvedValue(NETWORK_GAS_PRICE);
    jest.spyOn(conflux.cfx, 'maxPriorityFeePerGas').mockResolvedValue(PRIORITY_FEE);
    jest.spyOn(conflux.cfx, 'getBlockByEpochNumber').mockResolvedValue({ baseFeePerGas: BASE_FEE });
    jest.spyOn(conflux.cfx, 'estimateGasAndCollateral').mockResolvedValue({
      gasUsed: BigInt(21000),
      gasLimit: BigInt(21000),
      storageCollateralized: BigInt(0),
    });
    jest.spyOn(conflux.provider, 'batch').mockImplementation(
      async reqs => reqs.map(req => (
        req.method === 'cfx_sendRawTransaction'
          ? format.hex(sign.keccak256(format.hexBuffer(req.params[0])))
          : '0x1'
      )),
    );
    return { conflux, account };
  }

  test.each([undefined, 0, 1, 2])('type %s with defaultGasPrice 1G, 0, 0n, and unset', async type => {
    for (const defaultGasPrice of [DEFAULT_GAS_PRICE, 0, BigInt(0), undefined]) {
      const { conflux: cSingle, account: aSingle } = makeConflux(defaultGasPrice);
      const { conflux: cBatch, account: aBatch } = makeConflux(defaultGasPrice);

      const singleTx = { from: aSingle.address, to: TESTNET_USER, value: 1 };
      const batchTx = { from: aBatch.address, to: TESTNET_USER, value: 1 };
      if (type !== undefined) {
        singleTx.type = type;
        batchTx.type = type;
      }

      // eslint-disable-next-line no-await-in-loop
      const populated = await cSingle.cfx.populateTransaction(singleTx);
      const batch = cBatch.BatchRequest();
      batch.addTransaction(batchTx);
      // eslint-disable-next-line no-await-in-loop
      await batch._prepareTxCommonInfo();
      const bTx = batch.requests[0].params[0];

      if (type === 2) {
        expect(populated.type).toBe(CONST.TRANSACTION_TYPE_EIP1559);
        expect(bTx.type).toBe(CONST.TRANSACTION_TYPE_EIP1559);
        if (defaultGasPrice !== undefined) {
          const expected = BigInt(defaultGasPrice);
          expect(populated.maxFeePerGas).toBe(expected);
          expect(populated.maxPriorityFeePerGas).toBe(expected);
          expect(bTx.maxFeePerGas).toBe(expected);
          expect(bTx.maxPriorityFeePerGas).toBe(expected);
          expect(cSingle.cfx.maxPriorityFeePerGas).not.toHaveBeenCalled();
          expect(cSingle.cfx.getBlockByEpochNumber).not.toHaveBeenCalled();
          expect(cBatch.cfx.maxPriorityFeePerGas).not.toHaveBeenCalled();
          expect(cBatch.cfx.getBlockByEpochNumber).not.toHaveBeenCalled();
        } else {
          expect(populated.maxPriorityFeePerGas).toBe(PRIORITY_FEE);
          expect(populated.maxFeePerGas).toBe(PRIORITY_FEE + BASE_FEE * BigInt(2));
          expect(bTx.maxPriorityFeePerGas).toBe(PRIORITY_FEE);
          expect(bTx.maxFeePerGas).toBe(PRIORITY_FEE + BASE_FEE * BigInt(2));
        }
      } else if (type === 0 || type === 1) {
        if (defaultGasPrice !== undefined) {
          expect(populated.gasPrice).toBe(defaultGasPrice);
          expect(bTx.gasPrice).toBe(defaultGasPrice);
          expect(cSingle.cfx.gasPrice).not.toHaveBeenCalled();
          expect(cBatch.cfx.gasPrice).not.toHaveBeenCalled();
        } else {
          expect(populated.gasPrice).toBe(NETWORK_GAS_PRICE);
          expect(bTx.gasPrice).toBe(NETWORK_GAS_PRICE);
        }
      } else if (defaultGasPrice !== undefined) {
        // type omitted: single auto-detects EIP-1559, batch uses legacy unless 1559 fields present
        const expected = BigInt(defaultGasPrice);
        expect(populated.maxFeePerGas).toBe(expected);
        expect(populated.maxPriorityFeePerGas).toBe(expected);
        expect(bTx.gasPrice).toBe(defaultGasPrice);
      } else {
        expect(populated.maxPriorityFeePerGas).toBe(PRIORITY_FEE);
        expect(populated.maxFeePerGas).toBe(PRIORITY_FEE + BASE_FEE * BigInt(2));
        expect(bTx.gasPrice).toBe(NETWORK_GAS_PRICE);
      }
    }
  });

  test('explicit fee fields take precedence over defaultGasPrice', async () => {
    const { conflux: cSingle, account: aSingle } = makeConflux(DEFAULT_GAS_PRICE);
    const { conflux: cBatch, account: aBatch } = makeConflux(DEFAULT_GAS_PRICE);

    // Only maxFeePerGas set
    const sMaxOnly = await cSingle.cfx.populateTransaction({
      from: aSingle.address,
      to: TESTNET_USER,
      type: 2,
      maxFeePerGas: BigInt('5000000000'),
    });
    expect(sMaxOnly.maxFeePerGas).toBe(BigInt('5000000000'));
    expect(sMaxOnly.maxPriorityFeePerGas).toBe(PRIORITY_FEE);

    const b1 = cBatch.BatchRequest();
    b1.addTransaction({
      from: aBatch.address,
      to: TESTNET_USER,
      type: 2,
      maxFeePerGas: BigInt('5000000000'),
    });
    await b1._prepareTxCommonInfo();
    expect(b1.requests[0].params[0].maxFeePerGas).toBe(BigInt('5000000000'));
    expect(b1.requests[0].params[0].maxPriorityFeePerGas).toBe(PRIORITY_FEE);

    // Only maxPriorityFeePerGas set
    const sTipOnly = await cSingle.cfx.populateTransaction({
      from: aSingle.address,
      to: TESTNET_USER,
      type: 2,
      maxPriorityFeePerGas: BigInt('3000000000'),
    });
    expect(sTipOnly.maxPriorityFeePerGas).toBe(BigInt('3000000000'));
    expect(sTipOnly.maxFeePerGas).toBe(BigInt('3000000000') + BASE_FEE * BigInt(2));

    const b2 = cBatch.BatchRequest();
    b2.addTransaction({
      from: aBatch.address,
      to: TESTNET_USER,
      type: 2,
      maxPriorityFeePerGas: BigInt('3000000000'),
    });
    await b2._prepareTxCommonInfo();
    expect(b2.requests[0].params[0].maxPriorityFeePerGas).toBe(BigInt('3000000000'));
    expect(b2.requests[0].params[0].maxFeePerGas).toBe(BigInt('3000000000') + BASE_FEE * BigInt(2));

    // Single type 2 with explicit gasPrice uses gasPrice, not defaultGasPrice
    const sGasPrice = await cSingle.cfx.populateTransaction({
      from: aSingle.address,
      to: TESTNET_USER,
      type: 2,
      gasPrice: BigInt('7000000000'),
    });
    expect(sGasPrice.maxFeePerGas).toBe(BigInt('7000000000'));
    expect(sGasPrice.maxPriorityFeePerGas).toBe(BigInt('7000000000'));
    expect(sGasPrice.gasPrice).toBeUndefined();
  });
});

describe('Private key error redaction on signing entry points', () => {
  const RAW_HEX = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const BAD_KEYS = [
    ['missing 0x', RAW_HEX, '0123456789abcdef'],
    ['trailing newline', `0x${RAW_HEX}\n`, '0123456789abcdef'],
    ['wrong length', '0xabcdef1234567890', 'abcdef1234567890'],
    ['non-hex characters', `0xzz${RAW_HEX.slice(2)}`, 'zz23456789abcdef'],
  ];

  function expectRedacted(fn, secretFragment) {
    let caught;
    try {
      fn();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeDefined();
    expect(caught.message).toBe('invalid private key format');
    expect(caught.message).not.toContain(secretFragment);
    expect(caught.stack || '').not.toContain(secretFragment);
  }

  test.each(BAD_KEYS)('rejects %s without leaking key fragment', (_label, badKey, fragment) => {
    const tx = new Transaction({
      nonce: 0,
      gasPrice: 1,
      gas: 21000,
      to: TESTNET_USER,
      value: 0,
      storageLimit: 0,
      epochHeight: 1,
      chainId: 1,
    });
    expectRedacted(() => tx.sign(badKey, 1), fragment);

    const msgHash = format.hex(sign.keccak256('hello'));
    expectRedacted(() => Message.sign(badKey, msgHash), fragment);
    expectRedacted(() => new Message('hello').sign(badKey, 1), fragment);
    expectRedacted(() => PersonalMessage.sign(badKey, 'hello'), fragment);
    expectRedacted(() => new PersonalMessage('hello').sign(badKey, 1), fragment);
  });

  test('valid string and Buffer private keys produce identical signatures', () => {
    const keyBuf = Buffer.from(RAW_HEX, 'hex');
    const baseTx = () => new Transaction({
      nonce: 0,
      gasPrice: 1,
      gas: 21000,
      to: TESTNET_USER,
      value: 0,
      storageLimit: 0,
      epochHeight: 1,
      chainId: 1,
    });
    expect(baseTx().sign(TEST_PK, 1).serialize()).toEqual(baseTx().sign(keyBuf, 1).serialize());

    const msgHash = format.hex(sign.keccak256('hello'));
    expect(Message.sign(TEST_PK, msgHash)).toEqual(Message.sign(keyBuf, msgHash));
    expect(PersonalMessage.sign(TEST_PK, 'hello')).toEqual(PersonalMessage.sign(keyBuf, 'hello'));
  });
});

describe('BatchRequester two-pass explicit nonce preservation', () => {
  const SECOND_PK = '0x7d2fb0bafa614aa26c1776b7dc2f79e1d0598aeaf57c6e526c35e9e427ac823f';

  test('preserves duplicate explicit nonces 5, 5', async () => {
    const conflux = new Conflux({ networkId: 1 });
    const account = conflux.wallet.addPrivateKey(TEST_PK);
    const spy = jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(5));
    const batch = conflux.BatchRequest();

    batch.addTransaction({ from: account.address, to: TESTNET_USER, value: 1, nonce: 5 });
    batch.addTransaction({ from: account.address, to: TESTNET_USER, value: 2, nonce: 5 });
    await batch._prepareTxNonce();

    expect(batch.requests[0].params[0].nonce).toBe(5);
    expect(batch.requests[1].params[0].nonce).toBe(5);
    expect(spy).not.toHaveBeenCalled();
  });

  test('auto nonce skips explicit nonce appearing later in the batch', async () => {
    const conflux = new Conflux({ networkId: 1 });
    const account = conflux.wallet.addPrivateKey(TEST_PK);
    jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(5));
    const batch = conflux.BatchRequest();

    batch.addTransaction({ from: account.address, to: TESTNET_USER, value: 1 });
    batch.addTransaction({ from: account.address, to: TESTNET_USER, value: 2, nonce: 5 });
    await batch._prepareTxNonce();

    expect(batch.requests[0].params[0].nonce).toBe(BigInt(6));
    expect(batch.requests[1].params[0].nonce).toBe(5);
  });

  test('preserves explicit nonce 5 alongside a raw tx with nonce 5', async () => {
    const conflux = new Conflux({ networkId: 1 });
    const account = conflux.wallet.addPrivateKey(TEST_PK);
    jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(5));
    const rawTx = new Transaction({
      nonce: 5,
      gasPrice: 1,
      gas: 21000,
      to: TESTNET_USER,
      value: 0,
      storageLimit: 0,
      epochHeight: 1,
      chainId: 1,
    }).sign(TEST_PK, 1).serialize();

    const batch = conflux.BatchRequest();
    batch.add({ request: { method: 'cfx_sendRawTransaction', params: [rawTx] }, decoder: x => x });
    batch.addTransaction({ from: account.address, to: TESTNET_USER, value: 1, nonce: 5 });
    batch.addTransaction({ from: account.address, to: TESTNET_USER, value: 2 });
    await batch._prepareTxNonce();

    expect(batch.requests[1].params[0].nonce).toBe(5);
    expect(batch.requests[2].params[0].nonce).toBe(BigInt(6));
  });

  test('tracks nonces independently per account while normalizing address formats', async () => {
    const conflux = new Conflux({ networkId: 1 });
    const acc1 = conflux.wallet.addPrivateKey(TEST_PK);
    const acc2 = conflux.wallet.addPrivateKey(SECOND_PK);
    const verboseAcc1 = format.address(acc1.address, 1, true);
    jest.spyOn(conflux.advanced, 'getNextUsableNonce').mockResolvedValue(BigInt(5));

    const batch = conflux.BatchRequest();
    batch.addTransaction({ from: acc1.address, to: TESTNET_USER, value: 1 });
    batch.addTransaction({ from: verboseAcc1, to: TESTNET_USER, value: 2, nonce: 5 });
    batch.addTransaction({ from: acc2.address, to: TESTNET_USER, value: 3, nonce: 5 });
    batch.addTransaction({ from: acc2.address.toUpperCase(), to: TESTNET_USER, value: 4 });
    await batch._prepareTxNonce();

    expect(batch.requests[0].params[0].nonce).toBe(BigInt(6));
    expect(batch.requests[1].params[0].nonce).toBe(5);
    expect(batch.requests[2].params[0].nonce).toBe(5);
    expect(batch.requests[3].params[0].nonce).toBe(BigInt(6));
  });
});

describe('Raw transaction hash verification', () => {
  function makeSignedTx() {
    return new Transaction({
      nonce: 0,
      gasPrice: 1,
      gas: 21000,
      to: TESTNET_USER,
      value: 0,
      storageLimit: 0,
      epochHeight: 1,
      chainId: 1,
    }).sign(TEST_PK, 1);
  }

  const WRONG_HASH = `0x${'ab'.repeat(32)}`;

  test.each([
    ['conflux.cfx.sendRawTransaction', (conflux, raw) => conflux.cfx.sendRawTransaction(raw)],
    ['conflux.sendRawTransaction', (conflux, raw) => conflux.sendRawTransaction(raw)],
  ])('%s verifies returned hash and returns PendingTransaction', async (_name, send) => {
    const conflux = new Conflux({ networkId: 1 });
    const tx = makeSignedTx();
    const raw = tx.serialize();
    const upperHash = `0x${tx.hash.slice(2).toUpperCase()}`;

    const requestSpy = jest.spyOn(conflux.provider, 'request');

    requestSpy.mockResolvedValueOnce(tx.hash);
    const pendingOk = send(conflux, raw);
    expect(pendingOk).toBeInstanceOf(PendingTransaction);
    expect(await pendingOk).toBe(tx.hash);

    requestSpy.mockResolvedValueOnce(upperHash);
    expect(await send(conflux, raw)).toBe(upperHash);

    for (const badReturn of [WRONG_HASH, null, 'not-a-hash']) {
      requestSpy.mockResolvedValueOnce(badReturn);
      // eslint-disable-next-line no-await-in-loop
      await expect(send(conflux, raw)).rejects.toThrow(/may have already been broadcast/);
    }

    requestSpy.mockResolvedValueOnce(WRONG_HASH);
    const err = await send(conflux, raw).catch(e => e);
    expect(err.message).toContain(tx.hash);
    expect(err.message).toContain(WRONG_HASH);
  });

  test('local sendTransaction verifies hash while remote cfx_sendTransaction does not', async () => {
    const conflux = new Conflux({ networkId: 1 });
    const account = conflux.wallet.addPrivateKey(TEST_PK);
    const requestSpy = jest.spyOn(conflux.provider, 'request').mockResolvedValue(WRONG_HASH);

    const txOpts = {
      type: 0,
      from: account.address,
      to: TESTNET_USER,
      nonce: 0,
      gasPrice: 1,
      gas: 21000,
      storageLimit: 0,
      epochHeight: 1,
      chainId: 1,
    };

    await expect(conflux.cfx.sendTransaction({ ...txOpts })).rejects.toThrow(/may have already been broadcast/);
    await expect(conflux.sendTransaction({ ...txOpts })).rejects.toThrow(/may have already been broadcast/);

    conflux.wallet.delete(account.address);
    expect(await conflux.cfx.sendTransaction({ ...txOpts })).toBe(WRONG_HASH);
    expect(await conflux.sendTransaction({ ...txOpts })).toBe(WRONG_HASH);
    requestSpy.mockRestore();
  });

  test('BatchRequester marks only mismatched raw tx item as Error', async () => {
    const conflux = new Conflux({ networkId: 1 });
    const tx1 = makeSignedTx();
    const tx2 = new Transaction({
      nonce: 1,
      gasPrice: 1,
      gas: 21000,
      to: TESTNET_USER,
      value: 0,
      storageLimit: 0,
      epochHeight: 1,
      chainId: 1,
    }).sign(TEST_PK, 1);

    const batch = conflux.BatchRequest();
    batch.add({ request: { method: 'cfx_sendRawTransaction', params: [tx1.serialize()] }, decoder: x => x });
    batch.add({ request: { method: 'cfx_sendRawTransaction', params: [tx2.serialize()] }, decoder: x => x });
    batch.add({
      request: {
        method: 'cfx_sendTransaction',
        params: [{
          type: 0,
          from: TESTNET_USER,
          to: TESTNET_USER,
          nonce: 0,
          gasPrice: 1,
          gas: 21000,
          storageLimit: 0,
          epochHeight: 1,
          chainId: 1,
        }],
      },
      decoder: x => x,
    });

    conflux.provider.batch = async () => [tx1.hash, WRONG_HASH, WRONG_HASH];
    const results = await batch.execute();

    expect(results[0]).toBe(tx1.hash);
    expect(results[1]).toBeInstanceOf(Error);
    expect(results[1].message).toMatch(/may have already been broadcast/);
    expect(results[1].message).toContain(tx2.hash);
    expect(results[1].message).toContain(WRONG_HASH);
    expect(results[2]).toBe(WRONG_HASH);
  });
});

describe('cfx.newFilter and debug transaction RPC formatters', () => {
  const sampleNativeTx = {
    type: '0x0',
    hash: `0x${'1'.repeat(64)}`,
    nonce: '0x1',
    gasPrice: '0x1',
    gas: '0x5208',
    value: '0x0',
    storageLimit: '0x0',
    epochHeight: '0x1',
    chainId: '0x1',
    v: '0x0',
    status: '0x0',
    transactionIndex: '0x0',
  };

  test('cfx.newFilter formats valid params, rejects invalid params, and allows no args', async () => {
    const conflux = new Conflux({ networkId: 1 });
    const reqSpy = jest.spyOn(conflux.provider, 'request').mockResolvedValue('0x1');

    await conflux.cfx.newFilter();
    expect(reqSpy).toHaveBeenLastCalledWith({ method: 'cfx_newFilter', params: [] });

    await conflux.cfx.newFilter({ fromEpoch: 10, address: format.hexAddress(TESTNET_USER) });
    expect(reqSpy).toHaveBeenLastCalledWith({
      method: 'cfx_newFilter',
      params: [{ fromEpoch: '0xa', address: TESTNET_USER }],
    });

    // Matches cfx_getLogs (_formatGetLogs) behavior for base32 addresses
    await conflux.cfx.newFilter({ address: MAINNET_USER });
    expect(reqSpy).toHaveBeenLastCalledWith({
      method: 'cfx_newFilter',
      params: [{ address: TESTNET_USER }],
    });

    await expect(conflux.cfx.newFilter({ fromEpoch: 'bad-epoch' })).rejects.toThrow();
    await expect(conflux.cfx.newFilter({ address: 'not-an-address' })).rejects.toThrow();
  });

  test.each([
    ['getTransactionsByEpoch', 10],
    ['getTransactionsByBlock', `0x${'2'.repeat(64)}`],
  ])('cfx.%s formats empty and non-empty wrapped transactions with null native/eth fields', async (method, arg) => {
    const conflux = new Conflux({ networkId: 1 });
    const reqSpy = jest.spyOn(conflux.provider, 'request');

    reqSpy.mockResolvedValueOnce([]);
    expect(await conflux.cfx[method](arg)).toEqual([]);

    reqSpy.mockResolvedValueOnce([
      { nativeTransaction: sampleNativeTx, ethTransaction: null },
      { nativeTransaction: null, ethTransaction: { hash: `0x${'3'.repeat(64)}` } },
    ]);
    const res = await conflux.cfx[method](arg);
    expect(res).toHaveLength(2);
    expect(res[0].nativeTransaction.nonce).toBe(BigInt(1));
    expect(res[0].nativeTransaction.gas).toBe(BigInt(21000));
    expect(res[0].ethTransaction).toBeNull();
    expect(res[1].nativeTransaction).toBeNull();
    expect(res[1].ethTransaction).toEqual({ hash: `0x${'3'.repeat(64)}` });
  });
});
