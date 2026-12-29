const Big = require('big.js');
const CONST = require('../CONST');
const format = require('../util/format');
const JSBI = require('../util/jsbi');
const {
  isDefined,
  normalizeEip1559GasPrice,
  validateFeeFields,
  populateEip1559Fees,
} = require('./txFee');

const ZERO = JSBI.BigInt(0);
const STORAGE_PRICE_PER_BYTE = JSBI.divide(JSBI.BigInt(1e18), JSBI.BigInt(1024));

class AdvancedRPCUtilities {
  constructor(conflux) {
    this.conflux = conflux;
  }

  /**
   * First try to use txpool_nextNonce method, if failed use cfx_getNextNonce
   *
   * @param {string} address - The address to get nonce
   * @returns {Promise<BigInt>}
   */
  async getNextUsableNonce(address) {
    address = this.conflux._formatAddress(address);
    let nonce;
    try {
      nonce = await this.conflux.txpool.nextNonce(address);
    } catch (e) {
      nonce = await this.conflux.cfx.getNextNonce(address);
    }
    return nonce;
  }

  /**
   * Get PoS interest rate
   *
   * @returns {Promise<string>} PoS interest rate
   */
  async getPoSInterestRate() {
    const RATIO = new Big(0.04);
    const batchRequest = this.conflux.BatchRequest();
    batchRequest.add(this.conflux.cfx.getSupplyInfo.request());
    batchRequest.add(this.conflux.cfx.getPoSEconomics.request());
    batchRequest.add(this.conflux.cfx.getBalance.request(CONST.ZERO_ADDRESS_HEX));
    const [
      { totalCirculating },
      { totalPosStakingTokens },
      balanceOfZeroAddress,
    ] = await batchRequest.execute();
    const bigTotalStaking = new Big(totalCirculating - balanceOfZeroAddress);
    const bigTotalPosStakingTokens = new Big(totalPosStakingTokens);
    const bigRatio = RATIO.div(bigTotalPosStakingTokens.div(bigTotalStaking).sqrt());
    return bigRatio.toString();
  }

  /**
   * A advance method to check whether user's balance is enough to pay one transaction
   *
   * @param {Object} options Transaction info
   * @param {string|number} [epochNumber] Optional epoch number
   * @returns {Promise<Object>} A object indicate whether user's balance is capable to pay the transaction.
   * - `BigInt` gasUsed: The gas used.
   * - `BigInt` gasLimit: The gas limit.
   * - `BigInt` storageCollateralized: The storage collateralized in Byte.
   * - `Boolean` isBalanceEnough: indicate balance is enough for gas and storage fee
   * - `Boolean` isBalanceEnoughForValueAndFee: indicate balance is enough for gas and storage fee plus value
   * - `Boolean` willPayCollateral: false if the transaction is eligible for storage collateral sponsorship, true otherwise
   * - `Boolean` willPayTxFee: false if the transaction is eligible for gas sponsorship, true otherwise
   */
  async estimateGasAndCollateralAdvance(options, epochNumber) {
    let txOptions = options;
    if (options && typeof options === 'object') {
      txOptions = { ...options };
      normalizeEip1559GasPrice(txOptions);
      validateFeeFields(txOptions);
    }
    if (!txOptions || !txOptions.from) {
      throw new Error('Can not check balance without `from`');
    }
    options = this.conflux._formatCallTx(txOptions);
    const normalizedType = isDefined(options.type) ? format.uInt(options.type) : undefined;
    const getBaseFeePerGas = async () => {
      // The transaction's epochHeight does not select the RPC execution state.
      const targetEpoch = isDefined(epochNumber) ? epochNumber : CONST.EPOCH_NUMBER.LATEST_STATE;
      const block = await this.conflux.cfx.getBlockByEpochNumber(targetEpoch, false);
      if (!block) {
        throw new Error(`Block not found for epoch ${targetEpoch}`);
      }
      return block.baseFeePerGas;
    };
    const resolveLegacyGasPrice = async () => {
      if (isDefined(this.conflux.defaultGasPrice)) {
        return this.conflux.defaultGasPrice;
      }
      const rpcGasPrice = await this.conflux.cfx.gasPrice();
      return JSBI.equal(rpcGasPrice, ZERO) ? CONST.MIN_GAS_PRICE : rpcGasPrice;
    };
    const resolveEip1559FeeCap = async getBaseFee => {
      const feeDraft = {};
      if (isDefined(options.maxFeePerGas)) {
        feeDraft.maxFeePerGas = options.maxFeePerGas;
      }
      if (isDefined(options.maxPriorityFeePerGas)) {
        feeDraft.maxPriorityFeePerGas = options.maxPriorityFeePerGas;
      }
      await populateEip1559Fees(feeDraft, {
        getMaxPriorityFeePerGas: () => this.conflux.cfx.maxPriorityFeePerGas(),
        getBaseFeePerGas: getBaseFee,
      });
      return feeDraft;
    };
    const resolveFees = async () => {
      if (isDefined(options.maxFeePerGas) && isDefined(options.maxPriorityFeePerGas)) {
        return {
          price: options.maxFeePerGas,
          patch: {
            type: CONST.TRANSACTION_TYPE_EIP1559,
            maxFeePerGas: options.maxFeePerGas,
            maxPriorityFeePerGas: options.maxPriorityFeePerGas,
          },
        };
      }
      if (
        normalizedType === CONST.TRANSACTION_TYPE_EIP1559
        || isDefined(options.maxFeePerGas)
        || isDefined(options.maxPriorityFeePerGas)
      ) {
        const feeDraft = await resolveEip1559FeeCap(getBaseFeePerGas);
        return {
          price: feeDraft.maxFeePerGas,
          patch: {
            type: CONST.TRANSACTION_TYPE_EIP1559,
            maxFeePerGas: feeDraft.maxFeePerGas,
            maxPriorityFeePerGas: feeDraft.maxPriorityFeePerGas,
          },
        };
      }
      if (isDefined(options.gasPrice)) {
        return {
          price: options.gasPrice,
          patch: { gasPrice: options.gasPrice },
        };
      }
      if (!isDefined(normalizedType)) {
        const detectedBaseFee = await getBaseFeePerGas();
        if (isDefined(detectedBaseFee)) {
          const feeDraft = await resolveEip1559FeeCap(() => Promise.resolve(detectedBaseFee));
          return {
            price: feeDraft.maxFeePerGas,
            patch: {
              type: CONST.TRANSACTION_TYPE_EIP1559,
              maxFeePerGas: feeDraft.maxFeePerGas,
              maxPriorityFeePerGas: feeDraft.maxPriorityFeePerGas,
            },
          };
        }
      }
      const legacyPrice = await resolveLegacyGasPrice();
      return {
        price: legacyPrice,
        patch: { gasPrice: legacyPrice },
      };
    };

    const [{ feeResult, estimateResult }, balance] = await Promise.all([
      (async () => {
        const resolved = await resolveFees();
        const estimateTx = { ...options, ...resolved.patch };
        const estimated = await this.conflux.cfx.estimateGasAndCollateral(estimateTx, epochNumber);
        return { feeResult: resolved, estimateResult: estimated };
      })(),
      this.conflux.cfx.getBalance(options.from, epochNumber),
    ]);
    const gasPrice = format.bigInt(feeResult.price);
    const txValue = format.bigInt(options.value || ZERO);
    const gasFee = JSBI.multiply(gasPrice, estimateResult.gasLimit);
    const storageFee = JSBI.multiply(estimateResult.storageCollateralized, STORAGE_PRICE_PER_BYTE);
    estimateResult.balance = balance;
    if (!options.to) {
      estimateResult.willPayCollateral = true;
      estimateResult.willPayTxFee = true;
      const totalFee = JSBI.add(gasFee, storageFee);
      estimateResult.isBalanceEnough = JSBI.greaterThanOrEqual(balance, totalFee);
      estimateResult.isBalanceEnoughForValueAndFee = JSBI.greaterThanOrEqual(balance, JSBI.add(totalFee, txValue));
    } else {
      const checkResult = await this.conflux.cfx.checkBalanceAgainstTransaction(
        options.from,
        options.to,
        estimateResult.gasLimit,
        gasPrice,
        estimateResult.storageCollateralized,
        epochNumber,
      );
      Object.assign(estimateResult, checkResult);
      let totalValue = txValue;
      totalValue = JSBI.add(totalValue, checkResult.willPayTxFee ? gasFee : ZERO);
      totalValue = JSBI.add(totalValue, checkResult.willPayCollateral ? storageFee : ZERO);
      estimateResult.isBalanceEnoughForValueAndFee = JSBI.greaterThanOrEqual(balance, totalValue);
    }
    return estimateResult;
  }
}

module.exports = AdvancedRPCUtilities;
