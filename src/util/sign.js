const crypto = require('crypto');
const keccak = require('keccak');
const secp256k1 = require('secp256k1');
const { syncScrypt: scrypt } = require('scrypt-js');
const { isHexString } = require('./index');

// ----------------------------------------------------------------------------
/**
 * keccak 256
 *
 * @param {Buffer} buffer
 * @return {Buffer}
 *
 * @example
 * > keccak256(Buffer.from(''))
 <Buffer c5 d2 46 01 86 f7 23 3c 92 7e 7d b2 dc c7 03 c0 e5 00 b6 53 ca 82 27 3b 7b fa d8 04 5d 85 a4 70>
 */
function keccak256(buffer) {
  return keccak('keccak256').update(buffer).digest();
}

/**
 * Makes a checksum address
 *
 * > Note: support [EIP-55](https://github.com/ethereum/EIPs/blob/master/EIPS/eip-55.md)
 * > Note: not support [RSKIP60](https://github.com/rsksmart/RSKIPs/blob/master/IPs/RSKIP60.md) yet
 *
 * @deprecated Please use address.ethChecksumAddress
 * @param {string} address - Hex string
 * @return {string}
 *
 * @example
 * > checksumAddress('0x1b716c51381e76900ebaa7999a488511a4e1fd0a')
 "0x1B716c51381e76900EBAA7999A488511A4E1fD0a"
 */
function checksumAddress(address) {
  const string = address.toLowerCase().replace('0x', '');

  const hash = keccak256(Buffer.from(string)).toString('hex');
  const sequence = Object.entries(string).map(([index, char]) => {
    return parseInt(hash[index], 16) >= 8 ? char.toUpperCase() : char;
  });
  return `0x${sequence.join('')}`;
}

// ----------------------------------------------------------------------------
/**
 * gen a random buffer with `size` bytes.
 *
 * > Note: call `crypto.randomBytes`
 *
 * @param {number} size
 * @return {Buffer}
 *
 * @example
 * > randomBuffer(0)
 <Buffer >
 * > randomBuffer(1)
 <Buffer 33>
 * > randomBuffer(1)
 <Buffer 5a>
 */
function randomBuffer(size) {
  return crypto.randomBytes(size);
}

/**
 * Gen a random PrivateKey buffer.
 *
 * @param {Buffer} entropy
 * @return {Buffer}
 *
 * @example
 * > randomPrivateKey()
 <Buffer 23 fb 3b 2b 1f c9 36 8c a4 8e 5b dc c7 a9 e2 bd 67 81 43 3b f2 3a cc da da ff a9 dd dd b6 08 d4>
 * > randomPrivateKey()
 <Buffer e7 5b 68 fb f9 50 19 94 07 80 d5 13 2e 40 a7 f9 a1 b0 5d 72 c8 86 ca d1 c6 59 cd a6 bf 37 cb 73>

 * @example
 * > entropy = randomBuffer(32)
 * > randomPrivateKey(entropy)
 <Buffer 57 90 e8 3d 16 10 02 b9 a4 33 87 e1 6b cd 40 7e f7 22 b1 d8 94 ae 98 bf 76 a4 56 fb b6 0c 4b 4a>
 * > randomPrivateKey(entropy) // same `entropy`
 <Buffer 89 44 ef 31 d4 9c d0 25 9f b0 de 61 99 12 4a 21 57 43 d4 4b af ae ef ae e1 3a ba 05 c3 e6 ad 21>
 */
function randomPrivateKey(entropy = randomBuffer(32)) {
  if (!(Buffer.isBuffer(entropy) && entropy.length === 32)) {
    throw new Error(`entropy must be 32 length Buffer, got "${typeof entropy}"`);
  }

  const inner = keccak256(Buffer.concat([randomBuffer(32), entropy]));
  const middle = Buffer.concat([randomBuffer(32), inner, randomBuffer(32)]);
  return keccak256(middle);
}

/**
 * @param {Buffer} privateKey
 * @return {Buffer}
 */
function privateKeyToPublicKey(privateKey) {
  return secp256k1.publicKeyCreate(privateKey, false).slice(1);
}

/**
 * Get account address by public key.
 *
 * > Account address hex starts with '0x1'
 *
 * @param {Buffer|string} publicKey
 * @return {Buffer}
 *
 * @example
 * > publicKeyToAddress(Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 1]))
 <Buffer 4c 6f a3 22 12 5f a3 1a 42 cb dd a8 73 0d 4c f0 20 0d 72 db>
 */
function publicKeyToAddress(publicKey) {
  if (isHexString(publicKey)) publicKey = Buffer.from(publicKey.slice(2), 'hex');
  if (!Buffer.isBuffer(publicKey)) throw new Error('publicKey should be a buffer');
  if (publicKey.length === 65) publicKey = publicKey.slice(1);
  if (publicKey.length !== 64) throw new Error('publicKey length should be 64 or 65');
  const buffer = keccak256(publicKey).slice(-20);
  buffer[0] = (buffer[0] & 0x0f) | 0x10; // eslint-disable-line no-bitwise
  return buffer;
}

/**
 * Get address by private key.
 *
 * @param {Buffer} privateKey
 * @return {Buffer}
 *
 * @example
 * > privateKeyToAddress(Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 1]))
 <Buffer 0d b9 e0 02 85 67 52 28 8b ef 47 60 fa 67 94 ec 83 a8 53 b9>
 */
function privateKeyToAddress(privateKey) {
  return publicKeyToAddress(privateKeyToPublicKey(privateKey));
}

/**
 * Sign ecdsa
 *
 * @param {Buffer} hash
 * @param {Buffer} privateKey
 * @return {object} ECDSA signature object.
 * - r {Buffer}
 * - s {Buffer}
 * - v {number}
 *
 * @example
 * > privateKey = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 1]);
 * > buffer32 = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31])
 * > ecdsaSign(buffer32, privateKey)
 {
  r: <Buffer 21 ab b4 c3 fd 51 75 81 e6 c7 e7 e0 7f 40 4f a2 2c ba 8d 8f 71 27 0b 29 58 42 b8 3c 44 b5 a4 c6>,
  s: <Buffer 08 59 7b 69 8f 8f 3c c2 ba 0b 45 ee a7 7f 55 29 ad f9 5c a5 51 41 e7 9b 56 53 77 3d 00 5d 18 58>,
  v: 0
 }
 */
function ecdsaSign(hash, privateKey) {
  const sig = secp256k1.sign(hash, privateKey);
  return {
    r: sig.signature.slice(0, 32),
    s: sig.signature.slice(32, 64),
    v: sig.recovery,
  };
}

const SECP256K1_HALF_N = Buffer.from(
  '7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0',
  'hex',
);

function padScalar32(buf, name) {
  if (!Buffer.isBuffer(buf)) {
    throw new Error(`Invalid signature ${name}: expected Buffer`);
  }
  if (buf.length > 32) {
    throw new Error(`Invalid signature ${name} length ${buf.length}: expected at most 32 bytes`);
  }
  if (buf.length === 32) {
    return buf;
  }
  const padded = Buffer.alloc(32, 0);
  buf.copy(padded, 32 - buf.length);
  return padded;
}

/**
 * Recover ecdsa
 *
 * @param {Buffer} hash
 * @param {object} options
 * @param {Buffer} options.r
 * @param {Buffer} options.s
 * @param {number} options.v
 * @return {Buffer} publicKey
 *
 * @example
 * > privateKey = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 1])
 * > buffer32 = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31])
 * > privateKeyToAddress(privateKey)
 <Buffer 0d b9 e0 02 85 67 52 28 8b ef 47 60 fa 67 94 ec 83 a8 53 b9>
 * > publicKeyToAddress(ecdsaRecover(buffer32, ecdsaSign(buffer32, privateKey)))
 <Buffer 0d b9 e0 02 85 67 52 28 8b ef 47 60 fa 67 94 ec 83 a8 53 b9>
 */
function ecdsaRecover(hash, { r, s, v }) {
  if (v !== 0 && v !== 1) {
    throw new Error(`Invalid recovery id ${v}: expected 0 or 1`);
  }
  const rBuf = padScalar32(r, 'r');
  const sBuf = padScalar32(s, 's');
  if (Buffer.compare(sBuf, SECP256K1_HALF_N) > 0) {
    throw new Error('Invalid signature s: high-s value is not allowed');
  }
  const senderPublic = secp256k1.recover(hash, Buffer.concat([rBuf, sBuf]), v);
  return secp256k1.publicKeyConvert(senderPublic, false).slice(1);
}

// ----------------------------------------------------------------------------
// RFC 4122 version 4 UUID: set the version (4) and variant (10xx) bits
function uuidV4() {
  const bytes = randomBuffer(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // eslint-disable-line no-bitwise
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // eslint-disable-line no-bitwise
  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

/**
 *
 * @param {Buffer} privateKey
 * @param {string|Buffer} password
 * @return {object} - keystoreV3 object
 *
 * @example
 * > encrypt(Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'hex'), 'password')
 {
    version: 3,
    id: '0bb47ee0-aac3-a006-2717-03877afa15f0',
    address: '1cad0b19bb29d4674531d6f115237e16afce377c',
    crypto: {
      ciphertext: 'a8ec41d2440311ce897bacb6f7942f3235113fa17c4ae6732e032336038a8f73',
      cipherparams: { iv: '85b5e092c1c32129e3d27df8c581514d' },
      cipher: 'aes-128-ctr',
      kdf: 'scrypt',
      kdfparams: {
        dklen: 32,
        salt: 'b662f09bdf6751ac599219732609dceac430bc0629a7906eaa1451555f051ebc',
        n: 8192,
        r: 8,
        p: 1
      },
      mac: 'cc89df7ef6c27d284526a65cabf8e5042cdf1ec1aa4ee36dcf65b965fa34843d'
    }
  }
 */
function encrypt(privateKey, password) {
  const cipher = 'aes-128-ctr';
  const n = 8192;
  const r = 8;
  const p = 1;
  const dklen = 32;
  const salt = randomBuffer(32);
  const iv = randomBuffer(16);

  password = Buffer.from(password);
  const derived = scrypt(password, salt, n, r, p, dklen);
  const ciphertext = crypto.createCipheriv(cipher, derived.slice(0, 16), iv).update(privateKey);
  const mac = keccak256(Buffer.concat([derived.slice(16, 32), ciphertext]));
  const publicKey = privateKeyToPublicKey(privateKey);
  const address = keccak256(publicKey).slice(-20);

  return {
    version: 3,
    id: uuidV4(),
    address: address.toString('hex'),
    crypto: {
      ciphertext: ciphertext.toString('hex'),
      cipherparams: { iv: iv.toString('hex') },
      cipher,
      kdf: 'scrypt',
      kdfparams: { dklen, salt: salt.toString('hex'), n, r, p },
      mac: mac.toString('hex'),
    },
  };
}

// Constant-time Buffer comparison compatible with both Node.js and crypto-browserify
function timingSafeBufferEqual(a, b) {
  if (a.length !== b.length) {
    return false;
  }
  if (typeof crypto.timingSafeEqual === 'function') {
    return crypto.timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i]; // eslint-disable-line no-bitwise
  }
  return diff === 0;
}

const MIN_SCRYPT_N = 1024;
const MIN_SCRYPT_SALT_BYTES = 16;
const MAX_SCRYPT_DKLEN = 64;
const MAX_SCRYPT_N = 2 ** 20; // 1,048,576 (accepts standard geth N=262144 and stays within 32-bit int)
const MAX_SCRYPT_R = 64;
const MAX_SCRYPT_P = 64;
const MAX_SCRYPT_COST = 1024 * 1024 * 1024; // 1 GiB upper bound on combined memory/CPU work (128 * n * r * p)

/**
 * Decrypt account encrypt info.
 *
 * @param {object} keystoreV3
 * @param {number} keystoreV3.version
 * @param {string} [keystoreV3.address]
 * @param {object} keystoreV3.crypto
 * @param {string} keystoreV3.crypto.ciphertext
 * @param {object} keystoreV3.crypto.cipherparams
 * @param {string} keystoreV3.crypto.cipherparams.iv
 * @param {string} keystoreV3.crypto.cipher
 * @param {string} keystoreV3.crypto.kdf
 * @param {object} keystoreV3.crypto.kdfparams
 * @param {number} keystoreV3.crypto.kdfparams.dklen
 * @param {string} keystoreV3.crypto.kdfparams.salt
 * @param {number} keystoreV3.crypto.kdfparams.n
 * @param {number} keystoreV3.crypto.kdfparams.r
 * @param {number} keystoreV3.crypto.kdfparams.p
 * @param {string} keystoreV3.crypto.mac
 * @param {string|Buffer} password
 * @param {object} [options]
 * @param {boolean} [options.allowWeakKdf=false] - Allow decrypting keystores with scrypt `n < 1024` or `salt` shorter than 16 bytes
 * @return {Buffer} Buffer of private key
 *
 * @example
 * > decrypt({
    version: 3,
    id: '0bb47ee0-aac3-a006-2717-03877afa15f0',
    address: '1cad0b19bb29d4674531d6f115237e16afce377c',
    crypto: {
      ciphertext: 'a8ec41d2440311ce897bacb6f7942f3235113fa17c4ae6732e032336038a8f73',
      cipherparams: { iv: '85b5e092c1c32129e3d27df8c581514d' },
      cipher: 'aes-128-ctr',
      kdf: 'scrypt',
      kdfparams: {
        dklen: 32,
        salt: 'b662f09bdf6751ac599219732609dceac430bc0629a7906eaa1451555f051ebc',
        n: 8192,
        r: 8,
        p: 1
      },
      mac: 'cc89df7ef6c27d284526a65cabf8e5042cdf1ec1aa4ee36dcf65b965fa34843d'
    }
  }, 'password')
 <Buffer 01 23 45 67 89 ab cd ef 01 23 45 67 89 ab cd ef 01 23 45 67 89 ab cd ef 01 23 45 67 89 ab cd ef>
 */
function decrypt({
  version,
  address,
  crypto: {
    ciphertext,
    cipherparams: { iv },
    cipher,
    kdf,
    kdfparams: { dklen, salt, n, r, p },
    mac,
  },
}, password, options = {}) {
  const allowWeakKdf = Boolean(options && options.allowWeakKdf === true);

  if (version !== 3) {
    throw new Error('Not a valid V3 wallet');
  }
  if (address !== undefined && address !== null && address !== '' && typeof address !== 'string') {
    throw new Error(`Invalid keystore address type "${typeof address}", expected string`);
  }
  if (kdf !== 'scrypt') {
    throw new Error(`Unsupported kdf "${kdf}", only support "scrypt"`);
  }
  if (cipher !== 'aes-128-ctr') {
    throw new Error(`Unsupported cipher "${cipher}", only support "aes-128-ctr"`);
  }
  if (!Number.isInteger(dklen) || dklen < 32 || dklen > MAX_SCRYPT_DKLEN) {
    throw new Error(`Invalid kdfparams.dklen "${dklen}", must be an integer between 32 and ${MAX_SCRYPT_DKLEN}`);
  }
  if (
    !Number.isInteger(n) || n <= 1 || n > MAX_SCRYPT_N || (n & (n - 1)) !== 0 // eslint-disable-line no-bitwise
    || !Number.isInteger(r) || r <= 0 || r > MAX_SCRYPT_R
    || !Number.isInteger(p) || p <= 0 || p > MAX_SCRYPT_P
    || 128 * n * r * p > MAX_SCRYPT_COST
  ) {
    throw new Error('Invalid scrypt kdfparams');
  }
  if (!allowWeakKdf && n < MIN_SCRYPT_N) {
    throw new Error(
      `Weak scrypt kdfparams.n "${n}", minimum is ${MIN_SCRYPT_N} (pass { allowWeakKdf: true } to override)`,
    );
  }

  password = Buffer.from(password);
  ciphertext = Buffer.from(ciphertext, 'hex');
  iv = Buffer.from(iv, 'hex');
  salt = Buffer.from(salt, 'hex');
  mac = Buffer.from(mac, 'hex');

  if (!allowWeakKdf && salt.length < MIN_SCRYPT_SALT_BYTES) {
    throw new Error(
      `Weak scrypt kdfparams.salt length ${salt.length} bytes, minimum is ${MIN_SCRYPT_SALT_BYTES} bytes (pass { allowWeakKdf: true } to override)`,
    );
  }

  if (ciphertext.length !== 32) {
    throw new Error(`Invalid ciphertext length ${ciphertext.length}, expected 32 bytes`);
  }
  if (iv.length !== 16) {
    throw new Error(`Invalid iv length ${iv.length}, expected 16 bytes`);
  }
  if (mac.length !== 32) {
    throw new Error(`Invalid mac length ${mac.length}, expected 32 bytes`);
  }

  const derived = scrypt(password, salt, n, r, p, dklen);
  const derivedMac = keccak256(Buffer.concat([derived.slice(16, 32), ciphertext]));
  if (!timingSafeBufferEqual(derivedMac, mac)) {
    throw new Error('Key derivation failed, possibly wrong password!');
  }

  const decipher = crypto.createDecipheriv(cipher, derived.slice(0, 16), iv);
  const privateKey = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  if (privateKey.length !== 32) {
    throw new Error(`Invalid decrypted private key length ${privateKey.length}, expected 32 bytes`);
  }

  if (typeof address === 'string' && address.length > 0) {
    const expectedAddress = address.toLowerCase().replace(/^0x/, '');
    const publicKey = privateKeyToPublicKey(privateKey);
    const ethAddress = keccak256(publicKey).slice(-20).toString('hex');
    const cfxAddress = publicKeyToAddress(publicKey).toString('hex');
    if (expectedAddress !== ethAddress && expectedAddress !== cfxAddress) {
      throw new Error('Keystore address does not match decrypted private key');
    }
  }

  return privateKey;
}

module.exports = {
  keccak256,
  checksumAddress,

  randomBuffer,
  randomPrivateKey,
  privateKeyToPublicKey,
  publicKeyToAddress,
  privateKeyToAddress,
  ecdsaSign,
  ecdsaRecover,

  encrypt,
  decrypt,
};
