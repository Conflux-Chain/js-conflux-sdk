const { address, format } = require('../../src');

const MAINNET_ADDRESS = 'cfx:aak2rra2njvd77ezwjvx04kkds9fzagfe6ku8scz91';
const TESTNET_ADDRESS = 'cfxtest:aak2rra2njvd77ezwjvx04kkds9fzagfe6d5r8e957';
const mappedAddress = '0x12Bf6283CcF8Ad6ffA63f7Da63EDc217228d839A';

test('shorten', () => {
  expect(address.shortenCfxAddress(MAINNET_ADDRESS)).toEqual('cfx:aak...ku8scz91');
  expect(address.shortenCfxAddress(MAINNET_ADDRESS, true)).toEqual('cfx:aak...cz91');
  expect(address.shortenCfxAddress(TESTNET_ADDRESS)).toEqual('cfxtest:aak...e957');
  expect(address.shortenCfxAddress(TESTNET_ADDRESS, true)).toEqual('cfxtest:aak...e957');
});

test('cfxMappedEVMSpaceAddress', () => {
  expect(address.cfxMappedEVMSpaceAddress(MAINNET_ADDRESS)).toEqual(mappedAddress);
  expect(address.cfxMappedEVMSpaceAddress(TESTNET_ADDRESS)).toEqual(mappedAddress);
});

test('ethAddressToCfxAddress', () => {
  expect(address.ethAddressToCfxAddress('0xab716c51381e76900ebaa7999a488511a4e1fd0a'))
    .toEqual('0x1b716c51381e76900ebaa7999a488511a4e1fd0a');
  expect(address.ethAddressToCfxAddress('0xAB716c51381e76900EBAA7999A488511A4E1fD0a'))
    .toEqual('0x1b716c51381e76900ebaa7999a488511a4e1fd0a');
  expect(address.ethAddressToCfxAddress('0XAB716C51381E76900EBAA7999A488511A4E1FD0A'))
    .toEqual('0x1b716c51381e76900ebaa7999a488511a4e1fd0a');

  expect(() => address.ethAddressToCfxAddress('0x1234')).toThrow();
  expect(() => address.ethAddressToCfxAddress('')).toThrow();
  expect(() => address.ethAddressToCfxAddress('0xZZZ')).toThrow();
});

test('rejects base32 addresses with characters outside the CIP-37 alphabet', () => {
  const valid = format.address('0x1386b4185a223ef49592233b69291bbe5a80c527', 1029);
  const bodyStart = valid.indexOf(':') + 1;
  expect(address.isValidCfxAddress(valid)).toEqual(true);

  for (const char of ['i', 'l', 'o', 'q']) {
    for (let i = bodyStart; i < valid.length; i += 1) {
      const invalid = `${valid.slice(0, i)}${char}${valid.slice(i + 1)}`;
      expect(address.isValidCfxAddress(invalid)).toEqual(false);
      expect(() => format.address(invalid)).toThrow();
    }
  }
});

test('decodeCfxAddress returns hexAddress as Buffer', () => {
  const { hexAddress, netId, type } = address.decodeCfxAddress(MAINNET_ADDRESS);
  expect(Buffer.isBuffer(hexAddress)).toEqual(true);
  expect(hexAddress.toString('hex')).toEqual('1386b4185a223ef49592233b69291bbe5a80c527');
  expect(netId).toEqual(1029);
  expect(type).toEqual('user');
});
