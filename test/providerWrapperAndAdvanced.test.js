const { Conflux } = require('../src');
const { wrapEthereum, wrapConflux } = require('../src/util/providerWrapper');

const TESTNET_USER = 'cfxtest:aak2rra2njvd77ezwjvx04kkds9fzagfe6d5r8e957';
const HEX_USER = '0x1111111111111111111111111111111111111111';
const VALID_SIG = `0x${'11'.repeat(32)}${'22'.repeat(32)}1b`;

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

  test('wrapEthereum forwards typed/accessList Ethereum txs, validates networkId against connected chain, and falls back to legacy fees when priority-fee RPC is unsupported', async () => {
    const prevEthereum = global.ethereum;
    global.ethereum = { selectedAddress: HEX_USER, request: async () => VALID_SIG };
    try {
      const forwarded = [];
      const mockProvider = {
        tag: 'bound',
        async request(payload) {
          if (this.tag !== 'bound') {
            throw new Error('Lost this binding');
          }
          if (payload.method === 'eth_chainId') {
            return '0x405'; // 1029
          }
          if (payload.method === 'eth_blockNumber') {
            return '0x10';
          }
          if (payload.method === 'eth_getTransactionCount') {
            return '0x0';
          }
          if (payload.method === 'eth_getBlockByNumber') {
            return { baseFeePerGas: '0x3b9aca00' };
          }
          if (payload.method === 'eth_maxPriorityFeePerGas') {
            const err = new Error('Method not found');
            err.code = -32601;
            throw err;
          }
          forwarded.push(payload);
          return '0xhash';
        },
      };
      wrapEthereum(mockProvider);

      const ethPayload = {
        method: 'eth_sendTransaction',
        params: [{ from: HEX_USER, to: HEX_USER, gasPrice: '0x1', accessList: [] }],
      };
      const ethRes = await mockProvider.request(ethPayload);
      expect(ethRes).toBe('0xhash');
      expect(forwarded[0]).toBe(ethPayload);

      // Conflux-only key (storageLimit: null) must stay on Conflux signing path rather than forwarding to Ethereum
      await expect(mockProvider.request({
        method: 'eth_sendTransaction',
        params: [{ from: HEX_USER, to: HEX_USER, type: 2, storageLimit: null }],
      })).rejects.toThrow(/'gas' and 'storageLimit' field is needed/);

      // Conflicting transaction networkId against connected chainId (1029) must be rejected
      await expect(mockProvider.request({
        method: 'eth_sendTransaction',
        params: [{ from: HEX_USER, to: TESTNET_USER, networkId: 1, gas: '0x5208', storageLimit: '0x0', gasPrice: '0x1' }],
      })).rejects.toThrow(/does not match expected networkId/);

      // Auto-selected fee discovery falls back to legacy gasPrice when priority fee RPC is unsupported
      const fallbackRes = await mockProvider.request({
        method: 'eth_sendTransaction',
        params: [{ from: HEX_USER, to: HEX_USER, gas: '0x5208', storageLimit: '0x0' }],
      });
      expect(fallbackRes).toBe('0xhash');
    } finally {
      if (prevEthereum === undefined) {
        delete global.ethereum;
      } else {
        global.ethereum = prevEthereum;
      }
    }
  });

  test('wrapConflux omits null gas/storageLimit from estimate input while preserving explicit zero storageLimit', async () => {
    const prevEthereum = global.ethereum;
    global.ethereum = { selectedAddress: HEX_USER, request: async () => VALID_SIG };
    try {
      let seenEstimateArg;
      const mockProvider = {
        async call(method, ...params) {
          if (method === 'cfx_getStatus') {
            return { chainId: '0x1', networkId: '0x1' };
          }
          if (method === 'cfx_epochNumber') {
            return '0x10';
          }
          if (method === 'cfx_getNextNonce') {
            return '0x0';
          }
          if (method === 'cfx_getBlockByEpochNumber') {
            return { baseFeePerGas: null };
          }
          if (method === 'cfx_estimateGasAndCollateral') {
            [seenEstimateArg] = params;
            return { gasLimit: '0x5208', storageCollateralized: '0x0' };
          }
          if (method === 'cfx_sendRawTransaction') {
            return '0xhash';
          }
          throw new Error(`Unexpected method ${method}`);
        },
      };
      wrapConflux(mockProvider);

      const res = await mockProvider.call('cfx_sendTransaction', {
        from: TESTNET_USER,
        to: TESTNET_USER,
        gas: null,
        storageLimit: null,
        gasPrice: '0x1',
      });
      expect(res).toBe('0xhash');
      expect(seenEstimateArg.gas).toBeUndefined();
      expect(seenEstimateArg.storageLimit).toBeUndefined();

      // Fully populated hex tx with wrong chainId still checks cfx_getStatus and rejects
      await expect(mockProvider.call('cfx_sendTransaction', {
        from: HEX_USER,
        to: HEX_USER,
        chainId: 1029,
        gas: '0x5208',
        storageLimit: '0x0',
        epochHeight: '0x10',
        nonce: '0x0',
        gasPrice: '0x1',
      })).rejects.toThrow(/does not match node chainId/);
    } finally {
      if (prevEthereum === undefined) {
        delete global.ethereum;
      } else {
        global.ethereum = prevEthereum;
      }
    }
  });
});
