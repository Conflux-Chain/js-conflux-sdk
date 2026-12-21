const Transaction = require('../../Transaction');

/**
 * @typedef { import('../../Transaction').TransactionMeta } TransactionMeta
 */

class MethodTransaction extends Transaction {
  constructor(options, method, argNetworkIds = []) {
    super(options);
    Reflect.defineProperty(this, 'method', { value: method }); // XXX: use defineProperty to avoid from JSON.stringify
    if (argNetworkIds.length > 0) {
      Reflect.defineProperty(this, '_argNetworkIds', { value: [...argNetworkIds] });
    }
  }

  /**
   * Merge caller transaction options while preserving non-enumerable argument network constraints.
   * @private
   */
  _mergeOptions(options) {
    const merged = { ...this, ...options };
    if (this._argNetworkIds && this._argNetworkIds.length > 0) {
      Reflect.defineProperty(merged, '_argNetworkIds', { value: [...this._argNetworkIds] });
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
