const { Conflux, Transaction, sign } = require('../src');
const { wrapEthereum, wrapConflux } = require('../src/util/providerWrapper');

const TESTNET_USER = 'cfxtest:aak2rra2njvd77ezwjvx04kkds9fzagfe6d5r8e957';
const HEX_USER = '0x1111111111111111111111111111111111111111';
const TEST_PK_BUF = Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'hex');

function mockEthSign({ params }) {
  const hash = Buffer.from(params[1].slice(2), 'hex');
  const { r, s, v } = sign.ecdsaSign(hash, TEST_PK_BUF);
  return `0x${r.toString('hex')}${s.toString('hex')}${(v + 27).toString(16).padStart(2, '0')}`;
}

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
    global.ethereum = { selectedAddress: HEX_USER, request: async payload => mockEthSign(payload) };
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
            return { baseFeePerGas: '0x77359400' }; // 2 GDrip (> MIN_GAS_PRICE)
          }
          if (payload.method === 'eth_gasPrice') {
            return '0x3b9aca00'; // 1 GDrip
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

      // Auto-selected fee discovery falls back to legacy gasPrice covering cached baseFeePerGas
      const fallbackRes = await mockProvider.request({
        method: 'eth_sendTransaction',
        params: [{ from: HEX_USER, to: HEX_USER, gas: '0x5208', storageLimit: '0x0' }],
      });
      expect(fallbackRes).toBe('0xhash');
      const rawSend = forwarded.find(req => req.method === 'eth_sendRawTransaction');
      const decodedFallback = Transaction.decodeRaw(rawSend.params[0]);
      expect(decodedFallback.gasPrice).toEqual(BigInt('2000000000'));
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
    global.ethereum = { selectedAddress: HEX_USER, request: async payload => mockEthSign(payload) };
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
      // Configured networkId conflicting with node status.networkId must be rejected
      const mismatchedProvider = {
        call: async method => {
          if (method === 'cfx_getStatus') {
            return { chainId: '0x405', networkId: '0x405' };
          }
          if (method === 'cfx_epochNumber') {
            return '0x10';
          }
          if (method === 'cfx_getNextNonce') {
            return '0x0';
          }
          return '0xhash';
        },
      };
      wrapConflux(mismatchedProvider, { networkId: 1 });
      await expect(mismatchedProvider.call('cfx_sendTransaction', {
        from: HEX_USER,
        to: TESTNET_USER,
        gas: '0x5208',
        storageLimit: '0x0',
        gasPrice: '0x1',
      })).rejects.toThrow(/configured networkId.*does not match node networkId/);
    } finally {
      if (prevEthereum === undefined) {
        delete global.ethereum;
      } else {
        global.ethereum = prevEthereum;
      }
    }
  });
});
