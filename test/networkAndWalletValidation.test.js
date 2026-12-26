const { Conflux, format } = require('../src');
const { valueCoder } = require('../src/contract/abi');
const HexStream = require('../src/util/HexStream');

const TEST_PRIVATE_KEY = '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TESTNET_USER = 'cfxtest:aak2rra2njvd77ezwjvx04kkds9fzagfe6d5r8e957';
const MAINNET_USER = format.address(TESTNET_USER, 1029);
const TESTNET_CONTRACT = 'cfxtest:achc8nxj7r451c223m18w2dwjnmhkd6rxa2gc31euw';
const MAINNET_CONTRACT = format.address(TESTNET_CONTRACT, 1029);

describe('Wallet.setNetworkId', () => {
  test('re-keys existing accounts and updates account.networkId and address', () => {
    const conflux = new Conflux({ networkId: 1 });
    const account = conflux.wallet.addPrivateKey(TEST_PRIVATE_KEY);
    const testnetAddr = account.address;
    expect(testnetAddr.startsWith('cfxtest:')).toBe(true);
    expect(account.networkId).toBe(1);
    expect(conflux.wallet.has(testnetAddr)).toBe(true);

    conflux.wallet.setNetworkId(1029);
    const mainnetAddr = format.address(testnetAddr, 1029);
    expect(account.networkId).toBe(1029);
    expect(account.address).toBe(mainnetAddr);
    expect(conflux.wallet.has(mainnetAddr)).toBe(true);
    expect(conflux.wallet.get(mainnetAddr)).toBe(account);
  });
});

describe('Contract networkId & ABI isolation', () => {
  test('does not mutate caller ABI across contracts on different networks', () => {
    const sharedAbi = [
      {
        type: 'function',
        name: 'transfer',
        inputs: [
          { name: 'to', type: 'address' },
          { name: 'recipients', type: 'address[]' },
        ],
        outputs: [{ name: 'ok', type: 'bool' }],
      },
    ];

    const mainnet = new Conflux({ networkId: 1029 });
    const noNet = new Conflux({});

    const cMain = mainnet.Contract({ abi: sharedAbi, address: MAINNET_CONTRACT });
    const cNoNet = noNet.Contract({ abi: sharedAbi });

    // Caller ABI was not mutated
    expect(sharedAbi[0].inputs[0].networkId).toBeUndefined();
    expect(sharedAbi[0].inputs[1].networkId).toBeUndefined();

    // Mainnet contract rejects testnet address in both scalar and array args
    expect(() => cMain.transfer(TESTNET_USER, [MAINNET_USER])).toThrow(/networkId/);
    expect(() => cMain.transfer(MAINNET_USER, [TESTNET_USER])).toThrow(/networkId/);

    // Mainnet contract accepts mainnet addresses
    expect(cMain.transfer(MAINNET_USER, [MAINNET_USER]).data).toBeTruthy();

    // Contract without networkId does not inherit mainnet networkId
    expect(cNoNet.transfer(TESTNET_USER, [TESTNET_USER]).data).toBeTruthy();
  });

  test('rejects wrong-network contract address in constructor and attach', () => {
    const mainnet = new Conflux({ networkId: 1029 });
    const abi = [];

    expect(() => mainnet.Contract({ abi, address: TESTNET_CONTRACT })).toThrow(/networkId/);

    const contract = mainnet.Contract({ abi });
    expect(() => contract.attach(TESTNET_CONTRACT)).toThrow(/networkId/);

    contract.attach(MAINNET_CONTRACT);
    expect(contract.address).toBe(MAINNET_CONTRACT);
  });

  test('AddressCoder rejects wrong-network address in nested tuple array', () => {
    const abi = [
      {
        type: 'function',
        name: 'batch',
        inputs: [
          {
            name: 'items',
            type: 'tuple[]',
            components: [
              { name: 'recipient', type: 'address' },
              { name: 'amount', type: 'uint256' },
            ],
          },
        ],
        outputs: [],
      },
    ];
    const mainnet = new Conflux({ networkId: 1029 });
    const contract = mainnet.Contract({ abi, address: MAINNET_CONTRACT });

    expect(() => contract.batch([{ recipient: TESTNET_USER, amount: 1 }])).toThrow(/networkId/);
    expect(contract.batch([{ recipient: MAINNET_USER, amount: 1 }]).data).toBeTruthy();
  });

  test('AddressCoder.decode rejects non-zero upper 12 bytes', () => {
    const coder = valueCoder({ type: 'address', networkId: 1 });
    const dirtyWord = `0x000000000000000000000001${'1'.repeat(40)}`;
    expect(() => coder.decode(new HexStream(dirtyWord))).toThrow(/non-canonical/);

    const cleanWord = `0x${'0'.repeat(24)}${'1'.repeat(40)}`;
    expect(coder.decode(new HexStream(cleanWord)).startsWith('cfxtest:')).toBe(true);
  });
});
