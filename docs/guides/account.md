# Account

Account can be used to sign `Transaction` or `Message`. Wallet like Fluent can help you manage your accounts (privateKeys) and provide signing functions to you.
SDK also provide account manage and signing functions.

## Send transaction

```js
// If you want send transaction signed by your own private key, it's need add to wallet before you send transaction
const privateKey = '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';  // use your own private key
const account = conflux.wallet.addPrivateKey(privateKey);
await conflux.cfx.sendTransaction({
  from: account.address,
  to: 'cfxtest:xxxx',
  value: 100
});
```

## Random create

```js
// create through wallet
const account = conflux.wallet.addRandom();
// create though PrivateKeyAccount
const { PrivateKeyAccount } = require('js-conflux-sdk');
const networkId = 1;
const randomSeed = '0xfffff'; // any random buffer
const account = PrivateKeyAccount.random(randomSeed, networkId);
```

## Import keystore file

```js
const keystoreJson = {}; // read from keystore file
const account = conflux.wallet.addKeystore(keystoreJson, 'password');
```

## Export to keystore file

```js
const keystoreJson = account.encrypt('password');
```

## Sign message

Use `account.signMessage()` or `PersonalMessage` to sign arbitrary messages. Both apply the Conflux `personal_sign` prefix (`\x19Conflux Signed Message:\n<length>`) so message signatures cannot be replayed as transaction signatures.

```js
const { PersonalMessage } = require('js-conflux-sdk');
const privateKey = '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'; // privateKey
const account = conflux.wallet.addPrivateKey(privateKey);

// Sign via account (returns a PersonalMessage instance)
const signed = await account.signMessage('Hello World');
console.log(signed.signature, signed.hash, signed.from);

// Or sign and recover directly with PersonalMessage
const signatureHexStr = PersonalMessage.sign(privateKey, 'Hello World');
const publicKey = PersonalMessage.recover(signatureHexStr, 'Hello World');
```

> **Security Warning**: The low-level `Message.sign(privateKey, messageHash)` and `Message.recover(signature, messageHash)` utilities operate on raw 32-byte hashes without any prefix. Do **not** use `Message` to sign arbitrary or third-party-provided data, because a raw signature over an unsigned transaction's RLP bytes is a valid transaction signature.

## HD Wallet

If you want to use account from mnemonic, there is a independent package `@conflux-dev/hdwallet` can fulfill your requirements.

First step is install it by npm

```sh
$ npm install @conflux-dev/hdwallet
```

Then you can use it to get the private key and add it to conflux wallet.

```js
const { HDWallet } = require('@conflux-dev/hdwallet');

const mnemonic = 'faint also eye industry survey unhappy boil public lemon myself cube sense';
const rootNode = new HDWallet(mnemonic);

const privateKey0 = wallet.getPrivateKeyByIndex(0);
const account0 = conflux.wallet.addPrivateKey(privateKey0);
console.log(privateKey0.toString('hex'));
// 40d0f137665463584cc57fce2b761572a85d1cbf1601fc93d001c129b2a11c92
console.log(account0.address);
// cfxtest:aargrnff46pmuy2g1mmrntctkhr5mzamh6nmg361n0

const privateKey1 = wallet.getPrivateKey("m/44'/503'/0'/0/1");
const account1 = conflux.wallet.addPrivateKey(privateKey1);
```