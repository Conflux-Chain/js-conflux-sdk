const RPCError = require('../provider/RPCError');
const Transaction = require('../Transaction');
const CONST = require('../CONST');
const format = require('../util/format');
const JSBI = require('../util/jsbi');
const { assertTxAddressNetwork, assertTxChainId } = require('../util/address');
const {
  isDefined,
  cloneTxOption,
  normalizeTxType,
  validateFeeFields,
  populateEip1559Fees,
} = require('./txFee');

const SEND_TX_METHOD = 'cfx_sendTransaction';
const SEND_RAW_TX_METHOD = 'cfx_sendRawTransaction';
const BASE_FEE_FETCH_CONCURRENCY = 8;
const ZERO = JSBI.BigInt(0);
const ONE = JSBI.BigInt(1);

function cloneRpcParam(value) {
  if (Buffer.isBuffer(value)) {
    return Buffer.from(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new value.constructor(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  }
  if (Array.isArray(value)) {
    return value.map(cloneRpcParam);
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cloneRpcParam(v)]));
  }
  return value;
}

class BatchRequester {
  /**
   * BatchRequester constructor.
   *
   * @param {import('../Conflux').Conflux} conflux - A Conflux instance
   */
  constructor(conflux) {
    this.conflux = conflux;
    this.requests = [];
    this.decoders = [];
    this.accountNextNonces = {};
    this.accountUsedNonces = {};
    this._executing = false;
    this._batchGen = 0;
  }

  /**
   * Add RPC method request to batch builder
   * @param {object} A - request meta info object, include 'request' and 'decoder'
   * @param {object} A.request - JSON-RPC request object, include `method` and `params` array
   * @param {function} A.decoder - Response decoder
   * @example
   * Low level example:
   * batchRequester.add({
   *  "request": {
   *    "method": "cfx_getStatus",
   *    "params": []
   *  },
   *  "decoder": decoderFunction
   * });
   *
   * Use RPC method's request method to build request:
   * batchRequester.add(conflux.cfx.getBalance.request('cfxtest:aasm4c231py7j34fghntcfkdt2nm9xv1tu6jd3r1s7'));
   */
  add({ request, decoder = any => any }) {
    if (this._executing) {
      throw new Error('Cannot add requests to BatchRequester while execute() is in progress');
    }
    this.requests.push(request);
    this.decoders.push(decoder);
  }

  addTransaction(txOption) {
    const cloned = cloneTxOption(txOption);
    this.add({
      request: {
        method: SEND_TX_METHOD,
        params: [cloned],
      },
    });
  }

  /**
   * Clear Batch requester's requests and decoders
   */
  clear() {
    this._batchGen += 1;
    this.requests = [];
    this.decoders = [];
    this.accountNextNonces = {};
    this.accountUsedNonces = {};
  }

  /**
   * Batch send the RPC requests, retrive the responses and decode
   * @returns {Array}
   * @example await batchRequester.execute();
   */
  async execute() {
    if (this._executing) {
      throw new Error('BatchRequester.execute() is already in progress');
    }
    this._executing = true;
    try {
      const startGen = this._batchGen;
      const decoders = this.decoders.slice();
      const hasTxRequests = this.requests.some(req => (
        (req.method === SEND_TX_METHOD || req.method === SEND_RAW_TX_METHOD) && req.params[0]
      ));
      const ctx = hasTxRequests ? this.conflux._captureNetworkContext() : null;
      const workingRequests = this.requests.map(req => {
        if (req.method === SEND_TX_METHOD && req.params[0]) {
          return { ...req, params: [cloneTxOption(req.params[0]), ...req.params.slice(1)] };
        }
        if (req.method === SEND_RAW_TX_METHOD && req.params[0]) {
          return { ...req, params: [format.hex(req.params[0]), ...req.params.slice(1)] };
        }
        return { ...req, params: Array.isArray(req.params) ? req.params.map(cloneRpcParam) : cloneRpcParam(req.params) };
      });
      const signingDecisions = new Map();
      for (const req of workingRequests) {
        if (req.method === SEND_TX_METHOD && req.params[0]) {
          const from = req.params[0].from;
          const shouldLocalSign = Boolean(from && this.conflux.wallet.has(from));
          const expectedAccount = shouldLocalSign ? this.conflux.wallet.get(`${from}`) : null;
          signingDecisions.set(req, { from, shouldLocalSign, expectedAccount });
        }
      }
      const assertBatchState = () => {
        if (this._batchGen !== startGen) {
          throw new Error('BatchRequester was cleared during execute()');
        }
        if (ctx) {
          this.conflux._assertNetworkContext(ctx, 'batch execute');
        }
      };
      const assertSingleSigningDecision = decision => {
        const { from, shouldLocalSign, expectedAccount } = decision;
        if (shouldLocalSign) {
          if (!from || !this.conflux.wallet.has(from)) {
            throw new Error(`Account ${from} was removed from wallet during batch execute`);
          }
          const currentAccount = this.conflux.wallet.get(`${from}`);
          if (currentAccount !== expectedAccount) {
            throw new Error(`Account ${from} changed in wallet during batch execute`);
          }
        } else if (from && this.conflux.wallet.has(from)) {
          throw new Error(`Account ${from} was added to wallet during batch execute`);
        }
      };
      const assertSigningDecisions = () => {
        for (const decision of signingDecisions.values()) {
          assertSingleSigningDecision(decision);
        }
      };
      const nonceState = {
        accountNextNonces: { ...this.accountNextNonces },
        accountUsedNonces: Object.fromEntries(
          Object.entries(this.accountUsedNonces).map(([addr, used]) => [addr, { ...used }]),
        ),
      };

      // prepare transaction nonce and sign it on execution-local copies
      const _requests = [];
      const { decodedRawTxs } = await this._prepareTxCommonInfo(workingRequests, signingDecisions, assertBatchState);
      assertBatchState();
      await this._prepareTxNonce(workingRequests, nonceState, decodedRawTxs, signingDecisions, assertBatchState);
      assertBatchState();
      await this._prepareGasAndStorage(workingRequests, ctx, assertBatchState);
      assertBatchState();
      assertSigningDecisions();
      // eslint-disable-next-line no-plusplus
      for (let i = 0; i < workingRequests.length; i++) {
        const req = workingRequests[i];

        if (req.method === SEND_TX_METHOD && req.params[0]) {
          const decision = signingDecisions.get(req);
          if (decision && decision.shouldLocalSign) {
            assertBatchState();
            assertSingleSigningDecision(decision);
            // eslint-disable-next-line no-await-in-loop
            const signedTx = await decision.expectedAccount.signTransaction(req.params[0]);
            // change method to cfx_sendRawTransaction
            req.method = SEND_RAW_TX_METHOD;
            req.params = [signedTx.serialize()];
          } else {
            req.params[0] = this.conflux._formatCallTx(req.params[0]);
          }
        }

        _requests[i] = req;
      }

      assertBatchState();
      assertSigningDecisions();
      this.requests = _requests;
      this.accountNextNonces = nonceState.accountNextNonces;
      this.accountUsedNonces = nonceState.accountUsedNonces;
      // decode response
      const results = await this.conflux.provider.batch(_requests);
      return results.map((data, i) => {
        if (data instanceof RPCError) { // If is error direct return
          return data;
        }
        try {
          return decoders[i](data);
        } catch (err) {
          return err;
        }
      });
    } finally {
      this._executing = false;
    }
  }

  async _prepareTxNonce(
    requests = this.requests,
    nonceState = this,
    decodedRawTxs = new Map(),
    signingDecisions = null,
    assertBatchState = null,
  ) {
    // Reserve all decoded raw transaction nonces first so earlier local drafts cannot collide with them.
    // eslint-disable-next-line no-plusplus
    for (let i = 0; i < requests.length; i++) {
      const req = requests[i];
      if (req.method === SEND_RAW_TX_METHOD) {
        const _tx = decodedRawTxs.get(req) || Transaction.decodeRaw(req.params[0]);
        this._markNonceUsed(_tx.from, _tx.nonce, nonceState);
      }
    }

    // eslint-disable-next-line no-plusplus
    for (let i = 0; i < requests.length; i++) {
      const req = requests[i];

      if (req.method === SEND_TX_METHOD && req.params[0]) {
        const decision = signingDecisions && signingDecisions.get(req);
        const shouldLocalSign = decision
          ? decision.shouldLocalSign
          : Boolean(req.params[0].from && this.conflux.wallet.has(req.params[0].from));
        if (shouldLocalSign) {
          // prepare nonce
          const from = req.params[0].from;
          let _nonce = req.params[0].nonce;
          if (_nonce === undefined || _nonce === null || this._isNonceUsed(from, _nonce, nonceState)) {
            if (assertBatchState) {
              assertBatchState();
            }
            // eslint-disable-next-line no-await-in-loop
            _nonce = await this._getNextNonce(from, nonceState);
            if (assertBatchState) {
              assertBatchState();
            }
            req.params[0].nonce = _nonce;
          }
          this._markNonceUsed(from, _nonce, nonceState);
        }
      }
    }
  }

  async _prepareTxCommonInfo(requests = this.requests, signingDecisions = null, assertBatchState = null) {
    const { defaultGasPrice } = this.conflux;
    let epochHeightPromise;
    let gasPricePromise;
    let maxPriorityFeePromise;
    const baseFeePromises = new Map();

    const getEpochHeight = () => {
      if (!epochHeightPromise) {
        if (assertBatchState) {
          assertBatchState();
        }
        epochHeightPromise = this.conflux.cfx.epochNumber();
      }
      return epochHeightPromise;
    };

    const getGasPrice = () => {
      if (!gasPricePromise) {
        if (assertBatchState) {
          assertBatchState();
        }
        gasPricePromise = this.conflux.cfx.gasPrice();
      }
      return gasPricePromise;
    };

    const getMaxPriorityFeePerGas = () => {
      if (!maxPriorityFeePromise) {
        if (assertBatchState) {
          assertBatchState();
        }
        maxPriorityFeePromise = this.conflux.cfx.maxPriorityFeePerGas();
      }
      return maxPriorityFeePromise;
    };

    const getBaseFeePerGas = epochHeight => {
      const key = format.epochNumber(epochHeight);
      if (!baseFeePromises.has(key)) {
        if (assertBatchState) {
          assertBatchState();
        }
        const promise = this.conflux.cfx.getBlockByEpochNumber(epochHeight, false).then(block => {
          if (!block) {
            throw new Error(`Block not found for epoch ${epochHeight}`);
          }
          return block.baseFeePerGas;
        });
        baseFeePromises.set(key, promise);
      }
      return baseFeePromises.get(key);
    };

    const txEntries = [];
    const decodedRawTxs = new Map();
    let hasLocalSign = false;
    let needsEpochHeight = false;
    let needsGasPrice = false;
    let needsMaxPriorityFee = false;

    // Validate all drafts locally before any RPC calls.
    // eslint-disable-next-line no-plusplus
    for (let i = 0; i < requests.length; i++) {
      const req = requests[i];

      if (req.method === SEND_RAW_TX_METHOD && req.params[0]) {
        decodedRawTxs.set(req, Transaction.decodeRaw(req.params[0]));
      }

      if (req.method === SEND_TX_METHOD && req.params[0]) {
        const tx = req.params[0];
        const decision = signingDecisions && signingDecisions.get(req);
        const shouldLocalSign = decision
          ? decision.shouldLocalSign
          : Boolean(tx.from && this.conflux.wallet.has(tx.from));
        if (shouldLocalSign) {
          hasLocalSign = true;
        }
        assertTxAddressNetwork(tx, this.conflux.networkId);
        const normalizedSuppliedChainId = assertTxChainId(tx, undefined);
        const draft = { ...tx };
        if (normalizedSuppliedChainId !== undefined) {
          draft.chainId = normalizedSuppliedChainId;
        }

        if (!isDefined(draft.epochHeight)) {
          needsEpochHeight = true;
        }

        normalizeTxType(draft);
        const { hasGasPrice, hasMaxFee, hasMaxPriority } = validateFeeFields(draft);

        const isEip1559 = draft.type === CONST.TRANSACTION_TYPE_EIP1559
          || (!isDefined(draft.type) && (hasMaxFee || hasMaxPriority));

        if (isEip1559) {
          if (!hasMaxPriority) {
            needsMaxPriorityFee = true;
          }
        } else if (!hasGasPrice && !isDefined(defaultGasPrice)) {
          needsGasPrice = true;
        }

        txEntries.push({ tx, draft, isEip1559, hasMaxFee });
      }
    }

    let expectedChainId;
    if (hasLocalSign || ((txEntries.length > 0 || decodedRawTxs.size > 0) && this.conflux._hasNetworkOrChainContext())) {
      expectedChainId = await this.conflux._resolveExpectedChainId();
      if (assertBatchState) {
        assertBatchState();
      }
      for (const decodedTx of decodedRawTxs.values()) {
        assertTxChainId(decodedTx, expectedChainId);
      }
      for (const { tx, draft } of txEntries) {
        assertTxChainId(tx, expectedChainId);
        draft.chainId = expectedChainId;
      }
    }

    let stopped = false;

    const fetchEpochAndBlocks = async () => {
      if (needsEpochHeight) {
        const commonEpochHeight = await getEpochHeight();
        if (stopped) {
          return;
        }
        if (assertBatchState) {
          assertBatchState();
        }
        for (const { draft } of txEntries) {
          if (!isDefined(draft.epochHeight)) {
            draft.epochHeight = commonEpochHeight;
          }
        }
      }

      if (stopped) {
        return;
      }

      const epochsToFetch = [];
      const seenEpochs = new Set();
      for (const { draft, isEip1559, hasMaxFee } of txEntries) {
        if (isEip1559 && !hasMaxFee) {
          const key = format.epochNumber(draft.epochHeight);
          if (!seenEpochs.has(key)) {
            seenEpochs.add(key);
            epochsToFetch.push(draft.epochHeight);
          }
        }
      }

      if (epochsToFetch.length > 0) {
        let nextIndex = 0;
        const workerCount = Math.min(BASE_FEE_FETCH_CONCURRENCY, epochsToFetch.length);
        await Promise.all(Array.from({ length: workerCount }, async () => {
          while (!stopped && nextIndex < epochsToFetch.length) {
            const epoch = epochsToFetch[nextIndex];
            nextIndex += 1;
            try {
              if (assertBatchState) {
                assertBatchState();
              }
              // eslint-disable-next-line no-await-in-loop
              await getBaseFeePerGas(epoch);
            } catch (err) {
              stopped = true;
              throw err;
            }
          }
        }));
      }
    };

    try {
      await Promise.all([
        fetchEpochAndBlocks(),
        needsGasPrice ? getGasPrice() : Promise.resolve(),
        needsMaxPriorityFee ? getMaxPriorityFeePerGas() : Promise.resolve(),
      ]);
    } catch (err) {
      stopped = true;
      throw err;
    }

    for (const { draft, isEip1559 } of txEntries) {
      if (isEip1559) {
        if (draft.gasPrice === null) {
          delete draft.gasPrice;
        }
        draft.type = CONST.TRANSACTION_TYPE_EIP1559;
        // eslint-disable-next-line no-await-in-loop
        await populateEip1559Fees(draft, {
          getMaxPriorityFeePerGas,
          getBaseFeePerGas: () => getBaseFeePerGas(draft.epochHeight),
        });
      } else {
        if (draft.maxFeePerGas === null) {
          delete draft.maxFeePerGas;
        }
        if (draft.maxPriorityFeePerGas === null) {
          delete draft.maxPriorityFeePerGas;
        }
        if (!isDefined(draft.gasPrice)) {
          if (isDefined(defaultGasPrice)) {
            draft.gasPrice = defaultGasPrice;
          } else {
            // eslint-disable-next-line no-await-in-loop
            const rpcGasPrice = await getGasPrice();
            draft.gasPrice = JSBI.equal(format.bigUInt(rpcGasPrice), ZERO) ? CONST.MIN_GAS_PRICE : rpcGasPrice;
          }
        }
      }
    }

    for (const { tx, draft } of txEntries) {
      ['type', 'gasPrice', 'maxFeePerGas', 'maxPriorityFeePerGas'].forEach(field => {
        if (!(field in draft)) {
          delete tx[field];
        }
      });
      Object.assign(tx, draft);
    }

    return { expectedChainId, decodedRawTxs };
  }

  async _prepareGasAndStorage(requests = this.requests, ctx = null, assertBatchState = null) {
    // eslint-disable-next-line no-plusplus
    for (let i = 0; i < requests.length; i++) {
      const req = requests[i];

      if (req.method === SEND_TX_METHOD && req.params[0]) {
        const missingGas = req.params[0].gas === undefined || req.params[0].gas === null;
        const missingStorageLimit = req.params[0].storageLimit === undefined || req.params[0].storageLimit === null;
        if (missingGas || missingStorageLimit) {
          if (assertBatchState) {
            assertBatchState();
          } else if (ctx) {
            this.conflux._assertNetworkContext(ctx, 'batch execute');
          }
          const estimateTx = { ...req.params[0] };
          if (missingGas) {
            delete estimateTx.gas;
          }
          if (missingStorageLimit) {
            delete estimateTx.storageLimit;
          }
          // eslint-disable-next-line no-await-in-loop
          const {
            gasLimit,
            storageCollateralized,
          } = await this.conflux.cfx.estimateGasAndCollateral(estimateTx);
          if (assertBatchState) {
            assertBatchState();
          }
          if (missingGas) {
            req.params[0].gas = gasLimit;
          }
          if (missingStorageLimit) {
            req.params[0].storageLimit = storageCollateralized;
          }
        }
      }
    }
  }

  _markNonceUsed(from, nonce, nonceState = this) {
    from = format.address(from, this.conflux.networkId);
    nonce = format.bigUInt(nonce);

    if (!nonceState.accountUsedNonces[from]) {
      nonceState.accountUsedNonces[from] = {};
    }
    nonceState.accountUsedNonces[from][nonce] = true;
  }

  _isNonceUsed(from, nonce, nonceState = this) {
    from = format.address(from, this.conflux.networkId);
    nonce = format.bigUInt(nonce);

    return nonceState.accountUsedNonces[from] && nonceState.accountUsedNonces[from][nonce];
  }

  async _getNextNonce(from, nonceState = this) {
    from = format.address(from, this.conflux.networkId);
    let _nonce = nonceState.accountNextNonces[from];
    if (_nonce === undefined) {
      _nonce = await this.conflux.advanced.getNextUsableNonce(from);
    }
    _nonce = format.bigUInt(_nonce);
    while (nonceState.accountUsedNonces[from] && nonceState.accountUsedNonces[from][_nonce]) {
      _nonce = JSBI.add(_nonce, ONE);
    }

    nonceState.accountNextNonces[from] = JSBI.add(_nonce, ONE); // update next nonce

    return _nonce;
  }
}

module.exports = BatchRequester;
