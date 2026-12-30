const CONST = require('../CONST');
const format = require('../util/format');
const JSBI = require('../util/jsbi');
const { AccessListEntry } = require('../primitives/AccessList');

// Double the base fee to allow for base fee increases before transaction inclusion.
const BASE_FEE_MULTIPLIER = JSBI.BigInt(2);
const ZERO = JSBI.BigInt(0);

function cloneBinary(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return format.hex(value);
  }
  return value;
}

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
  if (Object.prototype.hasOwnProperty.call(cloned, 'data')) {
    cloned.data = cloneBinary(cloned.data);
  }
  for (const field of ['from', 'to']) {
    if (Object.prototype.hasOwnProperty.call(cloned, field)) {
      cloned[field] = cloneAddress(cloned[field]);
    }
  }
  if (Buffer.isBuffer(txOption.chainId) || txOption.chainId instanceof Uint8Array) {
    cloned.chainId = format.uInt(format.hex(txOption.chainId));
  }
  if (Buffer.isBuffer(txOption.type) || txOption.type instanceof Uint8Array) {
    cloned.type = format.uInt(format.hex(txOption.type));
  }
  let rawAccessList = null;
  if (Array.isArray(txOption.accessList)) {
    rawAccessList = txOption.accessList;
  } else if (txOption.accessList && Array.isArray(txOption.accessList.entries)) {
    rawAccessList = txOption.accessList.entries;
  }
  if (rawAccessList) {
    cloned.accessList = rawAccessList.map(entry => {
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

function isUnsupportedRpcMethodError(err) {
  if (!err) {
    return false;
  }
  if (
    err.code === -32601
    || err.code === '-32601'
    || err.code === -32004
    || err.code === '-32004'
    || err.code === 4200
    || err.code === '4200'
  ) {
    return true;
  }
  if (isDefined(err.code)) {
    return false;
  }
  const message = String(err.message || '');
  return /method\s+(?:not\s+found|not\s+supported|unsupported|does\s+not\s+exist)|the\s+method\s+.+\s+does\s+not\s+exist|unsupported\s+method/i.test(message);
}

async function resolveAutoTxFees(tx, {
  defaultGasPrice,
  getBaseFeePerGas,
  getMaxPriorityFeePerGas,
  getGasPrice,
}) {
  normalizeTxType(tx);
  const { hasMaxFee, hasMaxPriority } = validateFeeFields(tx);

  let baseFeePerGas;
  let hasFetchedBaseFee = false;
  const fetchBaseFeePerGas = async () => {
    if (!hasFetchedBaseFee) {
      baseFeePerGas = await getBaseFeePerGas();
      hasFetchedBaseFee = true;
    }
    return baseFeePerGas;
  };

  let autoSelectedEip1559 = false;
  const pre1559Type = tx.accessList ? CONST.TRANSACTION_TYPE_EIP2930 : CONST.TRANSACTION_TYPE_LEGACY;
  if (!isDefined(tx.type)) {
    if (hasMaxFee || hasMaxPriority) {
      tx.type = CONST.TRANSACTION_TYPE_EIP1559;
    } else {
      try {
        const detectedBaseFee = await fetchBaseFeePerGas();
        if (isDefined(detectedBaseFee)) {
          tx.type = CONST.TRANSACTION_TYPE_EIP1559;
          autoSelectedEip1559 = true;
        } else {
          tx.type = pre1559Type;
        }
      } catch (err) {
        if (!isUnsupportedRpcMethodError(err)) {
          throw err;
        }
        hasFetchedBaseFee = true;
        tx.type = pre1559Type;
      }
    }
  }

  const populateLegacyGasPrice = async () => {
    if (!isDefined(tx.gasPrice)) {
      if (!hasFetchedBaseFee) {
        try {
          await fetchBaseFeePerGas();
        } catch (err) {
          if (!isUnsupportedRpcMethodError(err)) {
            throw err;
          }
          hasFetchedBaseFee = true;
        }
      }
      if (defaultGasPrice === undefined) {
        const rpcGasPrice = await getGasPrice();
        tx.gasPrice = JSBI.equal(format.bigUInt(rpcGasPrice), ZERO) ? CONST.MIN_GAS_PRICE : rpcGasPrice;
        if (isDefined(baseFeePerGas)) {
          const normalizedBaseFee = format.bigUInt(baseFeePerGas);
          if (JSBI.greaterThan(normalizedBaseFee, format.bigUInt(tx.gasPrice))) {
            tx.gasPrice = normalizedBaseFee;
          }
        }
      } else {
        if (isDefined(baseFeePerGas)) {
          const normalizedBaseFee = format.bigUInt(baseFeePerGas);
          if (JSBI.lessThan(format.bigUInt(defaultGasPrice), normalizedBaseFee)) {
            throw new Error(`Configured defaultGasPrice (${defaultGasPrice}) is lower than current baseFeePerGas (${normalizedBaseFee})`);
          }
        }
        tx.gasPrice = defaultGasPrice;
      }
    }
    delete tx.maxFeePerGas;
    delete tx.maxPriorityFeePerGas;
  };

  if (tx.type === CONST.TRANSACTION_TYPE_LEGACY || tx.type === CONST.TRANSACTION_TYPE_EIP2930) {
    await populateLegacyGasPrice();
  } else if (tx.type === CONST.TRANSACTION_TYPE_EIP1559) {
    normalizeEip1559GasPrice(tx);
    if (tx.gasPrice === null) {
      delete tx.gasPrice;
    }

    try {
      await populateEip1559Fees(tx, {
        getMaxPriorityFeePerGas,
        getBaseFeePerGas: fetchBaseFeePerGas,
      });
    } catch (err) {
      if (!autoSelectedEip1559 || !isUnsupportedRpcMethodError(err)) {
        throw err;
      }
      tx.type = pre1559Type;
      await populateLegacyGasPrice();
    }
  }

  return tx;
}

module.exports = {
  isDefined,
  cloneTxOption,
  normalizeTxType,
  normalizeEip1559GasPrice,
  validateFeeFields,
  populateEip1559Fees,
  isUnsupportedRpcMethodError,
  resolveAutoTxFees,
};
