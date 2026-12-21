const crypto = require('crypto');
const { syncScrypt: scrypt } = require('scrypt-js');
const { Conflux, sign, CONST, PersonalMessage, Transaction, PrivateKeyAccount } = require('../src');
const BaseAccount = require('../src/wallet/Account');

const PRIVATE_KEY = '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const PUBLIC_KEY = '0x4646ae5047316b4230d0086c8acec687f00b1cd9d1dc634f6cb358ac0a9a8ffffe77b4dd0a4bfb95851f3b7355c781dd60f8418fc8a65d14907aff47c903a559';
const ADDRESS = 'cfxtest:aasm4c231py7j34fghntcfkdt2nm9xv1tu6jd3r1s7';
const PASSWORD = 'password';

const KEYSTORE = {
  version: 3,
  id: 'db029583-f1bd-41cc-aeb5-b2ed5b33227b',
  address: '1cad0b19bb29d4674531d6f115237e16afce377c',
  crypto: {
    ciphertext: '3198706577b0880234ecbb5233012a8ca0495bf2cfa2e45121b4f09434187aba',
    cipherparams: { iv: 'a9a1f9565fd9831e669e8a9a0ec68818' },
    cipher: 'aes-128-ctr',
    kdf: 'scrypt',
    kdfparams: {
      dklen: 32,
      salt: '3ce2d51bed702f2f31545be66fa73d1467d24686059776430df9508407b74231',
      n: 8192,
      r: 8,
      p: 1,
    },
    mac: 'cf73832f328f3d5d1e0ec7b0f9c220facf951e8bba86c9f26e706d2df1e34890',
  },
};

// ----------------------------------------------------------------------------
const conflux = new Conflux({
  networkId: CONST.TESTNET_ID,
});

afterEach(() => {
  conflux.wallet.clear();
});

// ----------------------------------------------------------------------------
test('set', async () => {
  const account = new BaseAccount(ADDRESS);

  conflux.wallet.set(ADDRESS, account);
  expect(conflux.wallet.has(ADDRESS)).toEqual(true);
  expect(conflux.wallet.has(ADDRESS)).toEqual(true);

//   const ERROR_ADDRESS = `${ADDRESS.substr(0, 20)}${ADDRESS.substr(20).toUpperCase()}`;
//   expect(() => conflux.wallet.set(ERROR_ADDRESS, account)).toThrow('checksum error');
});

test('set not BaseAccount', async () => {
  expect(() => conflux.wallet.set(ADDRESS, null)).toThrow('not instance of Account');

  let err;
  try {
    conflux.wallet.set(ADDRESS, PRIVATE_KEY);
  } catch (e) {
    err = e;
  }
  expect(err).toBeDefined();
  expect(err.message).toContain('not instance of Account');
  expect(err.message).toContain('got string');
  expect(err.message).not.toContain(PRIVATE_KEY);
  expect(err.message).not.toContain(PRIVATE_KEY.slice(2, 18));
});

test('set mismatched address', async () => {
  const account = new BaseAccount(ADDRESS);
  const otherAddress = 'cfxtest:aak2rra2njvd77ezwjvx04kkds9fzagfe6d5r8e957';

  expect(() => conflux.wallet.set(otherAddress, account)).toThrow('does not match account.address');
  expect(conflux.wallet.has(otherAddress)).toEqual(false);
});

test('set already exist', async () => {
  const account = new BaseAccount(ADDRESS);

  conflux.wallet.set(ADDRESS, account);
  expect(() => conflux.wallet.set(ADDRESS, account)).toThrow('already has account');

  conflux.wallet.delete(ADDRESS);
  conflux.wallet.set(ADDRESS, account);
  expect(conflux.wallet.has(ADDRESS)).toEqual(true);
});

test('addPrivateKey', async () => {
  const account = conflux.wallet.addPrivateKey(PRIVATE_KEY, CONST.TESTNET_ID);
  expect(conflux.wallet.has(ADDRESS)).toEqual(true);

  expect(account.privateKey).toEqual(PRIVATE_KEY);
  expect(account.publicKey).toEqual(PUBLIC_KEY);
  expect(account.address).toEqual(ADDRESS);
  expect(JSON.stringify(account)).toEqual(JSON.stringify(ADDRESS));
});

test('addPrivateKey does not leak malformed private key in error message', () => {
  const badKey = `${PRIVATE_KEY}\n`;
  let err;
  try {
    conflux.wallet.addPrivateKey(badKey);
  } catch (e) {
    err = e;
  }
  expect(err).toBeDefined();
  expect(err.message).toEqual('invalid private key format');
  expect(err.message).not.toContain(PRIVATE_KEY.slice(2, 18));
  expect(err.message).not.toContain(PRIVATE_KEY.slice(-16));
});

test('addKeystore', async () => {
  const account = conflux.wallet.addKeystore(KEYSTORE, PASSWORD, CONST.TESTNET_ID);
  expect(conflux.wallet.has(ADDRESS)).toEqual(true);

  expect(account.privateKey).toEqual(PRIVATE_KEY);
  expect(account.publicKey).toEqual(PUBLIC_KEY);
  expect(account.address).toEqual(ADDRESS);
});

test('PrivateKeyAccount.decrypt and wallet.addKeystore forward allowWeakKdf option', () => {
  const privateKey = Buffer.from(PRIVATE_KEY.slice(2), 'hex');
  const salt = Buffer.from('00112233', 'hex');
  const iv = Buffer.from('a9a1f9565fd9831e669e8a9a0ec68818', 'hex');
  const derived = scrypt(Buffer.from(PASSWORD), salt, 2, 8, 1, 32);
  const ciphertext = crypto.createCipheriv('aes-128-ctr', derived.slice(0, 16), iv).update(privateKey);
  const mac = sign.keccak256(Buffer.concat([derived.slice(16, 32), ciphertext]));

  const weakKeystore = {
    version: 3,
    id: 'db029583-f1bd-41cc-aeb5-b2ed5b33227b',
    address: '1cad0b19bb29d4674531d6f115237e16afce377c',
    crypto: {
      ciphertext: ciphertext.toString('hex'),
      cipherparams: { iv: iv.toString('hex') },
      cipher: 'aes-128-ctr',
      kdf: 'scrypt',
      kdfparams: { dklen: 32, salt: salt.toString('hex'), n: 2, r: 8, p: 1 },
      mac: mac.toString('hex'),
    },
  };

  expect(() => PrivateKeyAccount.decrypt(weakKeystore, PASSWORD, CONST.TESTNET_ID)).toThrow(/allowWeakKdf/);
  const decrypted = PrivateKeyAccount.decrypt(weakKeystore, PASSWORD, CONST.TESTNET_ID, { allowWeakKdf: true });
  expect(decrypted.privateKey).toEqual(PRIVATE_KEY);
  expect(decrypted.address).toEqual(ADDRESS);

  expect(() => conflux.wallet.addKeystore(weakKeystore, PASSWORD)).toThrow(/allowWeakKdf/);
  const added = conflux.wallet.addKeystore(weakKeystore, PASSWORD, { allowWeakKdf: true });
  expect(added.privateKey).toEqual(PRIVATE_KEY);
  expect(added.address).toEqual(ADDRESS);
  expect(conflux.wallet.has(ADDRESS)).toEqual(true);
});

test('addRandom', async () => {
  const account1 = conflux.wallet.addRandom();
  const account2 = conflux.wallet.addRandom();

  expect(account1.privateKey).not.toEqual(account2.privateKey);
  expect(account1.address).not.toEqual(account2.address);
});

test('addRandom same entropy', async () => {
  const entropy = Buffer.allocUnsafe(32);
  const account1 = conflux.wallet.addRandom(entropy);
  const account2 = conflux.wallet.addRandom(entropy);

  expect(account1.privateKey).not.toEqual(account2.privateKey);
  expect(account1.address).not.toEqual(account2.address);
});

// ----------------------------------------------------------------------------
test('account.encrypt', () => {
  const account1 = conflux.wallet.addPrivateKey(PRIVATE_KEY, CONST.TESTNET_ID);

  const keystore = account1.encrypt(PASSWORD);
  const account2 = account1.constructor.decrypt(keystore, PASSWORD, CONST.TESTNET_ID);

  expect(account1.privateKey).toEqual(account2.privateKey);
  expect(account1.address).toEqual(account2.address);
});

// ----------------------------------------------------------------------------
test('signTransaction', async () => {
  const account = conflux.wallet.addPrivateKey(PRIVATE_KEY, CONST.TESTNET_ID);

  const options = {
    nonce: 0,
    gasPrice: 100,
    gas: 10000,
    storageLimit: 10000,
    epochHeight: 100,
    chainId: 1,
  };

  const transaction = await account.signTransaction(options);
  expect(transaction.from).toEqual(ADDRESS);

  const { chainId, ...optionsWithoutChainId } = options;
  await expect(account.signTransaction(optionsWithoutChainId)).rejects.toThrow('`chainId` is required to sign a transaction');

  account.privateKey = sign.randomPrivateKey();
  await expect(account.signTransaction(options)).rejects.toThrow('Invalid sign transaction.from');
});

test('signMessage', async () => {
  const account = conflux.wallet.addPrivateKey(PRIVATE_KEY, CONST.TESTNET_ID);

  const message = await account.signMessage('Hello World');
  expect(message).toBeInstanceOf(PersonalMessage);
  expect(message.from).toEqual(ADDRESS);
  expect(message.hash).toEqual(PersonalMessage.personalHash('Hello World'));
  expect(message.signature).toEqual(PersonalMessage.sign(PRIVATE_KEY, 'Hello World'));
  expect(PersonalMessage.recover(message.signature, 'Hello World')).toEqual(PUBLIC_KEY);
});

test('signMessage signature cannot be replayed as a transaction signature', async () => {
  const account = conflux.wallet.addPrivateKey(PRIVATE_KEY, CONST.TESTNET_ID);

  const txOptions = {
    nonce: 0,
    gasPrice: 100,
    gas: 21000,
    to: 'cfxtest:aak2rra2njvd77ezwjvx04kkds9fzagfe6d5r8e957',
    value: '1000000000000000000000',
    storageLimit: 0,
    epochHeight: 100,
    chainId: CONST.TESTNET_ID,
  };

  const tx = new Transaction(txOptions);
  const unsignedRlp = tx.encode(false);
  const signedMsg = await account.signMessage(unsignedRlp);

  expect(signedMsg).toBeInstanceOf(PersonalMessage);
  expect(signedMsg.from).toEqual(ADDRESS);
  expect(PersonalMessage.recover(signedMsg.signature, unsignedRlp)).toEqual(PUBLIC_KEY);

  // Applying the signMessage signature to the transaction must NOT recover the victim's public key
  tx.r = signedMsg.r;
  tx.s = signedMsg.s;
  tx.v = signedMsg.v;
  expect(tx.recover()).not.toEqual(PUBLIC_KEY);

  const realSignedTx = await account.signTransaction(txOptions);
  expect(signedMsg.r).not.toEqual(realSignedTx.r);
  expect(signedMsg.s).not.toEqual(realSignedTx.s);
});
