const { Conflux, Transaction, format, sign: signUtil } = require('../src');
const { AccessList } = require('../src/primitives/AccessList');
const { TEST_KEY } = require('./index');

const HEX_ADDRESS = '0x1123456789012345678901234567890123456789';
const MAINNET_ADDRESS = format.address(HEX_ADDRESS, 1029);
const TESTNET_ADDRESS = format.address(HEX_ADDRESS, 1);
const STORAGE_KEYS = ['0x0000000000000000000000000000000000000000000000000000000000000003'];
const ERROR = 'but the transaction is for network 1029';

const common = { nonce: 1, value: 0, gas: 21000, storageLimit: 0, epochHeight: 1, gasPrice: 1 };

const accessLists = [
  ['object', address => [{ address, storageKeys: STORAGE_KEYS }]],
  ['tuple', address => [[address, STORAGE_KEYS]]],
  ['AccessListEntry', address => new AccessList([[address, STORAGE_KEYS]]).entries],
];

function createConflux(options = {}) {
  const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029, ...options });
  const account = conflux.wallet.addPrivateKey(TEST_KEY);
  const request = jest.spyOn(conflux.provider, 'request').mockImplementation(async ({ method, params }) => {
    if (method === 'cfx_sendRawTransaction') {
      return format.hex(signUtil.keccak256(format.hexBuffer(params[0])));
    }
    return '0x1';
  });
  return { conflux, account, request };
}

describe('Transaction.sign', () => {
  const sign = (options, networkId) => new Transaction({ ...common, chainId: 1029, ...options }).sign(TEST_KEY, networkId).serialize();

  test('to', () => {
    expect(() => sign({ to: TESTNET_ADDRESS })).toThrow(`\`to\` address ${TESTNET_ADDRESS} belongs to network 1, ${ERROR}`);
    expect(sign({ to: MAINNET_ADDRESS })).toEqual(sign({ to: HEX_ADDRESS }));
  });

  test.each(accessLists)('accessList %s', (_name, build) => {
    for (const type of [1, 2]) {
      const fees = type === 2 ? { gasPrice: undefined, maxFeePerGas: 1, maxPriorityFeePerGas: 1 } : {};
      const options = address => ({ to: HEX_ADDRESS, type, ...fees, accessList: build(address) });
      expect(() => sign(options(TESTNET_ADDRESS))).toThrow(`\`accessList\` address ${HEX_ADDRESS} belongs to network 1, ${ERROR}`);
      expect(sign(options(MAINNET_ADDRESS))).toEqual(sign(options(HEX_ADDRESS)));
    }
  });

  test('from', () => {
    expect(() => sign({ from: TESTNET_ADDRESS, to: HEX_ADDRESS })).toThrow(`\`from\` address ${TESTNET_ADDRESS} belongs to network 1, ${ERROR}`);
    expect(sign({ from: MAINNET_ADDRESS, to: HEX_ADDRESS })).toEqual(sign({ to: HEX_ADDRESS }));
  });

  test('PrivateKeyAccount.signTransaction checks from', async () => {
    const { account } = createConflux();
    const options = { ...common, chainId: 1029, to: HEX_ADDRESS };
    await expect(account.signTransaction({ ...options, from: TESTNET_ADDRESS })).rejects.toThrow('`from` address');
    expect((await account.signTransaction({ ...options, from: account.address })).serialize()).toEqual(sign({ to: HEX_ADDRESS }));
  });

  test('uses networkId if it is different from chainId', () => {
    const options = { to: format.address(HEX_ADDRESS, 8888), chainId: 9999 };
    expect(() => sign(options)).toThrow('belongs to network 8888');
    expect(sign(options, 8888)).toEqual(sign({ ...options, to: HEX_ADDRESS }, 8888));
  });

  test('a decoded raw transaction can be signed again', () => {
    const raw = sign({ to: MAINNET_ADDRESS, type: 1, accessList: [[MAINNET_ADDRESS, STORAGE_KEYS]] });
    expect(Transaction.decodeRaw(raw).sign(TEST_KEY, 1029).serialize()).toEqual(raw);
  });
});

describe.each([
  ['conflux.sendTransaction', conflux => conflux],
  ['conflux.cfx.sendTransaction', conflux => conflux.cfx],
])('%s', (_name, getApi) => {
  test.each([
    ['from', account => ({ from: format.address(account.address, 1) })],
    ['to', () => ({ to: TESTNET_ADDRESS })],
    ['accessList', () => ({ type: 1, accessList: [[TESTNET_ADDRESS, STORAGE_KEYS]] })],
  ])('signed by the node, %s', async (_field, build) => {
    for (const useHexAddressInParameter of [false, true]) {
      const { conflux, account, request } = createConflux({ useHexAddressInParameter });
      conflux.wallet.delete(account.address);
      const options = { ...common, chainId: 1029, from: MAINNET_ADDRESS, to: HEX_ADDRESS, ...build(account) };
      await expect(getApi(conflux).sendTransaction(options, 'password')).rejects.toThrow(ERROR);
      expect(request).not.toHaveBeenCalled();
    }
  });

  test('signed by the node, addresses of the current network', async () => {
    const { conflux, request } = createConflux();
    await getApi(conflux).sendTransaction({ ...common, from: MAINNET_ADDRESS, to: MAINNET_ADDRESS }, 'password');
    const [{ method, params }] = request.mock.calls[0];
    expect(method).toEqual('cfx_sendTransaction');
    expect(params[0].to).toEqual(MAINNET_ADDRESS);
    expect(params[1]).toEqual('password');
  });

  test.each([
    ['to', { to: TESTNET_ADDRESS }],
    ['accessList', { type: 1, accessList: [{ address: TESTNET_ADDRESS, storageKeys: STORAGE_KEYS }] }],
  ])('signed by the wallet, %s', async (_field, options) => {
    const { conflux, account, request } = createConflux();
    await expect(getApi(conflux).sendTransaction({ ...common, from: account.address, to: HEX_ADDRESS, ...options })).rejects.toThrow(ERROR);
    expect(request).not.toHaveBeenCalled();
  });

  test('signed by the wallet, addresses of the current network', async () => {
    const { conflux, account, request } = createConflux();
    await getApi(conflux).sendTransaction({ ...common, from: account.address, to: MAINNET_ADDRESS, type: 1, accessList: [[MAINNET_ADDRESS, STORAGE_KEYS]] });
    const [{ method, params }] = request.mock.calls[0];
    expect(method).toEqual('cfx_sendRawTransaction');
    expect(Transaction.decodeRaw(params[0]).to).toEqual(MAINNET_ADDRESS);
  });
});

test('the prefix of an accessList address is checked even if the entry has a networkId field', async () => {
  const { conflux, account, request } = createConflux();
  conflux.wallet.delete(account.address);
  const accessList = [{ address: TESTNET_ADDRESS, storageKeys: STORAGE_KEYS, networkId: 1029 }];
  await expect(conflux.sendTransaction({ ...common, from: MAINNET_ADDRESS, to: HEX_ADDRESS, type: 1, accessList })).rejects.toThrow(ERROR);
  expect(request).not.toHaveBeenCalled();
});

test('populateAndSignTransaction checks before any RPC request', async () => {
  const { conflux, account, request } = createConflux();
  await expect(conflux.cfx.populateAndSignTransaction({ from: account.address, to: TESTNET_ADDRESS })).rejects.toThrow(ERROR);
  expect(request).not.toHaveBeenCalled();
});

test('BatchRequester checks before any RPC request', async () => {
  const { conflux, account, request } = createConflux();
  const batch = jest.spyOn(conflux.provider, 'batch');
  for (const from of [account.address, MAINNET_ADDRESS]) {
    const requester = conflux.BatchRequest();
    requester.addTransaction({ ...common, from, to: MAINNET_ADDRESS });
    requester.addTransaction({ ...common, from, to: HEX_ADDRESS, type: 1, accessList: [[TESTNET_ADDRESS, STORAGE_KEYS]] });
    await expect(requester.execute()).rejects.toThrow(ERROR);
  }
  expect(request).not.toHaveBeenCalled();
  expect(batch).not.toHaveBeenCalled();
});

test('clients without networkId are not checked', async () => {
  const conflux = new Conflux({ url: 'http://localhost:12537' });
  const request = jest.spyOn(conflux.provider, 'request').mockImplementation(async ({ method, params }) => {
    if (method === 'cfx_sendRawTransaction') {
      return format.hex(signUtil.keccak256(format.hexBuffer(params[0])));
    }
    return '0x1';
  });
  await conflux.sendTransaction({ ...common, chainId: 1029, from: TESTNET_ADDRESS, to: MAINNET_ADDRESS });
  expect(request).toHaveBeenCalledTimes(1);
});

test('other RPC methods are not changed', async () => {
  const { conflux, request } = createConflux();
  await conflux.getBalance(TESTNET_ADDRESS).catch(() => {});
  expect(request).toHaveBeenCalledTimes(1);
});
