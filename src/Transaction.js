const { keccak256, ecdsaSign, ecdsaRecover, privateKeyToAddress, publicKeyToAddress } = require('./util/sign');
const rlp = require('./util/rlp');
const format = require('./util/format');
const cfxFormat = require('./rpc/types/formatter');
const { AccessList } = require('./primitives/AccessList');
const { assertTxAddressNetwork } = require('./util/address');
const {
  TXRLP_TYPE_PREFIX_2930,
  TXRLP_TYPE_PREFIX_1559,
  TRANSACTION_TYPE_LEGACY,
  TRANSACTION_TYPE_EIP2930,
  TRANSACTION_TYPE_EIP1559,
} = require('./CONST');

/**
 * @typedef {import('./rpc/types/formatter').CallRequest} TransactionMeta
 */

function assertCanonicalRlpUint(buf, name) {
  if (!Buffer.isBuffer(buf)) {
    throw new Error(`Invalid RLP integer field "${name}": expected Buffer`);
  }
  if (buf.length > 0 && buf[0] === 0) {
    throw new Error(`Non-canonical RLP integer encoding for "${name}"`);
  }
}

function assertRlpTxStructure(decoded, expectedInnerLen) {
  if (!Array.isArray(decoded) || decoded.length !== 4) {
    throw new Error('Invalid RLP transaction structure: expected 4-element outer list');
  }
  if (!Array.isArray(decoded[0]) || decoded[0].length !== expectedInnerLen) {
    throw new Error(`Invalid RLP transaction payload: expected ${expectedInnerLen} fields`);
  }
}

function assertRlpAccessList(accessList) {
  if (!Array.isArray(accessList)) {
    throw new Error('Invalid RLP field "accessList": expected list');
  }
  for (const entry of accessList) {
    if (!Array.isArray(entry) || entry.length !== 2) {
      throw new Error('Invalid RLP accessList entry: expected [address, storageKeys]');
    }
    const [address, storageKeys] = entry;
    if (!Buffer.isBuffer(address)) {
      throw new Error('Invalid RLP accessList address: expected Buffer');
    }
    if (!Array.isArray(storageKeys) || !storageKeys.every(Buffer.isBuffer)) {
      throw new Error('Invalid RLP accessList storageKeys: expected list of Buffers');
    }
  }
}

class Transaction {
  /**
   * Decode rlp encoded raw transaction hex string
   * @param {string} raw - rlp encoded transaction hex string
   * @returns {Transaction} A Transaction instance
   */
  static decodeRaw(raw) {
    const buf = format.hexBuffer(raw);
    const prefix = buf.slice(0, 4);
    let tx = null;

    if (prefix.equals(TXRLP_TYPE_PREFIX_2930)) {
      tx = Transaction.decode2930(buf.slice(4));
    } else if (prefix.equals(TXRLP_TYPE_PREFIX_1559)) {
      tx = Transaction.decode1559(buf.slice(4));
    } else {
      tx = Transaction.decodeLegacy(raw);
    }

    const publicKey = tx.recover();
    const hexAddress = publicKeyToAddress(format.hexBuffer(publicKey));
    tx.from = format.address(hexAddress, tx.chainId);

    return tx;
  }

  static formatTxMeta({ nonce, gas, to, value, storageLimit, epochHeight, chainId, data, r, s, v }) {
    assertCanonicalRlpUint(nonce, 'nonce');
    assertCanonicalRlpUint(gas, 'gas');
    assertCanonicalRlpUint(value, 'value');
    assertCanonicalRlpUint(storageLimit, 'storageLimit');
    assertCanonicalRlpUint(epochHeight, 'epochHeight');
    assertCanonicalRlpUint(chainId, 'chainId');
    assertCanonicalRlpUint(v, 'v');
    assertCanonicalRlpUint(r, 'r');
    assertCanonicalRlpUint(s, 's');
    if (!Buffer.isBuffer(to)) {
      throw new Error('Invalid RLP field "to": expected Buffer');
    }
    if (!Buffer.isBuffer(data)) {
      throw new Error('Invalid RLP field "data": expected Buffer');
    }
    const chainIdNum = format.uInt(chainId);
    return {
      nonce: format.bigIntFromBuffer(nonce),
      gas: format.bigIntFromBuffer(gas),
      to: to.length === 0 ? null : format.address(to, chainIdNum),
      value: format.bigIntFromBuffer(value),
      storageLimit: format.bigIntFromBuffer(storageLimit),
      epochHeight: format.bigIntFromBuffer(epochHeight),
      chainId: chainIdNum,
      data: format.hex(data),
      v: v.length === 0 ? 0 : format.uInt(v),
      r: format.hex(r),
      s: format.hex(s),
    };
  }

  static decodeLegacy(raw) {
    const decoded = rlp.decode(raw);
    assertRlpTxStructure(decoded, 9);
    const [
      [nonce, gasPrice, gas, to, value, storageLimit, epochHeight, chainId, data],
      v,
      r,
      s,
    ] = decoded;

    assertCanonicalRlpUint(gasPrice, 'gasPrice');
    const formatedMeta = Transaction.formatTxMeta({ nonce, gas, to, value, storageLimit, epochHeight, chainId, data, r, s, v });
    const tx = new Transaction({
      type: TRANSACTION_TYPE_LEGACY,
      gasPrice: format.bigIntFromBuffer(gasPrice),
      ...formatedMeta,
    });

    return tx;
  }

  static decode2930(raw) {
    const decoded = rlp.decode(raw);
    assertRlpTxStructure(decoded, 10);
    const [
      [nonce, gasPrice, gas, to, value, storageLimit, epochHeight, chainId, data, accessList],
      v,
      r,
      s,
    ] = decoded;

    assertCanonicalRlpUint(gasPrice, 'gasPrice');
    assertRlpAccessList(accessList);
    const formatedMeta = Transaction.formatTxMeta({ nonce, gas, to, value, storageLimit, epochHeight, chainId, data, r, s, v });
    const tx = new Transaction({
      type: TRANSACTION_TYPE_EIP2930,
      gasPrice: format.bigIntFromBuffer(gasPrice),
      accessList,
      ...formatedMeta,
    });

    return tx;
  }

  static decode1559(raw) {
    const decoded = rlp.decode(raw);
    assertRlpTxStructure(decoded, 11);
    const [
      [nonce, maxPriorityFeePerGas, maxFeePerGas, gas, to, value, storageLimit, epochHeight, chainId, data, accessList],
      v,
      r,
      s,
    ] = decoded;

    assertCanonicalRlpUint(maxPriorityFeePerGas, 'maxPriorityFeePerGas');
    assertCanonicalRlpUint(maxFeePerGas, 'maxFeePerGas');
    assertRlpAccessList(accessList);
    const formatedMeta = Transaction.formatTxMeta({ nonce, gas, to, value, storageLimit, epochHeight, chainId, data, r, s, v });

    const tx = new Transaction({
      type: TRANSACTION_TYPE_EIP1559,
      maxPriorityFeePerGas: format.bigIntFromBuffer(maxPriorityFeePerGas),
      maxFeePerGas: format.bigIntFromBuffer(maxFeePerGas),
      accessList,
      ...formatedMeta,
    });

    return tx;
  }

  /**
   * Create a transaction.
   *
   * @param {object} options
   * @param {number} [options.type] - Tx type: 0 for legacy, 1 for EIP-2930, 2 for EIP-1559
   * @param {string} [options.from] - The sender address.
   * @param {string|number} [options.nonce] - This allows to overwrite your own pending transactions that use the same nonce.
   * @param {string|number} [options.gasPrice] - The price of gas for this transaction in drip.
   * @param {string|number} [options.gas]- The amount of gas to use for the transaction (unused gas is refunded).
   * @param {string} [options.to] - The destination address of the message, left undefined for a contract-creation transaction.
   * @param {string|number} [options.value] - The value transferred for the transaction in drip, also the endowment if it’s a contract-creation transaction.
   * @param {string|number} [options.storageLimit] - The storage limit specified by the sender.
   * @param {string|number} [options.epochHeight] - The epoch proposed by the sender. Note that this is NOT the epoch of the block containing this transaction.
   * @param {string|number} [options.chainId] - The chain ID specified by the sender. Required when signing the transaction.
   * @param {string|Buffer} [options.data]- Either a ABI byte string containing the data of the function call on a contract, or in the case of a contract-creation transaction the initialisation code.
   * @param {string|Buffer} [options.r] - ECDSA signature r
   * @param {string|Buffer} [options.s] - ECDSA signature s
   * @param {number} [options.v] - ECDSA signature v
   * @param {array} [options.accessList] - EIP-2930 access list
   * @param {string|number} [options.maxPriorityFeePerGas] - EIP-1559 maxPriorityFeePerGas
   * @param {string|number} [options.maxFeePerGas] - EIP-1559 maxFeePerGas
   * @return {Transaction}
   */
  constructor({
    type,
    from,
    nonce,
    gasPrice,
    gas,
    to,
    value,
    storageLimit,
    epochHeight,
    chainId,
    data,
    v,
    r,
    s,
    accessList,
    maxPriorityFeePerGas,
    maxFeePerGas,
    networkId,
  }) {
    this.type = type;
    this.from = from;
    this.nonce = nonce;
    this.gasPrice = gasPrice;
    this.gas = gas;
    this.to = to;
    this.value = value;
    this.storageLimit = storageLimit;
    this.epochHeight = epochHeight;
    this.chainId = chainId;
    this.data = data;
    this.v = v;
    this.r = r;
    this.s = s;
    this.accessList = accessList ? new AccessList(accessList) : undefined;
    this.maxPriorityFeePerGas = maxPriorityFeePerGas;
    this.maxFeePerGas = maxFeePerGas;
    if (networkId !== undefined && networkId !== null) {
      Reflect.defineProperty(this, '_networkId', { value: networkId, configurable: true });
    }
  }

  /**
   * Getter of transaction hash include signature.
   *
   * > Note: calculate every time.
   *
   * @return {string|undefined} If transaction has r,s,v return hex string, else return undefined.
   */
  get hash() {
    try {
      return format.hex(keccak256(this.encode(true)));
    } catch (e) {
      return undefined;
    }
  }

  /**
   * Sign transaction and set 'r','s','v'.
   *
   * @param {string} privateKey - Private key hex string.
   * @param {number} networkId - fullnode's network id.
   * @return {Transaction}
   */
  sign(privateKey, networkId) {
    // Without an explicit chainId the transaction would be signed for chainId 0,
    // which no Conflux network uses, so the node would reject it.
    if (this.chainId === undefined || this.chainId === null) {
      throw new Error('`chainId` is required to sign a transaction');
    }
    // the same network as the `from` address below
    const expectedNetworkId = networkId || this._networkId || this.chainId;
    assertTxAddressNetwork(this, expectedNetworkId);
    const privateKeyBuffer = format.hexBuffer(privateKey);
    const { r, s, v } = ecdsaSign(keccak256(this.encode(false, expectedNetworkId)), privateKeyBuffer);
    this.r = format.hex(r);
    this.s = format.hex(s);
    this.v = v;

    const addressBuffer = privateKeyToAddress(privateKeyBuffer);
    this.from = format.address(addressBuffer, expectedNetworkId);
    Reflect.defineProperty(this, '_networkId', { value: expectedNetworkId, configurable: true });

    return this;
  }

  /**
   * Recover public key from signed Transaction.
   *
   * @return {string}
   */
  recover() {
    const publicKey = ecdsaRecover(keccak256(this.encode(false)), {
      r: format.hexBuffer(this.r),
      s: format.hexBuffer(this.s),
      v: format.uInt(this.v),
    });
    return format.publicKey(publicKey);
  }

  /**
   * Infer the transaction type from the fields.
   * @returns {number} Transaction type
   */
  txType() {
    if (this.type !== undefined) {
      return this.type;
    } else if (this.maxPriorityFeePerGas !== undefined && this.maxFeePerGas !== undefined) {
      return TRANSACTION_TYPE_EIP1559;
    } else if (this.accessList !== undefined) {
      return TRANSACTION_TYPE_EIP2930;
    } else {
      return TRANSACTION_TYPE_LEGACY;
    }
  }

  typePrefix() {
    let prefix = Buffer.from([]);
    if (this.txType() === TRANSACTION_TYPE_EIP2930) {
      prefix = TXRLP_TYPE_PREFIX_2930;
    } else if (this.txType() === TRANSACTION_TYPE_EIP1559) {
      prefix = TXRLP_TYPE_PREFIX_1559;
    }
    return prefix;
  }

  encodeAccessList() {
    return this.accessList ? this.accessList.encode() : [];
  }

  _validateFields(type) {
    const hasGasPrice = this.gasPrice !== undefined && this.gasPrice !== null;
    const hasMaxFee = this.maxFeePerGas !== undefined && this.maxFeePerGas !== null;
    const hasMaxPriority = this.maxPriorityFeePerGas !== undefined && this.maxPriorityFeePerGas !== null;

    if (type === TRANSACTION_TYPE_LEGACY) {
      if (hasMaxFee || hasMaxPriority) {
        throw new Error('Legacy transaction cannot specify maxFeePerGas or maxPriorityFeePerGas');
      }
      if (this.accessList !== undefined && this.accessList !== null) {
        throw new Error('Legacy transaction cannot specify accessList');
      }
    } else if (type === TRANSACTION_TYPE_EIP2930) {
      if (hasMaxFee || hasMaxPriority) {
        throw new Error('EIP-2930 transaction cannot specify maxFeePerGas or maxPriorityFeePerGas');
      }
    } else if (type === TRANSACTION_TYPE_EIP1559) {
      if (hasGasPrice) {
        throw new Error('EIP-1559 transaction cannot specify gasPrice');
      }
    }
  }

  /**
   * Encode rlp.
   *
   * @param {boolean} [includeSignature=false] - Whether or not to include the signature.
   * @param {number} [networkId] - Optional network id to validate addresses against (defaults to `this.chainId`).
   * @return {Buffer}
   */
  encode(includeSignature, networkId) {
    let expectedNetworkId = networkId;
    if (expectedNetworkId === undefined || expectedNetworkId === null) {
      expectedNetworkId = this._networkId !== undefined && this._networkId !== null ? this._networkId : this.chainId;
    }
    if (expectedNetworkId !== undefined && expectedNetworkId !== null) {
      assertTxAddressNetwork(this, expectedNetworkId);
    }
    const type = this.txType();
    this._validateFields(type);
    let raw;
    if (type === TRANSACTION_TYPE_LEGACY) { // legacy transaction
      const { nonce, gasPrice, gas, to, value, storageLimit, epochHeight, chainId, data, v, r, s } = cfxFormat.signTx(this);

      raw = includeSignature
        ? [[nonce, gasPrice, gas, to, value, storageLimit, epochHeight, chainId, data], v, r, s]
        : [nonce, gasPrice, gas, to, value, storageLimit, epochHeight, chainId, data];
    } else if (this.txType() === TRANSACTION_TYPE_EIP2930) { // 2930 transaction
      const { nonce, gasPrice, gas, to, value, storageLimit, epochHeight, chainId, data, v, r, s } = cfxFormat.signTx(this);
      const accessList = this.encodeAccessList();

      raw = includeSignature
        ? [[nonce, gasPrice, gas, to, value, storageLimit, epochHeight, chainId, data, accessList], v, r, s]
        : [nonce, gasPrice, gas, to, value, storageLimit, epochHeight, chainId, data, accessList];
    } else if (this.txType() === TRANSACTION_TYPE_EIP1559) { // 1559 transaction
      const { nonce, maxPriorityFeePerGas, maxFeePerGas, gas, to, value, storageLimit, epochHeight, chainId, data, v, r, s } = cfxFormat.sign1559Tx(this);
      const accessList = this.encodeAccessList();

      raw = includeSignature
        ? [[nonce, maxPriorityFeePerGas, maxFeePerGas, gas, to, value, storageLimit, epochHeight, chainId, data, accessList], v, r, s]
        : [nonce, maxPriorityFeePerGas, maxFeePerGas, gas, to, value, storageLimit, epochHeight, chainId, data, accessList];
    } else {
      throw new Error('Unsupported transaction type');
    }
    return Buffer.concat([this.typePrefix(), rlp.encode(raw)]);
  }

  /**
   * Get the raw transaction hex string.
   *
   * @return {string} Hex string
   */
  serialize() {
    return format.hex(this.encode(true));
  }
}

module.exports = Transaction;
