const crypto = require('crypto');
const lodash = require('lodash');
const { syncScrypt: scrypt } = require('scrypt-js');
const { format, sign, CONST } = require('../../src');

const {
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
} = sign;

const KEY = '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const PUBLIC = '0x4646ae5047316b4230d0086c8acec687f00b1cd9d1dc634f6cb358ac0a9a8ffffe77b4dd0a4bfb95851f3b7355c781dd60f8418fc8a65d14907aff47c903a559';
const ADDRESS = 'cfxtest:aasm4c231py7j34fghntcfkdt2nm9xv1tu6jd3r1s7';
const PASSWORD = 'password';

test('checksumAddress', () => {
  expect(checksumAddress('0XFB6916095CA1DF60BB79CE92CE3EA74C37C5D359'))
    .toEqual('0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359');

  expect(checksumAddress('0xfb6916095ca1df60bb79ce92ce3ea74c37c5d359'))
    .toEqual('0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359');
});

test('randomBuffer', () => {
  const buffer1 = randomBuffer(32);
  const buffer2 = randomBuffer(32);

  expect(buffer1.length).toEqual(32);
  expect(format.hex(buffer1).length).toEqual(2 + 64);
  expect(buffer1.equals(buffer2)).toEqual(false); // almost impossible
});

test('randomPrivateKey', () => {
  const key1 = format.privateKey(randomPrivateKey());
  const key2 = format.privateKey(randomPrivateKey());
  expect(key1).not.toEqual(key2); // almost impossible

  const entropy = format.hexBuffer('0x0123456789012345678901234567890123456789012345678901234567890123');
  const key3 = format.privateKey(randomPrivateKey(entropy));
  const key4 = format.privateKey(randomPrivateKey(entropy));
  expect(key3).not.toEqual(key4); // almost impossible

  const entropyInvalid = format.hexBuffer('0x0123456789');
  expect(() => randomPrivateKey(entropyInvalid)).toThrow('entropy must be 32 length Buffer');
});

test('privateKeyToPublicKey', () => {
  const publicKey = format.publicKey(privateKeyToPublicKey(format.hexBuffer(KEY)));
  expect(publicKey).toEqual(PUBLIC);
});

test('publicKeyToAddress', () => {
  const address = format.address(publicKeyToAddress(format.hexBuffer(PUBLIC)), CONST.TESTNET_ID);
  expect(address).toEqual(ADDRESS);
});

test('privateKeyToAddress', () => {
  const address = format.address(privateKeyToAddress(format.hexBuffer(KEY)), CONST.TESTNET_ID);
  expect(address).toEqual(ADDRESS);
});

test('encrypt and decrypt', () => {
  const keystore = encrypt(format.hexBuffer(KEY), PASSWORD);

  expect(keystore.version).toEqual(3);
  expect(lodash.isString(keystore.id)).toEqual(true);
  expect(/^[0-9a-f]{40}$/.test(keystore.address)).toEqual(true);
  expect(lodash.isPlainObject(keystore.crypto)).toEqual(true);
  expect(/^[0-9a-f]{64}$/.test(keystore.crypto.ciphertext)).toEqual(true);

  expect(lodash.isPlainObject(keystore.crypto.cipherparams)).toEqual(true);
  expect(/^[0-9a-f]{32}$/.test(keystore.crypto.cipherparams.iv)).toEqual(true);
  expect(keystore.crypto.cipher).toEqual('aes-128-ctr');
  expect(keystore.crypto.kdf).toEqual('scrypt');
  expect(lodash.isPlainObject(keystore.crypto.kdfparams)).toEqual(true);
  expect(keystore.crypto.kdfparams.dklen).toEqual(32);
  expect(/^[0-9a-f]{64}$/.test(keystore.crypto.kdfparams.salt)).toEqual(true);
  expect(keystore.crypto.kdfparams.n).toEqual(8192);
  expect(keystore.crypto.kdfparams.r).toEqual(8);
  expect(keystore.crypto.kdfparams.p).toEqual(1);
  expect(/^[0-9a-f]{64}$/.test(keystore.crypto.mac)).toEqual(true);

  const key = format.hex(decrypt(keystore, PASSWORD));
  expect(key).toEqual(KEY);

  expect(() => decrypt(keystore, 'WRONG_PASSWORD')).toThrow('Key derivation failed, possibly wrong password!');
});

test('ecdsaSign and ecdsaRecover', () => {
  const hash = randomBuffer(32);
  const { r, s, v } = ecdsaSign(hash, format.hexBuffer(KEY));

  expect(r.length).toEqual(32);
  expect(s.length).toEqual(32);
  expect(Number.isInteger(v)).toEqual(true);

  const publicKey = ecdsaRecover(hash, { r, s, v });
  const address = format.address(publicKeyToAddress(publicKey), CONST.TESTNET_ID);
  expect(address).toEqual(ADDRESS);
});

test('ecdsaRecover validates r, s, v and pads short r/s', () => {
  const SECP256K1_N = BigInt('0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141');
  const privKey = format.hexBuffer(KEY);

  // Find a signature whose r or s has a leading 0x00 byte so stripping it yields < 32 bytes
  let shortSig = null;
  let shortHash = null;
  for (let i = 0; i < 1000; i += 1) {
    const hash = sign.keccak256(Buffer.from(`short-sig-${i}`));
    const sig = ecdsaSign(hash, privKey);
    if (sig.r[0] === 0 || sig.s[0] === 0) {
      shortSig = sig;
      shortHash = hash;
      break;
    }
  }
  expect(shortSig).not.toBeNull();

  const stripLeadingZeros = buf => {
    let idx = 0;
    while (idx < buf.length && buf[idx] === 0) {
      idx += 1;
    }
    return buf.slice(idx);
  };

  const expectedPub = format.publicKey(ecdsaRecover(shortHash, shortSig));
  const strippedR = stripLeadingZeros(shortSig.r);
  const strippedS = stripLeadingZeros(shortSig.s);
  expect(strippedR.length < 32 || strippedS.length < 32).toEqual(true);
  expect(format.publicKey(ecdsaRecover(shortHash, { r: strippedR, s: strippedS, v: shortSig.v }))).toEqual(expectedPub);

  // Use a standard signature for malformed input checks
  const hash = sign.keccak256(Buffer.from('validation-test'));
  const { r, s, v } = ecdsaSign(hash, privKey);

  // Reject 31-byte r + 33-byte s (and vice versa) even though concatenated length is 64
  const r31 = r.slice(1);
  const s33 = Buffer.concat([Buffer.from([r[0]]), s]);
  expect(r31.length + s33.length).toEqual(64);
  expect(() => ecdsaRecover(hash, { r: r31, s: s33, v })).toThrow();

  const r33 = Buffer.concat([r, Buffer.from([s[0]])]);
  const s31 = s.slice(1);
  expect(r33.length + s31.length).toEqual(64);
  expect(() => ecdsaRecover(hash, { r: r33, s: s31, v })).toThrow();

  // Reject non-Buffer r or s
  expect(() => ecdsaRecover(hash, { r: r.toString('hex'), s, v })).toThrow();
  expect(() => ecdsaRecover(hash, { r, s: null, v })).toThrow();

  // Reject zero r or s
  expect(() => ecdsaRecover(hash, { r: Buffer.alloc(0), s, v })).toThrow();
  expect(() => ecdsaRecover(hash, { r, s: Buffer.alloc(0), v })).toThrow();
  expect(() => ecdsaRecover(hash, { r: Buffer.alloc(32, 0), s, v })).toThrow();
  expect(() => ecdsaRecover(hash, { r, s: Buffer.alloc(32, 0), v })).toThrow();

  // Reject invalid v (must be strictly 0 or 1)
  expect(() => ecdsaRecover(hash, { r, s, v: 2 })).toThrow();
  expect(() => ecdsaRecover(hash, { r, s, v: 3 })).toThrow();
  expect(() => ecdsaRecover(hash, { r, s, v: -1 })).toThrow();
  expect(() => ecdsaRecover(hash, { r, s, v: 27 })).toThrow();
  expect(() => ecdsaRecover(hash, { r, s, v: '0' })).toThrow();
  expect(() => ecdsaRecover(hash, { r, s, v: undefined })).toThrow();

  // Reject high-s signature (s' = n - s, v' = v ^ 1)
  const sVal = BigInt(`0x${s.toString('hex')}`);
  const highS = Buffer.from((SECP256K1_N - sVal).toString(16).padStart(64, '0'), 'hex');
  const flippedV = v === 0 ? 1 : 0;
  expect(() => ecdsaRecover(hash, { r, s: highS, v: flippedV })).toThrow();
});

test('encrypt uses an RFC 4122 version 4 uuid as keystore id', () => {
  for (let i = 0; i < 20; i += 1) {
    const { id } = encrypt(format.hexBuffer(KEY), PASSWORD);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  }
});

test('decrypt validates keystore V3 parameters and address consistency', () => {
  const keystore = encrypt(format.hexBuffer(KEY), PASSWORD);

  // Reject dklen < 32 (prevents password-independent MAC bypass when dklen <= 16)
  const forgedMac = sign.keccak256(Buffer.from(keystore.crypto.ciphertext, 'hex')).toString('hex');
  const dklen16Keystore = {
    ...keystore,
    crypto: {
      ...keystore.crypto,
      kdfparams: { ...keystore.crypto.kdfparams, dklen: 16 },
      mac: forgedMac,
    },
  };
  expect(() => decrypt(dklen16Keystore, 'totally-wrong-password')).toThrow('Invalid kdfparams.dklen');

  const dklen17Keystore = {
    ...keystore,
    crypto: {
      ...keystore.crypto,
      kdfparams: { ...keystore.crypto.kdfparams, dklen: 17 },
    },
  };
  expect(() => decrypt(dklen17Keystore, PASSWORD)).toThrow('Invalid kdfparams.dklen');

  // Reject unsupported cipher
  const gcmKeystore = {
    ...keystore,
    crypto: { ...keystore.crypto, cipher: 'aes-128-gcm' },
  };
  expect(() => decrypt(gcmKeystore, PASSWORD)).toThrow('Unsupported cipher');

  // Reject invalid scrypt params (non-power-of-2, excessive dklen / n / r / p / memory)
  const hugeDklenKeystore = {
    ...keystore,
    crypto: {
      ...keystore.crypto,
      kdfparams: { ...keystore.crypto.kdfparams, dklen: 1000000 },
    },
  };
  expect(() => decrypt(hugeDklenKeystore, PASSWORD)).toThrow('Invalid kdfparams.dklen');

  const badNKeystore = {
    ...keystore,
    crypto: {
      ...keystore.crypto,
      kdfparams: { ...keystore.crypto.kdfparams, n: 3 },
    },
  };
  expect(() => decrypt(badNKeystore, PASSWORD)).toThrow('Invalid scrypt kdfparams');

  const hugeNKeystore = {
    ...keystore,
    crypto: {
      ...keystore.crypto,
      kdfparams: { ...keystore.crypto.kdfparams, n: 2 ** 21 },
    },
  };
  expect(() => decrypt(hugeNKeystore, PASSWORD)).toThrow('Invalid scrypt kdfparams');

  const hugePKeystore = {
    ...keystore,
    crypto: {
      ...keystore.crypto,
      kdfparams: { ...keystore.crypto.kdfparams, p: 1000 },
    },
  };
  expect(() => decrypt(hugePKeystore, PASSWORD)).toThrow('Invalid scrypt kdfparams');

  const excessiveMemKeystore = {
    ...keystore,
    crypto: {
      ...keystore.crypto,
      kdfparams: { ...keystore.crypto.kdfparams, n: 2 ** 20, r: 64 },
    },
  };
  expect(() => decrypt(excessiveMemKeystore, PASSWORD)).toThrow('Invalid scrypt kdfparams');

  const excessiveCpuWorkKeystore = {
    ...keystore,
    crypto: {
      ...keystore.crypto,
      kdfparams: { ...keystore.crypto.kdfparams, n: 2 ** 20, r: 8, p: 64 },
    },
  };
  expect(() => decrypt(excessiveCpuWorkKeystore, PASSWORD)).toThrow('Invalid scrypt kdfparams');

  // Reject invalid ciphertext / iv / mac lengths
  const emptyCiphertextKeystore = {
    ...keystore,
    crypto: { ...keystore.crypto, ciphertext: '' },
  };
  expect(() => decrypt(emptyCiphertextKeystore, PASSWORD)).toThrow('Invalid ciphertext length');

  const shortCiphertextKeystore = {
    ...keystore,
    crypto: { ...keystore.crypto, ciphertext: '001122' },
  };
  expect(() => decrypt(shortCiphertextKeystore, PASSWORD)).toThrow('Invalid ciphertext length');

  const badIvKeystore = {
    ...keystore,
    crypto: {
      ...keystore.crypto,
      cipherparams: { iv: '001122' },
    },
  };
  expect(() => decrypt(badIvKeystore, PASSWORD)).toThrow('Invalid iv length');

  const badMacKeystore = {
    ...keystore,
    crypto: { ...keystore.crypto, mac: '001122' },
  };
  expect(() => decrypt(badMacKeystore, PASSWORD)).toThrow('Invalid mac length');

  // Reject mismatched keystore.address
  const mismatchedAddrKeystore = {
    ...keystore,
    address: '0000000000000000000000000000000000000000',
  };
  expect(() => decrypt(mismatchedAddrKeystore, PASSWORD)).toThrow('Keystore address does not match decrypted private key');

  // Accept Conflux 0x1-masked hex address and omitted/null/empty address
  const cfxAddrHex = privateKeyToAddress(format.hexBuffer(KEY)).toString('hex');
  expect(format.hex(decrypt({ ...keystore, address: cfxAddrHex }, PASSWORD))).toEqual(KEY);
  expect(format.hex(decrypt({ ...keystore, address: `0x${cfxAddrHex.toUpperCase()}` }, PASSWORD))).toEqual(KEY);
  const { address: _omitted, ...noAddressKeystore } = keystore;
  expect(format.hex(decrypt(noAddressKeystore, PASSWORD))).toEqual(KEY);
  expect(format.hex(decrypt({ ...keystore, address: null }, PASSWORD))).toEqual(KEY);
  expect(format.hex(decrypt({ ...keystore, address: '' }, PASSWORD))).toEqual(KEY);

  // Reject non-string keystore.address
  expect(() => decrypt({ ...keystore, address: 123 }, PASSWORD)).toThrow('Invalid keystore address');
  expect(() => decrypt({ ...keystore, address: {} }, PASSWORD)).toThrow('Invalid keystore address');
});

function buildKeystore({
  privateKeyHex = KEY,
  password = PASSWORD,
  n = 1024,
  r = 8,
  p = 1,
  dklen = 32,
  saltHex = '3ce2d51bed702f2f31545be66fa73d1467d24686059776430df9508407b74231',
}) {
  const privateKey = format.hexBuffer(privateKeyHex);
  const salt = Buffer.from(saltHex, 'hex');
  const iv = Buffer.from('a9a1f9565fd9831e669e8a9a0ec68818', 'hex');
  const derived = scrypt(Buffer.from(password), salt, n, r, p, dklen);
  const ciphertext = crypto.createCipheriv('aes-128-ctr', derived.slice(0, 16), iv).update(privateKey);
  const mac = sign.keccak256(Buffer.concat([derived.slice(16, 32), ciphertext]));
  const publicKey = privateKeyToPublicKey(privateKey);
  const address = sign.keccak256(publicKey).slice(-20).toString('hex');

  return {
    version: 3,
    id: 'db029583-f1bd-41cc-aeb5-b2ed5b33227b',
    address,
    crypto: {
      ciphertext: ciphertext.toString('hex'),
      cipherparams: { iv: iv.toString('hex') },
      cipher: 'aes-128-ctr',
      kdf: 'scrypt',
      kdfparams: { dklen, salt: saltHex, n, r, p },
      mac: mac.toString('hex'),
    },
  };
}

test('decrypt rejects weak scrypt parameters by default and allows opt-in via allowWeakKdf', () => {
  const weakNKeystore = buildKeystore({ n: 2 });
  expect(() => decrypt(weakNKeystore, PASSWORD)).toThrow(/allowWeakKdf/);
  expect(format.hex(decrypt(weakNKeystore, PASSWORD, { allowWeakKdf: true }))).toEqual(KEY);

  const emptySaltKeystore = buildKeystore({ n: 1024, saltHex: '' });
  expect(() => decrypt(emptySaltKeystore, PASSWORD)).toThrow(/allowWeakKdf/);
  expect(format.hex(decrypt(emptySaltKeystore, PASSWORD, { allowWeakKdf: true }))).toEqual(KEY);

  const shortSaltKeystore = buildKeystore({ n: 1024, saltHex: '00112233445566778899aabbccddeeff'.slice(0, 30) });
  expect(() => decrypt(shortSaltKeystore, PASSWORD)).toThrow(/allowWeakKdf/);
  expect(format.hex(decrypt(shortSaltKeystore, PASSWORD, { allowWeakKdf: true }))).toEqual(KEY);

  // Boundary: n = 1024 and 16-byte salt is accepted by default
  const minValidKeystore = buildKeystore({ n: 1024, saltHex: '00112233445566778899aabbccddeeff' });
  expect(format.hex(decrypt(minValidKeystore, PASSWORD))).toEqual(KEY);
});

test('decrypt falls back to bytewise constant-time comparison when crypto.timingSafeEqual is unavailable', () => {
  const keystore = encrypt(format.hexBuffer(KEY), PASSWORD);
  const original = crypto.timingSafeEqual;

  try {
    crypto.timingSafeEqual = undefined;
    expect(format.hex(decrypt(keystore, PASSWORD))).toEqual(KEY);
    expect(() => decrypt(keystore, 'WRONG_PASSWORD')).toThrow('Key derivation failed, possibly wrong password!');
  } finally {
    crypto.timingSafeEqual = original;
  }
});
