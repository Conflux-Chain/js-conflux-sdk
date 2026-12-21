const RPCError = require('../provider/RPCError');
const Transaction = require('../Transaction');
const CONST = require('../CONST');
const format = require('../util/format');
const {
  isDefined,
  normalizeTxType,
  validateFeeFields,
  populateEip1559Fees,
} = require('./txFee');

const SEND_TX_METHOD = 'cfx_sendTransaction';
const SEND_RAW_TX_METHOD = 'cfx_sendRawTransaction';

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

      if (
        req.method === SEND_TX_METHOD
        && req.params[0]
        && req.params[0].from
        && this.conflux.wallet.has(req.params[0].from)
      ) {
        // sign transaction
        const from = req.params[0].from;
        const account = await this.conflux.wallet.get(`${from}`);
        const signedTx = await account.signTransaction(req.params[0]);
        // change method to cfx_sendRawTransaction
        req.method = SEND_RAW_TX_METHOD;
        req.params = [signedTx.serialize()];
      }

      _requests[i] = req;
    }

    // decode response
    const results = await this.conflux.provider.batch(_requests);
    return results.map((data, i) => {
      if (data instanceof RPCError) { // If is error direct return
        return data;
      }
      return this.decoders[i](data);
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
    let commonEpochHeight;
    let commonGasPrice;
    let commonMaxPriorityFeePerGas;
    const baseFeeByEpoch = new Map();

    const getEpochHeight = async () => {
      if (commonEpochHeight === undefined) {
        commonEpochHeight = await this.conflux.cfx.epochNumber();
      }
      return commonEpochHeight;
    };

    const getGasPrice = async () => {
      if (commonGasPrice === undefined) {
        commonGasPrice = await this.conflux.cfx.gasPrice();
      }
      return commonGasPrice;
    };

    const getMaxPriorityFeePerGas = async () => {
      if (commonMaxPriorityFeePerGas === undefined) {
        commonMaxPriorityFeePerGas = await this.conflux.cfx.maxPriorityFeePerGas();
      }
      return commonMaxPriorityFeePerGas;
    };

    const getBaseFeePerGas = async epochHeight => {
      const key = String(epochHeight);
      if (!baseFeeByEpoch.has(key)) {
        const block = await this.conflux.cfx.getBlockByEpochNumber(epochHeight, false);
        baseFeeByEpoch.set(key, block ? block.baseFeePerGas : undefined);
      }
      return baseFeeByEpoch.get(key);
    };

    // eslint-disable-next-line no-plusplus
    for (let i = 0; i < this.requests.length; i++) {
      const req = this.requests[i];

      if (req.method === SEND_TX_METHOD && req.params[0]) {
        const tx = req.params[0];

        if (!tx.chainId) {
          tx.chainId = this.conflux.networkId;
        }

        if (!isDefined(tx.epochHeight)) {
          tx.epochHeight = await getEpochHeight();
        }

        normalizeTxType(tx);
        const { hasGasPrice, hasMaxFee, hasMaxPriority } = validateFeeFields(tx);

        const isEip1559 = tx.type === CONST.TRANSACTION_TYPE_EIP1559
          || (!isDefined(tx.type) && (hasMaxFee || hasMaxPriority));

        if (isEip1559) {
          if (hasGasPrice) {
            throw new Error('`gasPrice` should not be set for EIP-1559 transaction');
          }
          if (tx.gasPrice === null) {
            tx.gasPrice = undefined;
          }
          tx.type = CONST.TRANSACTION_TYPE_EIP1559;
          await populateEip1559Fees(tx, {
            getMaxPriorityFeePerGas,
            getBaseFeePerGas: () => getBaseFeePerGas(tx.epochHeight),
          });
        } else if (!isDefined(tx.gasPrice)) {
          tx.gasPrice = await getGasPrice();
        }
      }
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

  async _getTxCommonInfo() {
    const epochHeight = await this.conflux.cfx.epochNumber();
    const gasPrice = await this.conflux.cfx.gasPrice();
    return {
      epochHeight,
      gasPrice,
      chainId: this.conflux.networkId,
    };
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
