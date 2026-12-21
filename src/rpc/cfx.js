const RPCMethodFactory = require('./index');
const format = require('../util/format');
const cfxFormat = require('./types/formatter');
const addressUtil = require('../util/address');
const CONST = require('../CONST');
const { decodeCfxAddress, ADDRESS_TYPES } = require('../util/address');
const PendingTransaction = require('../subscribe/PendingTransaction');
const {
  TX_FIELDS,
  assertTxChainId,
  assertTxNetworkId,
  hasTxNetworkPrefix,
  markRequestNetworkVerified,
  needsNetworkToFormat,
  getCheckedStatus,
  snapshotTxOptions,
} = require('./txNetwork');
const { AccessList } = require('../primitives/AccessList');
const Contract = require('../contract');
const RPCTypes = require('./types/index');
const {
  isDefined,
  normalizeTxType,
  validateFeeFields,
  populateEip1559Fees,
} = require('./txFee');

/**
 * @typedef { import('../Transaction').TransactionMeta } TransactionMeta
 */
class CFX extends RPCMethodFactory {
  constructor(conflux) {
    super(conflux);
    this.conflux = conflux;
    this._formatAddress = conflux._formatAddress.bind(conflux);
    // add RPC methods
    super.addMethods(this.methods());
    // decorate methods;
    this.sendRawTransaction = this._decoratePendingTransaction(this.sendRawTransaction);
    this.sendTransaction = this._decoratePendingTransaction(this.sendTransaction);
    this.call = this._addRequestBuilderToCall();
    this.estimateGasAndCollateral = this._addRequestBuilderToEstimate();
  }

  methods() {
    const formatAddressWithNetworkId = this._formatAddress;
    return [
      {
        method: 'cfx_clientVersion',
      },
      {
        method: 'cfx_getSupplyInfo',
        requestFormatters: [
          format.epochNumberOrUndefined,
        ],
        responseFormatter: cfxFormat.supplyInfo,
      },
      {
        method: 'cfx_getStatus',
        responseFormatter: cfxFormat.status,
      },
      {
        method: 'cfx_gasPrice',
        alias: 'getGasPrice',
        responseFormatter: format.bigUInt,
      },
      {
        method: 'cfx_maxPriorityFeePerGas',
        responseFormatter: format.bigUInt,
      },
      {
        method: 'cfx_getFeeBurnt',
        requestFormatters: [
          format.epochNumberOrUndefined,
        ],
        responseFormatter: format.bigUInt,
      },
      {
        method: 'cfx_feeHistory',
        requestFormatters: [
          format.bigUIntHex,
          format.epochNumber,
          format.any, // f64 array
        ],
        responseFormatter: cfxFormat.feeHistory,
      },
      {
        method: 'cfx_getInterestRate',
        requestFormatters: [
          format.epochNumberOrUndefined,
        ],
        responseFormatter: format.bigUInt,
      },
      {
        method: 'cfx_getAccumulateInterestRate',
        requestFormatters: [
          format.epochNumberOrUndefined,
        ],
        responseFormatter: format.bigUInt,
      },
      {
        method: 'cfx_getAccount',
        requestFormatters: [
          formatAddressWithNetworkId,
          format.epochNumberOrUndefined,
        ],
        responseFormatter: data => new RPCTypes.Account(data),
      },
      {
        method: 'cfx_getBalance',
        requestFormatters: [
          formatAddressWithNetworkId,
          format.epochNumberOrBlockHash,
        ],
        responseFormatter: format.bigUInt,
      },
      {
        method: 'cfx_getStakingBalance',
        requestFormatters: [
          formatAddressWithNetworkId,
          format.epochNumberOrUndefined,
        ],
        responseFormatter: format.bigUInt,
      },
      {
        method: 'cfx_getNextNonce',
        requestFormatters: [
          formatAddressWithNetworkId,
          format.epochNumberOrBlockHash,
        ],
        responseFormatter: format.bigUInt,
      },
      {
        method: 'cfx_getAdmin',
        requestFormatters: [
          formatAddressWithNetworkId,
          format.epochNumberOrUndefined,
        ],
      },
      {
        method: 'cfx_getVoteList',
        requestFormatters: [
          formatAddressWithNetworkId,
          format.epochNumberOrUndefined,
        ],
        responseFormatter: cfxFormat.voteList,
      },
      {
        method: 'cfx_getDepositList',
        requestFormatters: [
          formatAddressWithNetworkId,
          format.epochNumberOrUndefined,
        ],
        responseFormatter: cfxFormat.depositList,
      },
      {
        method: 'cfx_epochNumber',
        alias: 'getEpochNumber',
        requestFormatters: [
          format.epochNumberOrUndefined,
        ],
        responseFormatter: format.uInt,
      },
      {
        method: 'cfx_getBlockByEpochNumber',
        requestFormatters: [
          format.epochNumber,
          format.boolean, // TODO default false
        ],
        responseFormatter: cfxFormat.block.$or(null),
      },
      {
        method: 'cfx_getBlockByBlockNumber',
        requestFormatters: [
          format.bigUIntHex,
          format.boolean,
        ],
        responseFormatter: cfxFormat.block.$or(null),
      },
      {
        method: 'cfx_getBlocksByEpoch',
        alias: 'getBlocksByEpochNumber',
        requestFormatters: [
          format.epochNumber,
        ],
      },
      {
        method: 'cfx_getBlockRewardInfo',
        requestFormatters: [
          format.epochNumber,
        ],
        responseFormatter: cfxFormat.rewardInfo,
      },
      {
        method: 'cfx_getBestBlockHash',
      },
      {
        method: 'cfx_getBlockByHash',
        requestFormatters: [
          format.blockHash,
          format.boolean,
        ],
        responseFormatter: cfxFormat.block.$or(null),
      },
      {
        method: 'cfx_getBlockByHashWithPivotAssumption',
        requestFormatters: [
          format.blockHash,
          format.blockHash,
          format.epochNumber,
        ],
        responseFormatter: cfxFormat.block,
      },
      {
        method: 'cfx_getConfirmationRiskByHash',
        requestFormatters: [
          format.blockHash,
        ],
        responseFormatter: format.fixed64.$or(null),
      },
      {
        method: 'cfx_getTransactionByHash',
        requestFormatters: [
          format.transactionHash,
        ],
        responseFormatter: cfxFormat.transaction.$or(null),
      },
      {
        method: 'cfx_getTransactionReceipt',
        requestFormatters: [
          format.transactionHash,
        ],
        responseFormatter: cfxFormat.receipt.$or(null),
      },
      {
        method: 'cfx_sendRawTransaction',
        requestFormatters: [
          format.hex,
        ],
      },
      {
        method: 'cfx_getCode',
        requestFormatters: [
          formatAddressWithNetworkId,
          format.epochNumberOrBlockHash,
        ],
        responseFormatter: format.any,
      },
      {
        method: 'cfx_getStorageAt',
        requestFormatters: [
          formatAddressWithNetworkId,
          format.hex64,
          format.epochNumberOrBlockHash,
        ],
      },
      {
        method: 'cfx_getStorageRoot',
        requestFormatters: [
          formatAddressWithNetworkId,
          format.epochNumberOrUndefined,
        ],
      },
      {
        method: 'cfx_getSponsorInfo',
        requestFormatters: [
          formatAddressWithNetworkId,
          format.epochNumberOrUndefined,
        ],
        responseFormatter: cfxFormat.sponsorInfo,
      },
      {
        method: 'cfx_getAccountPendingInfo',
        requestFormatters: [
          formatAddressWithNetworkId,
        ],
        responseFormatter: cfxFormat.accountPendingInfo,
      },
      {
        method: 'cfx_getAccountPendingTransactions',
        requestFormatters: [
          formatAddressWithNetworkId,
          format.bigUIntHex.$or(undefined),
          format.bigUIntHex.$or(undefined),
        ],
        responseFormatter: cfxFormat.accountPendingTransactions,
      },
      {
        method: 'cfx_getCollateralForStorage',
        requestFormatters: [
          formatAddressWithNetworkId,
          format.epochNumberOrUndefined,
        ],
        responseFormatter: format.bigUInt,
      },
      {
        method: 'cfx_checkBalanceAgainstTransaction',
        requestFormatters: [
          formatAddressWithNetworkId,
          formatAddressWithNetworkId,
          format.bigUIntHex,
          format.bigUIntHex,
          format.bigUIntHex,
          format.epochNumberOrUndefined,
        ],
        responseFormatter: format.any,
      },
      /* {
        method: 'cfx_call',
        requestFormatters: [
          this.conflux._formatCallTx,
          format.epochNumberOrUndefined,
        ],
        responseFormatter: format.any, // TODO catch exception and decode error
      },
      {
        method: 'cfx_estimateGasAndCollateral',
        requestFormatters: [
          this.conflux._formatCallTx,
          format.epochNumberOrUndefined,
        ],
        responseFormatter: cfxFormat.estimate,
      }, */
      {
        method: 'cfx_getLogs',
        beforeHook(options) {
          if (options.blockHashes !== undefined && (options.fromEpoch !== undefined || options.toEpoch !== undefined)) {
            throw new Error('OverrideError, do not use `blockHashes` with `fromEpoch` or `toEpoch`, cause only `blockHashes` will take effect');
          }
        },
        requestFormatters: [
          this.conflux._formatGetLogs.bind(this.conflux),
        ],
        responseFormatter: cfxFormat.logs,
      },
      {
        method: 'cfx_getPoSEconomics',
        requestFormatters: [
          format.epochNumberOrUndefined,
        ],
        responseFormatter: cfxFormat.posEconomics,
      },
      {
        method: 'cfx_getParamsFromVote',
        requestFormatters: [
          format.epochNumberOrUndefined,
        ],
        responseFormatter: cfxFormat.voteParamsInfo,
      },
      {
        method: 'cfx_getCollateralInfo',
        requestFormatters: [
          format.epochNumberOrUndefined,
        ],
        responseFormatter: cfxFormat.collateralInfo,
      },
      {
        method: 'cfx_newFilter',
        requestFormatters: [
          format.getLogs,
        ],
      },
      {
        method: 'cfx_newBlockFilter',
      },
      {
        method: 'cfx_newPendingTransactionFilter',
      },
      {
        method: 'cfx_getFilterChanges',
        requestFormatters: [
          format.hex32,
        ],
        responseFormatter: cfxFormat.logs.$or(format([format.hex64])),
      },
      {
        method: 'cfx_getFilterLogs',
        requestFormatters: [
          format.hex32,
        ],
        responseFormatter: cfxFormat.logs,
      },
      {
        method: 'cfx_uninstallFilter',
        requestFormatters: [
          format.hex32,
        ],
      },
      {
        method: 'cfx_getEpochReceipts',
        debug: true,
        requestFormatters: [
          format.epochNumberOrBlockHash,
          format.boolean.$or(undefined),
        ],
        responseFormatter: cfxFormat.epochReceipts,
      },
      {
        method: 'debug_getTransactionsByEpoch',
        debug: true,
        requestFormatters: [
          format.bigUIntHex,
        ],
        responseFormatter: format([format.wrapTransaction]),
      },
      {
        method: 'debug_getTransactionsByBlock',
        debug: true,
        requestFormatters: [
          format.blockHash,
        ],
        responseFormatter: format([format.wrapTransaction]),
      },
      {
        method: 'debug_getEpochReceiptProofByTransaction',
        debug: true,
        requestFormatters: [
          format.transactionHash,
        ],
      },
    ];
  }

  _decoratePendingTransaction(func) {
    const cfx = this;
    return function (...args) {
      return new PendingTransaction(cfx, func.bind(this), args);
    };
  }

  /**
   * Build a request descriptor for `cfx_call` or `cfx_estimateGasAndCollateral` whose addresses
   * are formatted when the batch executes, because the RPC network is maybe unknown until then.
   * The snapshot of the options is used for both validation and formatting.
   *
   * @private
   */
  _deferredCallRequest(method, options, epochNumber, decoder) {
    // an independent snapshot, so caller's mutations after building can not change the request
    const tx = snapshotTxOptions(options);
    // build a new, wire-ready request for the network, without modifying the descriptor
    const buildRequest = networkId => ({
      method,
      params: [
        this.conflux._formatCallTx(tx, networkId),
        epochNumber,
      ],
    });
    const result = { decoder };
    const needsNetwork = !isDefined(this.conflux.networkId)
      && Boolean(tx)
      && (hasTxNetworkPrefix(tx) || needsNetworkToFormat(this.conflux, tx));
    if (!needsNetwork) {
      const request = buildRequest(this.conflux.networkId);
      const hasArgNetIds = tx && Array.isArray(tx._argNetworkIds) && tx._argNetworkIds.length > 0;
      // in hex mode (or when calldata contains base32 address args), formatted params lose network prefixes,
      // so keep a copy-safe network constraint
      if ((this.conflux.useHexAddressInParameter && hasTxNetworkPrefix(tx)) || hasArgNetIds) {
        request._expectedNetworkId = this.conflux.networkId;
      }
      // keep an independent copy of the original addresses, so mutating it can not affect buildRequest
      Object.defineProperty(request, 'txAddresses', { value: snapshotTxOptions(tx) });
      result.request = request;
      return result;
    }

    // The RPC network is unknown, so the addresses can only be formatted after the batch has resolved it.
    // Non-address fields and Buffer addresses are normalized to JSON-safe RPC strings while preserving
    // base32 prefixes (and encoded argument network constraints) for later validation.
    // `_deferredFormat` is enumerable so the readiness check survives object spread and JSON round-trips.
    // The raw snapshot `tx` stays private to `buildRequest`; validation receives a separate copy.
    const deferredTx = cfxFormat.deferredCallTx(tx);
    if (Array.isArray(tx._argNetworkIds) && tx._argNetworkIds.length > 0) {
      deferredTx._argNetworkIds = [...tx._argNetworkIds];
    }
    const request = {
      method,
      params: [
        deferredTx,
        epochNumber,
      ],
      _deferredFormat: true,
    };
    Object.defineProperty(request, 'deferredFormat', {
      value: {
        txAddresses: snapshotTxOptions(tx),
        format: buildRequest,
      },
    });
    result.request = request;
    return result;
  }

  _addRequestBuilderToCall() {
    const self = this;

    async function wrapper(options, epochNumber) {
      return self._call(options, epochNumber);
    }

    wrapper.request = function (options, epochNumber) {
      return self._deferredCallRequest('cfx_call', options, format.epochNumberOrBlockHash(epochNumber));
    };

    return wrapper;
  }

  _addRequestBuilderToEstimate() {
    const self = this;

    async function wrapper(options, epochNumber) {
      return self._estimateGasAndCollateral(options, epochNumber);
    }

    wrapper.request = function (options, epochNumber) {
      return self._deferredCallRequest('cfx_estimateGasAndCollateral', options, format.epochNumber.$or(undefined)(epochNumber), cfxFormat.estimate);
    };

    return wrapper;
  }

  /**
   * Auto populate transaction info (chainId, epochNumber, nonce, gas, gasPrice, storageLimit)
   *
   * @param {TransactionMeta} options transaction info
   * @returns {Promise<TransactionMeta>} Polulated complete transaction
   */
  async populateTransaction(options) {
    return this._populateTransaction(options);
  }

  /**
   * @private
   */
  async _populateTransaction(options, { checkRpcNetwork = false, mutate = true, returnNetworkId = false } = {}) {
    const {
      defaultGasPrice,
      networkId,
    } = this.conflux;

    // Populate an independent snapshot so caller mutations during async RPC reads
    // can not alter validated fields or leave caller options partially mutated on failure.
    const tx = snapshotTxOptions(options);
    const initialTxKeys = new Set(tx ? Object.keys(tx) : []);
    const hadAccessListWrapper = Boolean(options && options.accessList instanceof AccessList);

    // the addresses passed in, because the network prefix can be removed when they are formatted
    const { from, to, accessList, _argNetworkIds } = tx;
    const addresses = { from, to, accessList, _argNetworkIds };

    // Values read from the RPC belong to its network, which can be different from the chainId passed in.
    // So if networkId is not configured, get it from the RPC and check the addresses before the first read.
    let resolvedNetworkId = networkId;
    const needDefaultChainId = !isDefined(networkId) && tx.chainId === undefined;
    let statusPromise;
    const getStatus = () => {
      if (!statusPromise) {
        statusPromise = getCheckedStatus(this.conflux, [addresses], { requireChainId: needDefaultChainId }).then(status => {
          if (!isDefined(resolvedNetworkId)) {
            resolvedNetworkId = status.networkId;
          }
          if (!this.conflux.useHexAddressInParameter && isDefined(resolvedNetworkId) && isDefined(tx.chainId)) {
            assertTxChainId({ from: this._formatAddress(from, resolvedNetworkId) }, tx.chainId);
          }
          return status;
        });
      }
      return statusPromise;
    };
    // The RPC network is needed when there are prefixed addresses to validate,
    // or when a read has to format a hex `from` into a base32 address for the RPC.
    const needStatus = !isDefined(networkId) && (hasTxNetworkPrefix(addresses) || needsNetworkToFormat(this.conflux, addresses));
    const readRPC = async read => {
      if (needStatus) {
        await getStatus();
      }
      return read();
    };

    assertTxNetworkId(addresses, networkId);
    // Validate the sender format up front (deferring only network-dependent conversion when networkId is unset)
    // so an invalid sender fails before any RPC reads or option mutations.
    const preformattedFrom = isDefined(networkId) ? this._formatAddress(from, networkId) : undefined;
    if (!isDefined(networkId) && !hasTxNetworkPrefix({ from })) {
      format.hexAddress(from);
    }

    if (tx.chainId === undefined) {
      tx.chainId = isDefined(networkId) ? networkId : (await getStatus()).chainId;
    }

    assertTxChainId(addresses, tx.chainId);
    if (isDefined(networkId)) {
      assertTxChainId({ from: preformattedFrom }, tx.chainId);
    }

    if (tx.nonce === undefined) {
      tx.nonce = await readRPC(() => this.conflux.advanced.getNextUsableNonce(this._formatAddress(from, resolvedNetworkId)));
    }

    if (tx.epochHeight === undefined) {
      tx.epochHeight = await readRPC(() => this.epochNumber());
    }

    normalizeTxType(tx);
    const { hasMaxFee, hasMaxPriority } = validateFeeFields(tx);

    // auto detect transaction type
    let baseFeePerGas;
    let hasFetchedBaseFee = false;
    const getBaseFeePerGas = async () => {
      if (!hasFetchedBaseFee) {
        const block = await readRPC(() => this.getBlockByEpochNumber(tx.epochHeight, false));
        if (!block) {
          throw new Error(`Block not found for epoch ${tx.epochHeight}`);
        }
        baseFeePerGas = block.baseFeePerGas;
        hasFetchedBaseFee = true;
      }
      return baseFeePerGas;
    };

    if (!isDefined(tx.type)) {
      if (hasMaxFee || hasMaxPriority) {
        tx.type = CONST.TRANSACTION_TYPE_EIP1559;
      } else {
        const detectedBaseFee = await getBaseFeePerGas();
        const pre1559Type = tx.accessList ? CONST.TRANSACTION_TYPE_EIP2930 : CONST.TRANSACTION_TYPE_LEGACY;
        tx.type = isDefined(detectedBaseFee) ? CONST.TRANSACTION_TYPE_EIP1559 : pre1559Type;
      }
    }

    if (tx.gas === undefined || tx.storageLimit === undefined) {
      let gas;
      let storageLimit;

      const isToUser = tx.to && addressUtil.isValidCfxAddress(tx.to) && decodeCfxAddress(tx.to).type === ADDRESS_TYPES.USER;
      if (isToUser && !tx.data && !tx.accessList) {
        gas = CONST.TRANSACTION_GAS;
        storageLimit = CONST.TRANSACTION_STORAGE_LIMIT;
      } else {
        const { gasUsed, storageCollateralized } = await readRPC(() => {
          const estimateTx = snapshotTxOptions(tx);
          estimateTx.from = this._formatAddress(from, resolvedNetworkId);
          return isDefined(resolvedNetworkId) && !isDefined(networkId)
            ? this._estimateGasAndCollateral(estimateTx, undefined, resolvedNetworkId)
            : this.estimateGasAndCollateral(estimateTx);
        });
        gas = gasUsed;
        storageLimit = storageCollateralized;
      }

      if (tx.gas === undefined) {
        tx.gas = gas;
      }

      if (tx.storageLimit === undefined) {
        tx.storageLimit = storageLimit;
      }
    }

    // auto fill gasPrice
    if (tx.type === CONST.TRANSACTION_TYPE_LEGACY || tx.type === CONST.TRANSACTION_TYPE_EIP2930) {
      if (!isDefined(tx.gasPrice)) {
        if (defaultGasPrice === undefined) {
          const gasPrice = await readRPC(() => this.gasPrice());
          tx.gasPrice = Number(gasPrice) === 0 ? CONST.MIN_GAS_PRICE : gasPrice;
        } else {
          tx.gasPrice = defaultGasPrice;
        }
      }
      delete tx.maxFeePerGas;
      delete tx.maxPriorityFeePerGas;
    }
    // auto fill maxPriorityFeePerGas and maxFeePerGas
    if (tx.type === CONST.TRANSACTION_TYPE_EIP1559) {
      if (isDefined(tx.gasPrice)) {
        const fee = format.bigUInt(tx.gasPrice);
        tx.maxFeePerGas = fee;
        tx.maxPriorityFeePerGas = fee;
        delete tx.gasPrice;
      } else if (tx.gasPrice === null) {
        delete tx.gasPrice;
      }

      await populateEip1559Fees(tx, {
        getMaxPriorityFeePerGas: () => readRPC(() => this.maxPriorityFeePerGas()),
        getBaseFeePerGas,
      });
    }

    if (needStatus && !statusPromise) {
      if (checkRpcNetwork) {
        await getStatus();
      } else { // nothing is read from the RPC, so its network is unknown
        assertTxNetworkId(addresses, tx.chainId);
        resolvedNetworkId = tx.chainId;
      }
    }
    tx.from = isDefined(networkId) ? preformattedFrom : this._formatAddress(from, resolvedNetworkId);

    if (checkRpcNetwork) {
      const live = this.conflux.networkId;
      if (isDefined(resolvedNetworkId) && isDefined(live) && Number(live) !== Number(resolvedNetworkId)) {
        throw new Error('Conflux networkId changed while transaction was being prepared');
      }
      if (isDefined(networkId) && (!isDefined(live) || Number(live) !== Number(networkId))) {
        throw new Error('Conflux networkId changed while transaction was being prepared');
      }
    }

    if (hadAccessListWrapper && tx.accessList) {
      tx.accessList = new AccessList(tx.accessList);
    }

    if (mutate && options && typeof options === 'object') {
      // If caller added a new transaction field (e.g. `to` on a contract creation) while RPC reads
      // were pending, return the independent validated snapshot instead of the diverged caller object.
      const hasAddedTxField = TX_FIELDS.some(
        field => !initialTxKeys.has(field) && !(field in tx) && (field in options) && options[field] !== undefined,
      );
      if (hasAddedTxField) {
        return returnNetworkId ? { tx, networkId: resolvedNetworkId } : tx;
      }

      ['type', 'gasPrice', 'maxFeePerGas', 'maxPriorityFeePerGas'].forEach(field => {
        if (!(field in tx) && Object.prototype.hasOwnProperty.call(options, field)) {
          delete options[field];
        }
      });
      let copiedAll = true;
      Object.keys(tx).forEach(key => {
        let writable = true;
        let cur = options;
        while (cur) {
          const desc = Object.getOwnPropertyDescriptor(cur, key);
          if (desc) {
            writable = Boolean(desc.writable || desc.set);
            break;
          }
          cur = Object.getPrototypeOf(cur);
        }
        if (writable) {
          options[key] = tx[key];
        } else if (options[key] !== tx[key]) {
          copiedAll = false;
        }
      });
      const result = copiedAll ? options : tx;
      return returnNetworkId ? { tx: result, networkId: resolvedNetworkId } : result;
    }
    return returnNetworkId ? { tx, networkId: resolvedNetworkId } : tx;
  }

  /**
   * Auto populate transaction and sign it with `from` 's privateKey in wallet
   *
   * @param {TransactionMeta} options transaction info
   * @returns {Promise<string>} Hex encoded raw transaction
   */
  async populateAndSignTransaction(options) {
    return this._populateAndSignTransaction(options);
  }

  /**
   * @private
   */
  async _populateAndSignTransaction(options, { checkRpcNetwork = false } = {}) {
    const initialNetworkId = this.conflux.networkId;
    const { tx, networkId: resolvedNetworkId } = await this._populateTransaction(options, {
      checkRpcNetwork,
      mutate: false,
      returnNetworkId: true,
    });
    const account = await this.conflux.wallet.get(`${tx.from}`);
    const signedTx = await account.signTransaction(tx);
    if (checkRpcNetwork) {
      const live = this.conflux.networkId;
      if (isDefined(resolvedNetworkId) && isDefined(live) && Number(live) !== Number(resolvedNetworkId)) {
        throw new Error('Conflux networkId changed while transaction was being signed');
      }
      if (isDefined(initialNetworkId) && (!isDefined(live) || Number(live) !== Number(initialNetworkId))) {
        throw new Error('Conflux networkId changed while transaction was being signed');
      }
    }
    return signedTx.serialize();
  }

  /**
   * Prepare an internal transaction RPC request: snapshot options if discovery is needed,
   * resolve/validate the RPC network, format params, and mark the request as pre-verified.
   * Returns synchronously when the network is already known so callers preserve dispatch timing.
   * @private
   */
  _prepareRpcTxRequest(method, options, extraParams = [], resolvedNetworkId = undefined, { validateChainId = false } = {}) {
    const build = (tx, networkId) => {
      const formattedTx = this.conflux._formatCallTx(tx, networkId);
      if (validateChainId && tx && isDefined(tx.chainId)) {
        assertTxChainId(tx, tx.chainId);
      }

      const req = {
        method,
        params: [formattedTx, ...extraParams],
      };
      markRequestNetworkVerified(req, networkId);
      return req;
    };

    const networkId = isDefined(this.conflux.networkId) ? this.conflux.networkId : resolvedNetworkId;
    if (options && (hasTxNetworkPrefix(options) || needsNetworkToFormat(this.conflux, options))) {
      if (isDefined(networkId)) {
        if (!isDefined(this.conflux.networkId)) {
          assertTxNetworkId(options, networkId);
        }
        return build(options, networkId);
      }
      const tx = snapshotTxOptions(options);
      return getCheckedStatus(this.conflux, [tx]).then(status => build(tx, status.networkId));
    }
    return build(options, networkId);
  }

  /**
   * Auto populate transaction
   * if from's privateKey is in wallet, directly sign and encode it then send the rawTransaction with `cfx_sendRawTransaction` method
   * if not, sent the transaction with `cfx_sendTransaction` method
   *
   * @param {TransactionMeta} options transaction info
   * @param {string} [password] Optional password to unlock account in fullnode
   * @return {Promise<string>} Transaction hash
   */
  async sendTransaction(options, ...extra) {
    return this._sendTransaction(options, ...extra);
  }

  /**
   * @private
   */
  async _sendTransaction(options, ...extra) {
    if (this.conflux.wallet.has(`${options.from}`)) {
      const rawTx = await this._populateAndSignTransaction(options, { checkRpcNetwork: true });
      return this.sendRawTransaction(rawTx);
    }

    const prepared = this._prepareRpcTxRequest('cfx_sendTransaction', options, extra, undefined, { validateChainId: true });
    const req = typeof prepared.then === 'function' ? await prepared : prepared;
    return this.conflux.request(req);
  }

  /**
   * Get epoch's receipt through pivot block's hash
   *
   * @param {string} pivotBlockHash Hash of pivot block
   * @returns {Promise<Array>} All receipts of one epoch
   */
  async getEpochReceiptsByPivotBlockHash(pivotBlockHash, ...extra) {
    const result = await this.conflux.request({
      method: 'cfx_getEpochReceipts',
      params: [
        {
          blockHash: pivotBlockHash,
          requirePivot: true,
        },
        ...extra,
      ],
    });
    return cfxFormat.epochReceipts(result);
  }

  /**
   * Virtually call a contract, return the output data.
   *
   * @param {TransactionMeta} options - See [Transaction](#Transaction.js/Transaction/**constructor**)
   * @param {string|number} [epochNumber='latest_state'] - See [format.epochNumber](#util/format.js/format/(static)epochNumber)
   * @return {Promise<string>} The output data.
   */
  async _call(options, epochNumber) {
    try {
      const epoch = Buffer.isBuffer(epochNumber) ? Buffer.from(epochNumber) : epochNumber;
      if (options) {
        addressUtil.assertNetworkId(options.to, this.conflux.networkId, '`to` address\'s networkId does not match current RPC\'s networkId');
      }
      const prepared = this._prepareRpcTxRequest('cfx_call', options);
      const req = typeof prepared.then === 'function' ? await prepared : prepared;
      req.params.push(format.epochNumber.$or(undefined)(epoch));
      return await this.conflux.request(req);
    } catch (e) {
      throw Contract.decodeError(e);
    }
  }

  /**
   * Virtually call a contract, return the estimate gas used and storage collateralized.
   *
   * @param {TransactionMeta} options - See [Transaction](#Transaction.js/Transaction/**constructor**)
   * @param {string|number} [epochNumber='latest_state'] - See [format.epochNumber](#util/format.js/format/(static)epochNumber)
   * @return {Promise<import('./types/formatter').EstimateResult>} A estimate result object:
   * - `BigInt` gasUsed: The gas used.
   * - `BigInt` gasLimit: The gas limit.
   * - `BigInt` storageCollateralized: The storage collateralized in Byte.
   */
  async _estimateGasAndCollateral(options, epochNumber, resolvedNetworkId) {
    try {
      const epoch = Buffer.isBuffer(epochNumber) ? Buffer.from(epochNumber) : epochNumber;
      const prepared = this._prepareRpcTxRequest('cfx_estimateGasAndCollateral', options, [], resolvedNetworkId);
      const req = typeof prepared.then === 'function' ? await prepared : prepared;
      req.params.push(format.epochNumber.$or(undefined)(epoch));
      const result = await this.conflux.request(req);
      return cfxFormat.estimate(result);
    } catch (e) {
      throw Contract.decodeError(e);
    }
  }
}

module.exports = CFX;
