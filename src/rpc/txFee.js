const CONST = require('../CONST');
const format = require('../util/format');
const JSBI = require('../util/jsbi');
const { normalizeChainId } = require('../util/address');
const { AccessListEntry } = require('../primitives/AccessList');

// Double the base fee to allow for base fee increases before transaction inclusion.
const BASE_FEE_MULTIPLIER = JSBI.BigInt(2);

const QUANTITY_FIELDS = [
  'nonce',
  'gasPrice',
  'maxFeePerGas',
  'maxPriorityFeePerGas',
  'gas',
  'value',
  'storageLimit',
  'epochHeight',
  'type',
];

function cloneBinary(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return format.hex(value);
  }
  return value;
}

function cloneQuantity(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return Buffer.from(value);
  }
  if (value && typeof value === 'object' && typeof value.toString === 'function') {
    return value.toString();
  }
  return value;
}

const TX_KNOWN_FIELDS = [
  'from',
  'to',
  'data',
  'accessList',
  'chainId',
  ...QUANTITY_FIELDS,
];

function cloneAddress(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return format.hex(value);
  }
  if (value && typeof value === 'object') {
    if (typeof value.address === 'string') {
      return value.address;
    }
    if (typeof value.toString === 'function' && value.toString !== Object.prototype.toString) {
      return value.toString();
    }
  }
  return value;
}

function cloneStorageKeys(keys) {
  if (!Array.isArray(keys)) {
    return keys;
  }
  return keys.map(cloneBinary);
}

function cloneTxOption(txOption) {
  if (!txOption || typeof txOption !== 'object') {
    return txOption;
  }
  const cloned = { ...txOption };
  for (const field of TX_KNOWN_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(cloned, field) && field in txOption) {
      cloned[field] = txOption[field];
    }
  }
  if (Object.prototype.hasOwnProperty.call(cloned, 'data')) {
    cloned.data = cloneBinary(cloned.data);
  }
  for (const field of ['from', 'to']) {
    if (Object.prototype.hasOwnProperty.call(cloned, field)) {
      cloned[field] = cloneAddress(cloned[field]);
    }
  }
  for (const field of QUANTITY_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(cloned, field)) {
      cloned[field] = cloneQuantity(cloned[field]);
    }
  }
  if (Object.prototype.hasOwnProperty.call(cloned, 'chainId') && cloned.chainId !== undefined && cloned.chainId !== null) {
    cloned.chainId = normalizeChainId(cloned.chainId);
  }
  const accessList = cloned.accessList;
  let rawAccessListEntries = null;
  if (Array.isArray(accessList)) {
    rawAccessListEntries = accessList;
  } else if (accessList && Array.isArray(accessList.entries)) {
    rawAccessListEntries = accessList.entries;
  }
  if (rawAccessListEntries) {
    cloned.accessList = rawAccessListEntries.map(entry => {
      if (entry instanceof AccessListEntry) {
        return new AccessListEntry(entry.address, cloneStorageKeys(entry.storageKeys), entry.networkId);
      }
      if (Array.isArray(entry)) {
        return [cloneAddress(entry[0]), cloneStorageKeys(entry[1])];
      }
      if (entry && typeof entry === 'object') {
        return {
          ...entry,
          ...(entry.address !== undefined ? { address: cloneAddress(entry.address) } : {}),
          ...(Array.isArray(entry.storageKeys) ? { storageKeys: cloneStorageKeys(entry.storageKeys) } : {}),
        };
      }
      return entry;
    });
  }
  return cloned;
}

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

function normalizeEip1559GasPrice(tx) {
  if (
    isDefined(tx.type)
    && format.uInt(tx.type) === CONST.TRANSACTION_TYPE_EIP1559
    && isDefined(tx.gasPrice)
    && !isDefined(tx.maxFeePerGas)
    && !isDefined(tx.maxPriorityFeePerGas)
  ) {
    const fee = format.bigUInt(tx.gasPrice);
    tx.maxFeePerGas = fee;
    tx.maxPriorityFeePerGas = fee;
    delete tx.gasPrice;
  }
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
  if (isDefined(tx.type) && format.uInt(tx.type) === CONST.TRANSACTION_TYPE_EIP1559 && hasGasPrice) {
    throw new Error('`gasPrice` should not be set for EIP-1559 transaction');
  }
  if (hasMaxFee && hasMaxPriority && JSBI.lessThan(format.bigUInt(tx.maxFeePerGas), format.bigUInt(tx.maxPriorityFeePerGas))) {
    throw new Error('`maxFeePerGas` should not be less than `maxPriorityFeePerGas`');
  }
  return {
    hasGasPrice,
    hasMaxFee,
    hasMaxPriority,
  };
}

async function populateEip1559Fees(tx, { getMaxPriorityFeePerGas, getBaseFeePerGas }) {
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
    if (!hasExplicitPriority && JSBI.greaterThan(maxPriorityFeePerGas, maxFeePerGas)) {
      maxPriorityFeePerGas = maxFeePerGas;
    }
  } else {
    if (!isDefined(rawBaseFee)) {
      throw new Error('Block baseFeePerGas is not available for EIP-1559 fee estimation');
    }
    const normalizedBaseFee = format.bigUInt(rawBaseFee);
    maxFeePerGas = JSBI.add(maxPriorityFeePerGas, JSBI.multiply(normalizedBaseFee, BASE_FEE_MULTIPLIER));
  }

  if (JSBI.lessThan(maxFeePerGas, maxPriorityFeePerGas)) {
    throw new Error('`maxFeePerGas` should not be less than `maxPriorityFeePerGas`');
  }

  tx.maxPriorityFeePerGas = maxPriorityFeePerGas;
  tx.maxFeePerGas = maxFeePerGas;
}

module.exports = {
  isDefined,
  cloneTxOption,
  normalizeTxType,
  normalizeEip1559GasPrice,
  validateFeeFields,
  populateEip1559Fees,
};
