const Transaction = require('../../Transaction');
const format = require('../../util/format');
const { snapshotTxOptions } = require('../../rpc/txNetwork');

/**
 * @typedef { import('../../Transaction').TransactionMeta } TransactionMeta
 */

class MethodTransaction extends Transaction {
  constructor(options, method, argNetworkIds = []) {
    super(argNetworkIds.length > 0 ? { ...options, _argNetworkIds: argNetworkIds } : options);
    Reflect.defineProperty(this, 'method', { value: method }); // XXX: use defineProperty to avoid from JSON.stringify
  }

  /**
   * Merge caller transaction options while preserving or updating argument network constraints.
   * @private
   */
  _mergeOptions(options) {
    const opts = snapshotTxOptions(options);
    const merged = { ...this, ...opts };
    let dataChanged = false;
    if (opts && 'data' in opts) {
      if (opts.data === undefined || opts.data === null || this.data === undefined || this.data === null) {
        dataChanged = opts.data !== this.data;
      } else {
        try {
          dataChanged = format.hex(opts.data) !== format.hex(this.data);
        } catch (e) {
          dataChanged = true;
        }
      }
    }
    if (dataChanged) {
      if (Array.isArray(opts._argNetworkIds) && opts._argNetworkIds.length > 0) {
        merged._argNetworkIds = [...opts._argNetworkIds];
      } else {
        delete merged._argNetworkIds;
      }
    } else {
      const union = new Set();
      if (Array.isArray(this._argNetworkIds)) {
        this._argNetworkIds.forEach(id => union.add(id));
      }
      if (opts && Array.isArray(opts._argNetworkIds)) {
        opts._argNetworkIds.forEach(id => union.add(id));
      }
      if (union.size > 0) {
        merged._argNetworkIds = [...union];
      } else {
        delete merged._argNetworkIds;
      }
    }
    return merged;
  }

  /**
   * Will send a transaction to the smart contract and execute its method.
   * set contract.address as `to`,
   * set contract method encode as `data`.
   *
   * > Note: This can alter the smart contract state.
   *
   * @param {TransactionMeta} options - See [Transaction](Transaction.md#Transaction.js/Transaction/**constructor**)
   * @param {string} [password] - See [conflux.sendTransaction](#Conflux.js/Conflux/sendTransaction)
   * @return {import('../../subscribe/PendingTransaction')} The PendingTransaction object.
   */
  sendTransaction(options, ...extra) {
    return this.method.conflux.cfx.sendTransaction(this._mergeOptions(options), ...extra);
  }

  populateTransaction(options) {
    return this.method.conflux.cfx.populateTransaction(this._mergeOptions(options));
  }

  /**
   * Executes a message call or transaction and returns the amount of the gas used.
   * set contract.address as `to`,
   * set contract method encode as `data`.
   *
   * @param {TransactionMeta} options - See [Transaction](Transaction.md#Transaction.js/Transaction/**constructor**)
   * @param {string|number} epochNumber - See [Conflux.estimateGasAndCollateral](#Conflux.js/estimateGasAndCollateral)
   * @return {Promise<import('../../rpc/types/formatter').EstimateResult>} The gas used and storage occupied for the simulated call/transaction.
   */
  async estimateGasAndCollateral(options, epochNumber) {
    return this.method.conflux.cfx.estimateGasAndCollateral(this._mergeOptions(options), epochNumber);
  }

  /**
   * Executes a message call transaction,
   * set contract.address as `to`,
   * set contract method encode as `data`.
   *
   * > Note: Can not alter the smart contract state.
   *
   * @param {TransactionMeta} options - See [Transaction](Transaction.md#Transaction.js/Transaction/**constructor**)
   * @param {string|number} epochNumber - See [Conflux.call](#Conflux.js/call)
   * @return {Promise<*>} Decoded contact call return.
   */
  async call(options, epochNumber) {
    const networkId = this.method.conflux.networkId;
    const hex = await this.method.conflux.cfx.call(this._mergeOptions(options), epochNumber);
    return this.method.decodeOutputs(hex, { networkId });
  }

  request(options, epochNumber) {
    const methodMeta = this.method.conflux.cfx.call.request(this._mergeOptions(options), epochNumber);
    const decoder = hex => this.method.decodeOutputs(hex);
    decoder._decodeWithNetworkId = (hex, networkId) => this.method.decodeOutputs(hex, { networkId });
    methodMeta.decoder = decoder;
    return methodMeta;
  }

  async then(resolve, reject) {
    try {
      return resolve(await this.call());
    } catch (e) {
      return reject(e);
    }
  }

  async catch(callback) {
    return this.then(v => v, callback);
  }

  async finally(callback) {
    try {
      return await this;
    } finally {
      await callback();
    }
  }
}

module.exports = MethodTransaction;
