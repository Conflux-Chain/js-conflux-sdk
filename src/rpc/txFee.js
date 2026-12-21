const CONST = require('../CONST');
const format = require('../util/format');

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

async function populateEip1559Fees(tx, { getMaxPriorityFeePerGas, getBaseFeePerGas }) {
  if (!isDefined(tx.maxPriorityFeePerGas)) {
    tx.maxPriorityFeePerGas = format.bigUInt(await getMaxPriorityFeePerGas());
  } else {
    tx.maxPriorityFeePerGas = format.bigUInt(tx.maxPriorityFeePerGas);
  }

  if (!isDefined(tx.maxFeePerGas)) {
    const baseFeePerGas = await getBaseFeePerGas();
    const normalizedBaseFee = isDefined(baseFeePerGas) ? format.bigUInt(baseFeePerGas) : BigInt(0);
    tx.maxFeePerGas = tx.maxPriorityFeePerGas + normalizedBaseFee * BigInt(2);
  } else {
    tx.maxFeePerGas = format.bigUInt(tx.maxFeePerGas);
  }

  if (tx.maxFeePerGas < tx.maxPriorityFeePerGas) {
    throw new Error('`maxFeePerGas` should not be less than `maxPriorityFeePerGas`');
  }
}

module.exports = {
  isDefined,
  normalizeTxType,
  validateFeeFields,
  populateEip1559Fees,
};
