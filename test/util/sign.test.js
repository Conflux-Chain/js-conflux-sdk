const lodash = require('lodash');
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
  expect(keystore.address).toEqual(format.hexAddress(ADDRESS).slice(2));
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

  // Legacy keystore with non-0x1 Ethereum-format address can still be decrypted
  const keyWithNon1Nibble = '0x0000000000000000000000000000000000000000000000000000000000000001';
  const ks2 = encrypt(format.hexBuffer(keyWithNon1Nibble), PASSWORD);
  const expectedCoreHex = privateKeyToAddress(format.hexBuffer(keyWithNon1Nibble)).toString('hex');
  const legacyEthHex = sign.keccak256(privateKeyToPublicKey(format.hexBuffer(keyWithNon1Nibble))).slice(-20).toString('hex');
  expect(ks2.address).toEqual(expectedCoreHex);
  expect(ks2.address.startsWith('1')).toEqual(true);
  expect(legacyEthHex.startsWith('1')).toEqual(false);
  expect(format.hex(decrypt({ ...ks2, address: legacyEthHex }, PASSWORD))).toEqual(keyWithNon1Nibble);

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

  // Accept Conflux 0x1-masked hex address and omitted address
  const cfxAddrHex = privateKeyToAddress(format.hexBuffer(KEY)).toString('hex');
  expect(format.hex(decrypt({ ...keystore, address: cfxAddrHex }, PASSWORD))).toEqual(KEY);
  expect(format.hex(decrypt({ ...keystore, address: `0x${cfxAddrHex.toUpperCase()}` }, PASSWORD))).toEqual(KEY);
  const { address: _omitted, ...noAddressKeystore } = keystore;
  expect(format.hex(decrypt(noAddressKeystore, PASSWORD))).toEqual(KEY);
});

test('decrypt falls back to bytewise constant-time comparison when crypto.timingSafeEqual is unavailable', () => {
  const crypto = require('crypto'); // eslint-disable-line global-require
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
