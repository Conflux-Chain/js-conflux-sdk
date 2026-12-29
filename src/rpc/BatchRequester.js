const RPCError = require('../provider/RPCError');
const Transaction = require('../Transaction');
const CONST = require('../CONST');
const format = require('../util/format');
const { AccessListEntry } = require('../primitives/AccessList');
const { assertTxAddressNetwork, assertTxChainId, normalizeChainId } = require('../util/address');
const {
  isDefined,
  normalizeTxType,
  validateFeeFields,
  populateEip1559Fees,
} = require('./txFee');

const SEND_TX_METHOD = 'cfx_sendTransaction';
const SEND_RAW_TX_METHOD = 'cfx_sendRawTransaction';
const BASE_FEE_FETCH_CONCURRENCY = 8;

function cloneBinary(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return format.hex(value);
  }
  return value;
}

function cloneStorageKeys(keys) {
  if (!Array.isArray(keys)) {
    return keys;
  }
  return keys.map(cloneBinary);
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
    this.requests.push(request);
    this.decoders.push(decoder);
  }

  addTransaction(txOption) {
    let cloned = txOption;
    if (txOption && typeof txOption === 'object') {
      cloned = { ...txOption };
      if (Buffer.isBuffer(txOption.data) || txOption.data instanceof Uint8Array) {
        cloned.data = format.hex(txOption.data);
      }
      if (Buffer.isBuffer(txOption.from) || txOption.from instanceof Uint8Array) {
        cloned.from = format.hex(txOption.from);
      }
      if (Buffer.isBuffer(txOption.to) || txOption.to instanceof Uint8Array) {
        cloned.to = format.hex(txOption.to);
      }
      if (Buffer.isBuffer(txOption.chainId) || txOption.chainId instanceof Uint8Array) {
        cloned.chainId = normalizeChainId(txOption.chainId);
      }
      if (Array.isArray(txOption.accessList)) {
        cloned.accessList = txOption.accessList.map(entry => {
          if (entry instanceof AccessListEntry) {
            return new AccessListEntry(entry.address, cloneStorageKeys(entry.storageKeys), entry.networkId);
          }
          if (Array.isArray(entry)) {
            return [cloneBinary(entry[0]), cloneStorageKeys(entry[1])];
          }
          if (entry && typeof entry === 'object') {
            return {
              ...entry,
              ...(entry.address !== undefined ? { address: cloneBinary(entry.address) } : {}),
              ...(Array.isArray(entry.storageKeys) ? { storageKeys: cloneStorageKeys(entry.storageKeys) } : {}),
            };
          }
          return entry;
        });
      }
    }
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
    // prepare transaction nonce and sign it
    const _requests = [];
    await this._prepareTxCommonInfo();
    await this._prepareTxNonce();
    await this._prepareGasAndStorage();
    // eslint-disable-next-line no-plusplus
    for (let i = 0; i < this.requests.length; i++) {
      const req = this.requests[i];

      if (req.method === SEND_TX_METHOD && req.params[0]) {
        if (req.params[0].from && this.conflux.wallet.has(req.params[0].from)) {
          // sign transaction
          const from = req.params[0].from;
          const account = await this.conflux.wallet.get(`${from}`);
          const signedTx = await account.signTransaction(req.params[0]);
          // change method to cfx_sendRawTransaction
          req.method = SEND_RAW_TX_METHOD;
          req.params = [signedTx.serialize()];
        } else {
          req.params[0] = this.conflux._formatCallTx(req.params[0]);
        }
      }

      _requests[i] = req;
    }

    // decode response
    const results = await this.conflux.provider.batch(_requests);
    return results.map((data, i) => {
      if (data instanceof RPCError) { // If is error direct return
        return data;
      }
      try {
        return this.decoders[i](data);
      } catch (err) {
        return err;
      }
    });
  }

  async _prepareTxNonce() {
    // eslint-disable-next-line no-plusplus
    for (let i = 0; i < this.requests.length; i++) {
      const req = this.requests[i];

      if (req.method === SEND_RAW_TX_METHOD) {
        const _tx = Transaction.decodeRaw(req.params[0]);
        this._markNonceUsed(_tx.from, _tx.nonce);
      }

      if (
        req.method === SEND_TX_METHOD
        && req.params[0]
        && req.params[0].from
        && this.conflux.wallet.has(req.params[0].from)
      ) {
        // prepare nonce
        const from = req.params[0].from;
        let _nonce = req.params[0].nonce;
        if (_nonce === undefined || _nonce === null || this._isNonceUsed(from, _nonce)) {
          _nonce = await this._getNextNonce(from);
          req.params[0].nonce = _nonce;
        }
        this._markNonceUsed(from, _nonce);
      }
    }
  }

  async _prepareTxCommonInfo() {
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

    const txEntries = [];
    let needsEpochHeight = false;
    let needsGasPrice = false;
    let needsMaxPriorityFee = false;

    // eslint-disable-next-line no-plusplus
    for (let i = 0; i < this.requests.length; i++) {
      const req = this.requests[i];

      if (req.method === SEND_TX_METHOD && req.params[0]) {
        const tx = req.params[0];
        assertTxAddressNetwork(tx, this.conflux.networkId);
        const expectedChainId = this.conflux._expectedChainId();
        assertTxChainId(tx, expectedChainId);
        const draft = { ...tx };

        if (!isDefined(draft.chainId)) {
          draft.chainId = isDefined(expectedChainId) ? expectedChainId : this.conflux.networkId;
        }
        assertTxChainId(draft, expectedChainId);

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
        } else if (!hasGasPrice && this.conflux.defaultGasPrice === undefined) {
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
          if (this.conflux.defaultGasPrice !== undefined) {
            draft.gasPrice = this.conflux.defaultGasPrice;
          } else {
            // eslint-disable-next-line no-await-in-loop
            draft.gasPrice = await getGasPrice();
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
  }

  async _prepareGasAndStorage() {
    // eslint-disable-next-line no-plusplus
    for (let i = 0; i < this.requests.length; i++) {
      const req = this.requests[i];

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
          } = await this.conflux.cfx.estimateGasAndCollateral(estimateTx);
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

  _markNonceUsed(from, nonce) {
    from = format.address(from, this.conflux.networkId);
    nonce = format.bigUInt(nonce);

    if (!this.accountUsedNonces[from]) {
      this.accountUsedNonces[from] = {};
    }
    this.accountUsedNonces[from][nonce] = true;
  }

  _isNonceUsed(from, nonce) {
    from = format.address(from, this.conflux.networkId);
    nonce = format.bigUInt(nonce);

    return this.accountUsedNonces[from] && this.accountUsedNonces[from][nonce];
  }

  async _getNextNonce(from) {
    from = format.address(from, this.conflux.networkId);
    let _nonce = this.accountNextNonces[from];
    if (_nonce === undefined) {
      _nonce = await this.conflux.advanced.getNextUsableNonce(from);
    }
    //
    while (this.accountUsedNonces[from] && this.accountUsedNonces[from][_nonce]) {
      _nonce += BigInt(1);
    }

    this.accountNextNonces[from] = _nonce + BigInt(1); // update next nonce

    return _nonce;
  }
}

module.exports = BatchRequester;
