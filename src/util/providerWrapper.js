const Transaction = require('../Transaction');
const { MIN_GAS_PRICE, TRANSACTION_TYPE_EIP2930, TRANSACTION_TYPE_EIP1559, EPOCH_NUMBER } = require('../CONST');
const cfxFormat = require('../rpc/types/formatter');
const {
  isDefined,
  cloneTxOption,
  normalizeTxType,
  normalizeEip1559GasPrice,
  validateFeeFields,
  populateEip1559Fees,
} = require('../rpc/txFee');
const sign = require('./sign');
const format = require('./format');
const { hasNetworkPrefix, assertTxAddressNetwork } = require('./address');

function parseSignature(sig) {
  return {
    r: sig.slice(0, 66),
    s: `0x${sig.slice(66, 66 + 64)}`,
    v: Number(`0x${sig.slice(66 + 64, 66 + 66)}`) - 27,
  };
}

async function signWithMetaMask(txInfo) {
  const tx = new Transaction(txInfo);
  const unsignedHash = format.hex(sign.keccak256(tx.encode(false)));
  /* eslint-disable */
  const signature = await ethereum.request({
    method: 'eth_sign',
    params: [ethereum.selectedAddress, unsignedHash],
  });
  const sigInfo = parseSignature(signature);
  tx.r = sigInfo.r;
  tx.s = sigInfo.s;
  tx.v = sigInfo.v;
  return tx.serialize();
}

function normalizeNullFees(txInfo) {
  if (txInfo.gasPrice === null) {
    delete txInfo.gasPrice;
  }
  if (txInfo.maxFeePerGas === null) {
    delete txInfo.maxFeePerGas;
  }
  if (txInfo.maxPriorityFeePerGas === null) {
    delete txInfo.maxPriorityFeePerGas;
  }
}

function isEip1559Tx(txInfo) {
  return (
    txInfo.type === TRANSACTION_TYPE_EIP1559
    || isDefined(txInfo.maxFeePerGas)
    || isDefined(txInfo.maxPriorityFeePerGas)
  );
}

function prepareAndValidateFees(txInfo) {
  normalizeNullFees(txInfo);
  normalizeTxType(txInfo);
  normalizeEip1559GasPrice(txInfo);
  validateFeeFields(txInfo);
}

function isUnsupportedFeeDiscoveryError(err) {
  if (!err) {
    return false;
  }
  if (err.code === -32601 || err.code === '-32601' || err.code === 4200) {
    return true;
  }
  const message = String(err.message || '');
  return /method not found|not supported|unsupported|does not exist/i.test(message);
}

async function populateTxFees(txInfo, { getMaxPriorityFeePerGas, getLatestBlock }) {
  let cachedBaseFee;
  let hasFetchedBaseFee = false;
  const getBaseFeePerGas = async () => {
    if (!hasFetchedBaseFee) {
      const block = await getLatestBlock();
      cachedBaseFee = block && block.baseFeePerGas;
      hasFetchedBaseFee = true;
    }
    return cachedBaseFee;
  };
  if (isEip1559Tx(txInfo)) {
    txInfo.type = TRANSACTION_TYPE_EIP1559;
    await populateEip1559Fees(txInfo, {
      getMaxPriorityFeePerGas,
      getBaseFeePerGas,
    });
    return;
  }
  if (!isDefined(txInfo.type) && !isDefined(txInfo.gasPrice)) {
    const detectedBaseFee = await getBaseFeePerGas();
    if (isDefined(detectedBaseFee)) {
      const draft = cloneTxOption(txInfo);
      draft.type = TRANSACTION_TYPE_EIP1559;
      try {
        await populateEip1559Fees(draft, {
          getMaxPriorityFeePerGas,
          getBaseFeePerGas,
        });
        txInfo.type = draft.type;
        txInfo.maxFeePerGas = draft.maxFeePerGas;
        txInfo.maxPriorityFeePerGas = draft.maxPriorityFeePerGas;
        return;
      } catch (err) {
        if (!isUnsupportedFeeDiscoveryError(err)) {
          throw err;
        }
      }
    }
  }
  if (!isDefined(txInfo.gasPrice)) {
    txInfo.gasPrice = MIN_GAS_PRICE;
  }
}

async function useEthereumPrepareTx(txInfo, callRPC, trustedNetworkId) {
  let connectedChainId;
  await Promise.all([
    callRPC({ method: 'eth_chainId' }).then(chainId => {
      connectedChainId = chainId;
      if (isDefined(txInfo.chainId)) {
        if (format.uInt(txInfo.chainId) !== format.uInt(chainId)) {
          throw new Error(`transaction chainId (${txInfo.chainId}) does not match connected chainId (${chainId})`);
        }
      } else {
        txInfo.chainId = chainId;
      }
    }),
    !isDefined(txInfo.epochHeight)
      ? callRPC({ method: 'eth_blockNumber', params: [] }).then(epochHeight => { txInfo.epochHeight = epochHeight; })
      : Promise.resolve(),
    populateTxFees(txInfo, {
      getMaxPriorityFeePerGas: () => callRPC({ method: 'eth_maxPriorityFeePerGas', params: [] }),
      getLatestBlock: () => callRPC({
        method: 'eth_getBlockByNumber',
        params: ['latest', false],
      }),
    }),
    !isDefined(txInfo.nonce)
      ? callRPC({ method: 'eth_getTransactionCount', params: [txInfo.from] }).then(nonce => { txInfo.nonce = nonce; })
      : Promise.resolve(),
  ]);
  const effectiveNetworkId = isDefined(trustedNetworkId)
    ? format.uInt(trustedNetworkId)
    : format.uInt(connectedChainId);
  if (isDefined(txInfo.networkId) && format.uInt(txInfo.networkId) !== effectiveNetworkId) {
    throw new Error(`transaction networkId (${txInfo.networkId}) does not match expected networkId (${effectiveNetworkId})`);
  }
  assertTxAddressNetwork(txInfo, effectiveNetworkId);
}

function hasConfluxPrefix(txInfo) {
  const addresses = [txInfo.from, txInfo.to];
  const entries = Array.isArray(txInfo.accessList)
    ? txInfo.accessList
    : (txInfo.accessList && txInfo.accessList.entries) || [];
  for (const entry of entries) {
    if (Array.isArray(entry)) {
      addresses.push(entry[0]);
    } else if (entry && typeof entry === 'object') {
      if (isDefined(entry.networkId)) {
        return true;
      }
      addresses.push(entry.address);
    }
  }
  return addresses.some(addr => isDefined(addr) && hasNetworkPrefix(String(addr)));
}

function wrapEthereum(provider, options = {}) {
  if (typeof ethereum === 'undefined') {
    throw new Error('MetaMask is not installed!');
  }
  const trustedNetworkId = options && isDefined(options.networkId)
    ? format.uInt(options.networkId)
    : undefined;
  const originRequest = provider.request.bind(provider);

  async function request(payload) {
    const { method, params } = payload;
    if (method !== 'eth_sendTransaction') {
      return originRequest(payload);
    }
    const txInfo = params[0];
    const hasConfluxFields = ('storageLimit' in txInfo && txInfo.storageLimit !== undefined)
      || ('epochHeight' in txInfo && txInfo.epochHeight !== undefined)
      || ('networkId' in txInfo && txInfo.networkId !== undefined)
      || hasConfluxPrefix(txInfo);
    const rawType = isDefined(txInfo.type) ? format.uInt(txInfo.type) : undefined;
    const isDynamicOrTypedEth = (rawType !== undefined && rawType >= TRANSACTION_TYPE_EIP2930)
      || isDefined(txInfo.maxFeePerGas)
      || isDefined(txInfo.maxPriorityFeePerGas)
      || (rawType === undefined && isDefined(txInfo.accessList));
    if (!hasConfluxFields && isDynamicOrTypedEth) {
      return originRequest(payload);
    }
    const preparedTx = cloneTxOption(txInfo);
    prepareAndValidateFees(preparedTx);
    if (!preparedTx.gas || !isDefined(preparedTx.storageLimit)) {
      throw new Error("'gas' and 'storageLimit' field is needed");
    }
    await useEthereumPrepareTx(preparedTx, originRequest, trustedNetworkId);
    const rawTx = await signWithMetaMask(preparedTx);
    return originRequest({
      method: 'eth_sendRawTransaction',
      params: [rawTx],
    });
  }

  provider.request = request.bind(provider);
}

async function useConfluxPrepareTx(txInfo, callRPC) {
  prepareAndValidateFees(txInfo);
  const needsEstimate = !txInfo.gas || !isDefined(txInfo.storageLimit);
  let resolvedNetworkId = txInfo.networkId;
  const needsStatus = !txInfo.chainId || isDefined(txInfo.networkId) || hasConfluxPrefix(txInfo) || needsEstimate;

  await Promise.all([
    needsStatus
      ? callRPC('cfx_getStatus').then(status => {
        if (!txInfo.chainId) {
          txInfo.chainId = status.chainId;
        } else if (isDefined(status.chainId) && format.uInt(txInfo.chainId) !== format.uInt(status.chainId)) {
          throw new Error(`transaction chainId (${txInfo.chainId}) does not match node chainId (${status.chainId})`);
        }
        if (isDefined(status.networkId)) {
          if (isDefined(txInfo.networkId) && Number(txInfo.networkId) !== Number(status.networkId)) {
            throw new Error(`transaction networkId (${txInfo.networkId}) does not match node networkId (${status.networkId})`);
          }
          resolvedNetworkId = status.networkId;
        }
      })
      : Promise.resolve(),
    !isDefined(txInfo.epochHeight)
      ? callRPC('cfx_epochNumber').then(epochHeight => { txInfo.epochHeight = epochHeight; })
      : Promise.resolve(),
    populateTxFees(txInfo, {
      getMaxPriorityFeePerGas: () => callRPC('cfx_maxPriorityFeePerGas'),
      getLatestBlock: () => callRPC('cfx_getBlockByEpochNumber', EPOCH_NUMBER.LATEST_STATE, false),
    }),
    !isDefined(txInfo.nonce)
      ? callRPC('cfx_getNextNonce', txInfo.from).then(nonce => { txInfo.nonce = nonce; })
      : Promise.resolve(),
  ]);

  const effectiveNetworkId = isDefined(resolvedNetworkId) ? Number(resolvedNetworkId) : format.uInt(txInfo.chainId);
  assertTxAddressNetwork(txInfo, effectiveNetworkId);
  if (needsEstimate) {
    const chainId = Number(txInfo.chainId);
    if (Number.isNaN(chainId)) {
      throw new Error('Invalid chainId');
    }
    const estimateInput = { ...txInfo };
    if (!txInfo.gas) {
      delete estimateInput.gas;
    }
    if (!isDefined(txInfo.storageLimit)) {
      delete estimateInput.storageLimit;
    }
    if (Array.isArray(estimateInput.accessList)) {
      estimateInput.accessList = estimateInput.accessList.map(entry => (
        Array.isArray(entry) ? { address: entry[0], storageKeys: entry[1] } : entry
      ));
    }
    const formattedForEstimate = cfxFormat.callTxAdvance(effectiveNetworkId)(estimateInput);
    const { gasLimit, storageCollateralized } = await callRPC('cfx_estimateGasAndCollateral', formattedForEstimate);
    if (!txInfo.gas) {
      txInfo.gas = gasLimit;
    }
    if (!isDefined(txInfo.storageLimit)) {
      txInfo.storageLimit = storageCollateralized;
    }
  }
  return txInfo;
}

function wrapConflux(provider) {
  if (typeof ethereum === 'undefined') {
    throw new Error('MetaMask is not installed!');
  }
  const originRequest = provider.call.bind(provider);

  async function request(method, ...params) {
    if (method !== 'cfx_sendTransaction') {
      return originRequest(method, ...params);
    }
    let txInfo = cloneTxOption(params[0]);
    txInfo = await useConfluxPrepareTx(txInfo, originRequest);
    const rawTx = await signWithMetaMask(txInfo);
    return originRequest('cfx_sendRawTransaction', rawTx);
  }

  provider.call = request.bind(provider);
}

module.exports = {
  wrapEthereum,
  wrapConflux,
};
