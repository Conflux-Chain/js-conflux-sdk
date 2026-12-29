const { Conflux } = require('../src');
const { wrapEthereum } = require('../src/util/providerWrapper');

const TESTNET_USER = 'cfxtest:aak2rra2njvd77ezwjvx04kkds9fzagfe6d5r8e957';
const HEX_USER = '0x1111111111111111111111111111111111111111';

describe('Advanced.estimateGasAndCollateralAdvance and providerWrapper', () => {
  test('conflux.estimateGasAndCollateralAdvance delegates to this.advanced and supports maxFeePerGas', async () => {
    const conflux = new Conflux({ networkId: 1 });
    conflux.cfx.estimateGasAndCollateral = async () => ({
      gasUsed: BigInt(21000),
      gasLimit: BigInt(21000),
      storageCollateralized: BigInt(0),
    });
    conflux.cfx.getBalance = async () => BigInt('1000000000000000000');
    conflux.cfx.maxPriorityFeePerGas = async () => BigInt('1000000000');
    let checkedGasPrice;
    conflux.cfx.checkBalanceAgainstTransaction = async (_from, _to, _gas, gasPrice) => {
      checkedGasPrice = gasPrice;
      return { isBalanceEnough: true, willPayTxFee: true, willPayCollateral: false };
    };

    const res = await conflux.estimateGasAndCollateralAdvance({
      from: TESTNET_USER,
      to: TESTNET_USER,
      maxFeePerGas: BigInt('5000000000'),
    });
    expect(checkedGasPrice).toBe(BigInt('5000000000'));
    expect(res.isBalanceEnough).toBe(true);
    expect(res.isBalanceEnoughForValueAndFee).toBe(true);
  });

  test('wrapEthereum binds provider.request, forwards native Ethereum txs, and guards Conflux keys', async () => {
    const prevEthereum = global.ethereum;
    global.ethereum = { request: async () => '0x' };
    try {
      const forwarded = [];
      const mockProvider = {
        tag: 'bound',
        async request(payload) {
          if (this.tag !== 'bound') {
            throw new Error('Lost this binding');
          }
          forwarded.push(payload);
          return '0xhash';
        },
      };
      wrapEthereum(mockProvider);

      const ethPayload = {
        method: 'eth_sendTransaction',
        params: [{ from: HEX_USER, to: HEX_USER, type: '0x2', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1' }],
      };
      const ethRes = await mockProvider.request(ethPayload);
      expect(ethRes).toBe('0xhash');
      expect(forwarded[0]).toBe(ethPayload);

      // Conflux-only key (storageLimit: null) must stay on Conflux signing path rather than forwarding to Ethereum
      await expect(mockProvider.request({
        method: 'eth_sendTransaction',
        params: [{ from: HEX_USER, to: HEX_USER, type: 2, storageLimit: null }],
      })).rejects.toThrow(/'gas' and 'storageLimit' field is needed/);
    } finally {
      if (prevEthereum === undefined) {
        delete global.ethereum;
      } else {
        global.ethereum = prevEthereum;
      }
    }
  });
});
