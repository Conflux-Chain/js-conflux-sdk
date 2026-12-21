const RPCError = require('../provider/RPCError');
const Transaction = require('../Transaction');
const CONST = require('../CONST');
const { assert } = require('../util');
const format = require('../util/format');
const addressUtil = require('../util/address');
const {
  isDefined,
  normalizeTxType,
  validateFeeFields,
  populateEip1559Fees,
} = require('./txFee');
const { assertTxChainId, assertTxNetworkId, hasTxNetworkPrefix, needsNetworkToFormat, getCheckedStatus, snapshotTxOptions } = require('./txNetwork');

const SEND_TX_METHOD = 'cfx_sendTransaction';
const SEND_RAW_TX_METHOD = 'cfx_sendRawTransaction';
const CALL_METHOD = 'cfx_call';
const ESTIMATE_METHOD = 'cfx_estimateGasAndCollateral';
const BASE_FEE_FETCH_CONCURRENCY = 8;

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
    this.txAddressChecks = [];
    this.requestFormatters = [];
    this.accountNextNonces = {};
    this.accountUsedNonces = {};
    this._resolvedNetworkId = undefined;
    this._executing = false;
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
  add({ request, decoder = any => any, txAddresses, formatRequest }) {
    // requests built by `call.request` keep their deferred formatting on the request object itself,
    // so it is not lost when the descriptor is destructured into `{ request, decoder }`
    const deferredFormat = request && request.deferredFormat;
    txAddresses = txAddresses || (deferredFormat && deferredFormat.txAddresses) || (request && request.txAddresses);
    formatRequest = formatRequest || (deferredFormat && deferredFormat.format);
    if (!formatRequest && request && request._deferredFormat
      && (request.method === CALL_METHOD || request.method === ESTIMATE_METHOD)
      && Array.isArray(request.params)) {
      const method = request.method;
      const tx = snapshotTxOptions(request.params[0]);
      const restParams = request.params.slice(1);
      txAddresses = txAddresses || tx;
      formatRequest = networkId => ({
        method,
        params: [
          this.conflux._formatCallTx(tx, networkId),
          ...restParams,
        ],
      });
      request = {
        ...request,
        method,
        params: [tx, ...restParams],
      };
    } else if (formatRequest && request && Array.isArray(request.params)) {
      request = {
        ...request,
        params: request.params[0] ? [snapshotTxOptions(request.params[0]), ...request.params.slice(1)] : [...request.params],
      };
    }
    if (txAddresses) {
      txAddresses = snapshotTxOptions(txAddresses);
    }
    if (
      !formatRequest
      && request
      && (request.method === SEND_TX_METHOD || request.method === CALL_METHOD || request.method === ESTIMATE_METHOD)
      && Array.isArray(request.params)
    ) {
      request = {
        ...request,
        params: request.params[0] ? [snapshotTxOptions(request.params[0]), ...request.params.slice(1)] : [...request.params],
      };
    } else if (request && request.method === SEND_RAW_TX_METHOD && Array.isArray(request.params)) {
      request = {
        ...request,
        params: request.params.map(p => (Buffer.isBuffer(p) ? Buffer.from(p) : p)),
      };
    }
    this.requests.push(request);
    this.decoders.push(decoder);
    this.txAddressChecks.push(txAddresses);
    this.requestFormatters.push(formatRequest);
  }

  addTransaction(txOption) {
    this.add({
      request: {
        method: SEND_TX_METHOD,
        params: [txOption],
      },
    });
  }

  /**
   * Clear Batch requester's requests and decoders
   */
  clear() {
    this.requests = [];
    this.decoders = [];
    this.txAddressChecks = [];
    this.requestFormatters = [];
    this.accountNextNonces = {};
    this.accountUsedNonces = {};
    this._resolvedNetworkId = undefined;
  }

  /**
   * Abort if the client's configured networkId was changed to a conflicting network while
   * this batch execution is in progress.
   * @private
   */
  _assertBatchNetwork(state) {
    if (!state) {
      return;
    }
    const live = this.conflux.networkId;
    if (isDefined(state.resolvedNetworkId) && isDefined(live) && Number(live) !== Number(state.resolvedNetworkId)) {
      throw new Error('Conflux networkId changed while batch execution was in progress');
    }
    if (isDefined(state.initialNetworkId) && (!isDefined(live) || Number(live) !== Number(state.initialNetworkId))) {
      throw new Error('Conflux networkId changed while batch execution was in progress');
    }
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
      // Snapshot the batch entries, execution-local nonce copies, and decoding network at execution start
      // so concurrent `add()` / `clear()` calls or pre-signing failures can not corrupt persistent state.
      const decodeNetworkId = this.conflux.networkId;
      const clonedUsedNonces = {};
      Object.keys(this.accountUsedNonces).forEach(k => {
        clonedUsedNonces[k] = { ...this.accountUsedNonces[k] };
      });
      const state = {
        requests: [...this.requests],
        originRequests: [...this.requests],
        decoders: [...this.decoders],
        txAddressChecks: [...this.txAddressChecks],
        requestFormatters: [...this.requestFormatters],
        formattedRequests: [],
        initialNetworkId: this.conflux.networkId,
        resolvedNetworkId: undefined,
        accountNextNonces: { ...this.accountNextNonces },
        accountUsedNonces: clonedUsedNonces,
        originAccountNextNonces: this.accountNextNonces,
        originAccountUsedNonces: this.accountUsedNonces,
      };

      const _requests = [];
      await this._prepareTxCommonInfo(state);
      this._assertBatchNetwork(state);
      await this._prepareTxNonce(state);
      this._assertBatchNetwork(state);
      await this._prepareGasAndStorage(state);
      this._assertBatchNetwork(state);
      // eslint-disable-next-line no-plusplus
      for (let i = 0; i < state.requests.length; i++) {
        if (state.formattedRequests[i]) {
          // a fresh, wire-ready request built for the resolved network (without the `deferredFormat` marker),
          // preserving any caller-supplied JSON-RPC `id`
          const formatted = state.formattedRequests[i];
          const origin = state.requests[i];
          _requests[i] = (origin && 'id' in origin) ? { id: origin.id, ...formatted } : formatted;
          continue; // eslint-disable-line no-continue
        }
        let req = state.requests[i];

        if (req.method === SEND_TX_METHOD && req.params[0]) {
          if (req.params[0].from && this.conflux.wallet.has(req.params[0].from)) {
            this._assertBatchNetwork(state);
            // sign transaction
            const { from, chainId, nonce } = req.params[0];
            const account = await this.conflux.wallet.get(`${from}`);
            const signedTx = await account.signTransaction(req.params[0]);
            this._assertBatchNetwork(state);
            const signedRaw = signedTx.serialize();
            // commit nonce reservation to persistent maps only once backed by a cached signed tx
            const nonceKey = this._nonceKey(from, chainId);
            const usedNonce = format.bigUInt(nonce);
            if (!state.originAccountUsedNonces[nonceKey]) {
              state.originAccountUsedNonces[nonceKey] = {};
            }
            state.originAccountUsedNonces[nonceKey][usedNonce] = true;
            const nextNonce = usedNonce + BigInt(1);
            if (state.originAccountNextNonces[nonceKey] === undefined || state.originAccountNextNonces[nonceKey] < nextNonce) {
              state.originAccountNextNonces[nonceKey] = nextNonce;
            }
            // cache the signed raw transaction (and its network constraint) on the original queue entry
            // so retrying execute() after a timeout re-submits the same bytes and still validates networkId
            const originReq = state.originRequests[i];
            if (originReq) {
              originReq.method = SEND_RAW_TX_METHOD;
              originReq.params = [signedRaw];
              if (isDefined(state.resolvedNetworkId)) {
                originReq._expectedNetworkId = state.resolvedNetworkId;
              }
            }
            req.method = SEND_RAW_TX_METHOD;
            req.params = [signedRaw];
          } else {
            req.params[0] = this.conflux._formatCallTx(req.params[0], state.resolvedNetworkId);
          }
        }

        if (req && isDefined(req._expectedNetworkId)) {
          const { _expectedNetworkId, ...cleanReq } = req;
          req = cleanReq;
        }
        if (req && Array.isArray(req.params) && req.params[0] && typeof req.params[0] === 'object' && '_argNetworkIds' in req.params[0]) {
          const { _argNetworkIds, ...cleanTx } = req.params[0];
          req = { ...req, params: [cleanTx, ...req.params.slice(1)] };
        }
        _requests[i] = req;
      }

      this._assertBatchNetwork(state);
      // decode response
      const results = await this.conflux.provider.batch(_requests);
      return results.map((data, i) => {
        if (data instanceof RPCError) { // If is error direct return
          return data;
        }
        const decoder = state.decoders[i];
        return decoder._decodeWithNetworkId ? decoder._decodeWithNetworkId(data, decodeNetworkId) : decoder(data);
      });
    } finally {
      this._executing = false;
    }
  }

  async _prepareTxNonce(state = null) {
    const requests = state ? state.requests : this.requests;
    // eslint-disable-next-line no-plusplus
    for (let i = 0; i < requests.length; i++) {
      const req = requests[i];

      if (req.method === SEND_RAW_TX_METHOD) {
        // nonces are reserved per chain, so a raw transaction of another chain can not shift the nonces of this one
        const _tx = Transaction.decodeRaw(req.params[0]);
        this._markNonceUsed(_tx.from, _tx.nonce, _tx.chainId, state);
      }

      if (
        req.method === SEND_TX_METHOD
        && req.params[0]
        && req.params[0].from
        && this.conflux.wallet.has(req.params[0].from)
      ) {
        // prepare nonce
        const { from, chainId } = req.params[0];
        let _nonce = req.params[0].nonce;
        if (_nonce === undefined || _nonce === null || this._isNonceUsed(from, _nonce, chainId, state)) {
          _nonce = await this._getNextNonce(from, chainId, state);
          req.params[0].nonce = _nonce;
        }
        this._markNonceUsed(from, _nonce, chainId, state);
      }
    }
  }

  async _prepareTxCommonInfo(state = null) {
    const requests = state ? state.requests : this.requests;
    const txAddressChecks = state ? state.txAddressChecks : this.txAddressChecks;
    const requestFormatters = state ? state.requestFormatters : this.requestFormatters;
    let epochHeightPromise;
    let gasPricePromise;
    let maxPriorityFeePromise;
    const baseFeePromises = new Map();

    const getEpochHeight = () => {
      if (!epochHeightPromise) {
        epochHeightPromise = this.conflux.cfx.epochNumber();
      }
      return epochHeightPromise;
    };

    const getGasPrice = () => {
      if (!gasPricePromise) {
        gasPricePromise = this.conflux.cfx.gasPrice();
      }
      return gasPricePromise;
    };

    const getMaxPriorityFeePerGas = () => {
      if (!maxPriorityFeePromise) {
        maxPriorityFeePromise = this.conflux.cfx.maxPriorityFeePerGas();
      }
      return maxPriorityFeePromise;
    };

    const getBaseFeePerGas = epochHeight => {
      const key = format.epochNumber(epochHeight);
      if (!baseFeePromises.has(key)) {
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

    // if networkId is not configured, use the network of the RPC
    let { networkId } = this.conflux;
    let defaultChainId = networkId;
    const sendTxs = [];
    const txObjectsToCheck = [];
    const txObjectsToFormat = [];
    const expectedNetworkIds = [];
    // eslint-disable-next-line no-plusplus
    for (let i = 0; i < requests.length; i++) {
      let req = requests[i];
      const hasDeferredFormatter = Boolean(requestFormatters[i]);
      if (
        !hasDeferredFormatter
        && (req.method === SEND_TX_METHOD || req.method === CALL_METHOD || req.method === ESTIMATE_METHOD)
        && Array.isArray(req.params)
      ) {
        // snapshot tx params before the first await so caller mutations can not change what is validated or sent
        req = {
          ...req,
          params: req.params[0] ? [snapshotTxOptions(req.params[0]), ...req.params.slice(1)] : [...req.params],
        };
        requests[i] = req;
      } else if (req.method === SEND_RAW_TX_METHOD && Array.isArray(req.params)) {
        req = {
          ...req,
          params: req.params.map(p => (Buffer.isBuffer(p) ? Buffer.from(p) : p)),
        };
        requests[i] = req;
      }
      if (req.method === SEND_TX_METHOD && Array.isArray(req.params) && req.params[0]) {
        sendTxs.push(req.params[0]);
        txObjectsToFormat.push(req.params[0]);
      }
      if (req && isDefined(req._expectedNetworkId)) {
        expectedNetworkIds.push(req._expectedNetworkId);
      }
      if (txAddressChecks[i]) {
        txObjectsToCheck.push(txAddressChecks[i]);
        if (hasDeferredFormatter) {
          txObjectsToFormat.push(txAddressChecks[i]);
        }
      }
      if (
        (req.method === SEND_TX_METHOD || req.method === CALL_METHOD || req.method === ESTIMATE_METHOD)
        && req.params && req.params[0]
      ) {
        txObjectsToCheck.push(req.params[0]);
        if (hasDeferredFormatter) {
          txObjectsToFormat.push(req.params[0]);
        }
      }
    }
    // Only sends and deferred requests require formatting hex addresses into base32;
    // low-level wire-ready hex calls are forwarded unchanged unless they carry prefixes or _expectedNetworkId.
    const needsDefaultChainId = sendTxs.some(tx => !isDefined(tx.chainId));
    const needsNetworkForFormatting = txObjectsToFormat.some(tx => needsNetworkToFormat(this.conflux, tx));
    const hasExpectedNetworkId = expectedNetworkIds.length > 0;
    if (!isDefined(networkId)) {
      if (needsDefaultChainId || txObjectsToCheck.some(hasTxNetworkPrefix) || needsNetworkForFormatting || hasExpectedNetworkId) {
        const status = await getCheckedStatus(this.conflux, txObjectsToCheck, {
          requireChainId: needsDefaultChainId,
          requireNetworkId: hasExpectedNetworkId,
          formatTxs: txObjectsToFormat,
        });
        networkId = status.networkId;
        defaultChainId = status.chainId;
      }
    } else {
      txObjectsToCheck.forEach(tx => assertTxNetworkId(tx, networkId));
    }
    expectedNetworkIds.forEach(expected => {
      assert(Number(expected) === Number(networkId), 'request networkId does not match current RPC\'s networkId');
    });
    if (state) {
      state.resolvedNetworkId = networkId;
    } else {
      this._resolvedNetworkId = networkId;
    }

    // requests built by `call.request` and `estimateGasAndCollateral.request` keep the original addresses
    // until the RPC network is known, so build the requests to submit now. The descriptors are not modified.
    if (state) {
      state.formattedRequests = requestFormatters.map(formatRequest => (formatRequest ? formatRequest(networkId) : undefined));
    }

    const txEntries = [];
    let needsEpochHeight = false;
    let needsGasPrice = false;
    let needsMaxPriorityFee = false;

    // eslint-disable-next-line no-plusplus
    for (let i = 0; i < requests.length; i++) {
      const req = requests[i];

      if (req.method === SEND_TX_METHOD && req.params[0]) {
        const tx = req.params[0];
        const draft = { ...tx };
        assertTxNetworkId(draft, networkId);

        if (!isDefined(draft.chainId)) {
          draft.chainId = defaultChainId;
        }
        assertTxChainId(draft, draft.chainId);

        if (!isDefined(draft.epochHeight)) {
          needsEpochHeight = true;
        }

        normalizeTxType(draft);
        const { hasGasPrice, hasMaxFee, hasMaxPriority } = validateFeeFields(draft);

        const isEip1559 = draft.type === CONST.TRANSACTION_TYPE_EIP1559
          || (!isDefined(draft.type) && (hasMaxFee || hasMaxPriority));

        if (isEip1559 && hasGasPrice) {
          throw new Error('`gasPrice` should not be set for EIP-1559 transaction');
        }

        if (isEip1559) {
          if (!hasMaxPriority) {
            needsMaxPriorityFee = true;
          }
        } else if (!hasGasPrice) {
          needsGasPrice = true;
        }

        txEntries.push({ tx, draft, isEip1559, hasMaxFee });
      }
    }

    let stopped = false;

    const fetchEpochAndBlocks = async () => {
      if (needsEpochHeight) {
        const commonEpochHeight = await getEpochHeight();
        if (stopped) {
          return;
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
          // eslint-disable-next-line no-await-in-loop
          draft.gasPrice = await getGasPrice();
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
  }

  async _prepareGasAndStorage(state = null) {
    const requests = state ? state.requests : this.requests;
    const resolvedNetworkId = state ? state.resolvedNetworkId : this._resolvedNetworkId;
    // eslint-disable-next-line no-plusplus
    for (let i = 0; i < requests.length; i++) {
      const req = requests[i];

      if (req.method === SEND_TX_METHOD && req.params[0]) {
        const missingGas = req.params[0].gas === undefined || req.params[0].gas === null;
        const missingStorageLimit = req.params[0].storageLimit === undefined || req.params[0].storageLimit === null;
        if (missingGas || missingStorageLimit) {
          const estimateTx = { ...req.params[0] };
          if (missingGas) {
            delete estimateTx.gas;
          }
          if (missingStorageLimit) {
            delete estimateTx.storageLimit;
          }
          const {
            gasLimit,
            storageCollateralized,
          } = isDefined(resolvedNetworkId) && !isDefined(this.conflux.networkId)
            ? await this.conflux.cfx._estimateGasAndCollateral(estimateTx, undefined, resolvedNetworkId)
            : await this.conflux.cfx.estimateGasAndCollateral(estimateTx);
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

  _effectiveNetworkId(state = null) {
    if (state) {
      return isDefined(state.resolvedNetworkId) ? state.resolvedNetworkId : state.initialNetworkId;
    }
    return isDefined(this.conflux.networkId) ? this.conflux.networkId : this._resolvedNetworkId;
  }

  _markNonceUsed(from, nonce, chainId, state = null) {
    const accountUsedNonces = state ? state.accountUsedNonces : this.accountUsedNonces;
    from = this._nonceKey(from, chainId);
    nonce = format.bigUInt(nonce);

    if (!accountUsedNonces[from]) {
      accountUsedNonces[from] = {};
    }
    accountUsedNonces[from][nonce] = true;
  }

  _isNonceUsed(from, nonce, chainId, state = null) {
    const accountUsedNonces = state ? state.accountUsedNonces : this.accountUsedNonces;
    from = this._nonceKey(from, chainId);
    nonce = format.bigUInt(nonce);

    return accountUsedNonces[from] && accountUsedNonces[from][nonce];
  }

  /**
   * The nonce caches are keyed by the chainId and the hex address, which does not depend on a resolved network ID.
   * @param {string} from
   * @param {number|string|bigint} [chainId]
   * @return {string}
   */
  _nonceKey(from, chainId) {
    // `from` may be an Account instance, a Buffer, a hex or a base32 address
    const decoded = addressUtil.decodeNetworkAddress(from);
    const hexAddress = format.hexAddress(decoded ? Buffer.from(decoded.hexAddress) : from).toLowerCase();
    return isDefined(chainId) ? `${format.uInt(chainId)}:${hexAddress}` : hexAddress;
  }

  async _getNextNonce(from, chainId, state = null) {
    this._assertBatchNetwork(state);
    const accountNextNonces = state ? state.accountNextNonces : this.accountNextNonces;
    const accountUsedNonces = state ? state.accountUsedNonces : this.accountUsedNonces;
    const key = this._nonceKey(from, chainId);
    let _nonce = accountNextNonces[key];
    if (_nonce === undefined) {
      const rpcFrom = this.conflux._formatAddress(from, this._effectiveNetworkId(state));
      _nonce = await this.conflux.advanced.getNextUsableNonce(rpcFrom);
    }
    //
    while (accountUsedNonces[key] && accountUsedNonces[key][_nonce]) {
      _nonce += BigInt(1);
    }

    accountNextNonces[key] = _nonce + BigInt(1); // update next nonce

    return _nonce;
  }
}

module.exports = BatchRequester;
