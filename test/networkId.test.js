const { Conflux, Transaction, format } = require('../src');
const { AccessList } = require('../src/primitives/AccessList');
const KEY = require('./index').TEST_KEY;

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

test('contract created before networkId is known', () => {
  const abi = [{ type: 'function', name: 'f', inputs: [{ name: 'a', type: 'address[]' }], outputs: [] }];
  const original = JSON.parse(JSON.stringify(abi));
  const conflux = new Conflux({ url: 'http://localhost:12537' });
  const contract = conflux.Contract({ abi });
  expect(() => contract.f([TESTNET_ADDRESS])).not.toThrow();

  conflux.networkId = 1029;
  expect(() => contract.f([TESTNET_ADDRESS])).toThrow('networkId does not match the contract');
  expect(() => contract.f([MAINNET_ADDRESS])).not.toThrow();
  expect(abi).toEqual(original);
});
