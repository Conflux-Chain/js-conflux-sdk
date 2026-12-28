const CONST = require('../CONST');
const format = require('../util/format');

// Double the base fee to allow for base fee increases before transaction inclusion.
const BASE_FEE_MULTIPLIER = BigInt(2);

function isDefined(value) {
  return value !== undefined && value !== null;
}

function normalizeTxType(tx) {
  if (isDefined(tx.type)) {
    tx.type = format.uInt(tx.type);
  } else if (tx.type === null) {
    delete tx.type;
  }
  return tx.type;
}

function validateFeeFields(tx) {
  const hasGasPrice = isDefined(tx.gasPrice);
  const hasMaxFee = isDefined(tx.maxFeePerGas);
  const hasMaxPriority = isDefined(tx.maxPriorityFeePerGas);
  if (hasGasPrice && (hasMaxFee || hasMaxPriority)) {
    throw new Error('`gasPrice` should not be set with `maxFeePerGas` or `maxPriorityFeePerGas`');
  }
  if (isDefined(tx.type) && format.uInt(tx.type) !== CONST.TRANSACTION_TYPE_EIP1559 && (hasMaxFee || hasMaxPriority)) {
    throw new Error('`maxFeePerGas` and `maxPriorityFeePerGas` should not be set for non-EIP-1559 transaction');
  }
  return {
    hasGasPrice,
    hasMaxFee,
    hasMaxPriority,
  };
}

function shouldUseDefaultGasPriceForEip1559(tx, defaultGasPrice) {
  return !isDefined(tx.gasPrice)
    && !isDefined(tx.maxFeePerGas)
    && !isDefined(tx.maxPriorityFeePerGas)
    && isDefined(defaultGasPrice);
}

async function populateEip1559Fees(tx, { getMaxPriorityFeePerGas, getBaseFeePerGas, defaultGasPrice } = {}) {
  if (shouldUseDefaultGasPriceForEip1559(tx, defaultGasPrice)) {
    const fee = format.bigUInt(defaultGasPrice);
    tx.maxPriorityFeePerGas = fee;
    tx.maxFeePerGas = fee;
    return;
  }

  const hasExplicitPriority = isDefined(tx.maxPriorityFeePerGas);
  const hasExplicitMaxFee = isDefined(tx.maxFeePerGas);

  const [rawPriorityFee, rawBaseFee] = await Promise.all([
    hasExplicitPriority ? Promise.resolve(tx.maxPriorityFeePerGas) : getMaxPriorityFeePerGas(),
    hasExplicitMaxFee ? Promise.resolve(undefined) : getBaseFeePerGas(),
  ]);

  let maxPriorityFeePerGas = format.bigUInt(rawPriorityFee);
  let maxFeePerGas;

  if (hasExplicitMaxFee) {
    maxFeePerGas = format.bigUInt(tx.maxFeePerGas);
    if (!hasExplicitPriority && maxPriorityFeePerGas > maxFeePerGas) {
      maxPriorityFeePerGas = maxFeePerGas;
    }
  } else {
    if (!isDefined(rawBaseFee)) {
      throw new Error('Block baseFeePerGas is not available for EIP-1559 fee estimation');
    }
    const normalizedBaseFee = format.bigUInt(rawBaseFee);
    maxFeePerGas = maxPriorityFeePerGas + normalizedBaseFee * BASE_FEE_MULTIPLIER;
  }

  if (maxFeePerGas < maxPriorityFeePerGas) {
    throw new Error('`maxFeePerGas` should not be less than `maxPriorityFeePerGas`');
  }

  tx.maxPriorityFeePerGas = maxPriorityFeePerGas;
  tx.maxFeePerGas = maxFeePerGas;
}

module.exports = {
  isDefined,
  normalizeTxType,
  validateFeeFields,
  shouldUseDefaultGasPriceForEip1559,
  populateEip1559Fees,
};
