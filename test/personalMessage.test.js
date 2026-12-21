const { PersonalMessage, sign, format } = require('../src');

const KEY = '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const PUBLIC = '0x4646ae5047316b4230d0086c8acec687f00b1cd9d1dc634f6cb358ac0a9a8ffffe77b4dd0a4bfb95851f3b7355c781dd60f8418fc8a65d14907aff47c903a559';
const ADDRESS = 'cfxtest:aasm4c231py7j34fghntcfkdt2nm9xv1tu6jd3r1s7';
const NET_ID = 1;
const message = 'Hello World';

test('new PersonalMessage(string)', () => {
  const messageBuf = Buffer.from(message);
  const msg = new PersonalMessage(message);
  const personalMsg = msg._prefix + messageBuf.length + message;
  expect(msg.hash).toEqual(format.hex(sign.keccak256(personalMsg)));
  expect(msg.message).toEqual(personalMsg);
  expect(msg._originMsg).toEqual(message);
  expect(msg._personalMsg).toEqual(personalMsg);
  msg.sign(KEY, NET_ID);
  expect(msg.signature).toEqual(PersonalMessage.sign(KEY, message));
  expect(msg.from).toEqual(ADDRESS);
});

test('PersonalMessage.sign/recover', () => {
  const sig = '0xd72ea2020802d6dfce0d49fc1d92a16b43baa58fc152d6f437d852a014e0c5740b3563375b0b844a835be4f1521b4ae2a691048622f70026e0470acc5351043a01';
  expect(PersonalMessage.sign(KEY, message)).toEqual(sig);
  expect(PersonalMessage.recover(sig, message)).toEqual(PUBLIC);
});

test('PersonalMessage preserves raw bytes without lossy UTF-8 conversion (Buffer)', () => {
  const m1 = Buffer.from([0x80]);
  const m2 = Buffer.from([0x81]);
  const expectedBuf1 = Buffer.concat([Buffer.from('\x19Conflux Signed Message:\n1'), m1]);
  const expectedBuf2 = Buffer.concat([Buffer.from('\x19Conflux Signed Message:\n1'), m2]);

  expect(PersonalMessage.personalMessageBuffer(m1)).toEqual(expectedBuf1);
  expect(PersonalMessage.personalMessageBuffer(m2)).toEqual(expectedBuf2);

  const h1 = PersonalMessage.personalHash(m1);
  const h2 = PersonalMessage.personalHash(m2);
  expect(h1).toEqual(format.hex(sign.keccak256(expectedBuf1)));
  expect(h2).toEqual(format.hex(sign.keccak256(expectedBuf2)));
  expect(h1).not.toEqual(h2);

  const sig1 = PersonalMessage.sign(KEY, m1);
  expect(PersonalMessage.recover(sig1, m1)).toEqual(PUBLIC);
  expect(PersonalMessage.recover(sig1, m2)).not.toEqual(PUBLIC);

  const msg1 = new PersonalMessage(m1);
  const msg2 = new PersonalMessage(m2);
  expect(msg1.hash).toEqual(h1);
  expect(msg2.hash).toEqual(h2);
  expect(msg1.hash).not.toEqual(msg2.hash);
  msg1.sign(KEY, NET_ID);
  expect(msg1.signature).toEqual(sig1);
  expect(msg1.from).toEqual(ADDRESS);
});

test('PersonalMessage preserves raw bytes without lossy UTF-8 conversion (hex string)', () => {
  const hex1 = `0x${'80'.repeat(32)}`;
  const hex2 = `0x${'ff'.repeat(32)}`;

  const h1 = PersonalMessage.personalHash(hex1);
  const h2 = PersonalMessage.personalHash(hex2);
  expect(h1).not.toEqual(h2);

  const sig1 = PersonalMessage.sign(KEY, hex1);
  expect(PersonalMessage.recover(sig1, hex1)).toEqual(PUBLIC);
  expect(PersonalMessage.recover(sig1, hex2)).not.toEqual(PUBLIC);

  const msg1 = new PersonalMessage(hex1);
  const msg2 = new PersonalMessage(hex2);
  expect(msg1.hash).toEqual(h1);
  expect(msg2.hash).toEqual(h2);
  expect(msg1.hash).not.toEqual(msg2.hash);
});

test('PersonalMessage.recoverPortalPersonalSign', () => {
  const portalSig = '0x5f8499879ce281ff083f5716de68ab6d05b176edbb27b6c5882ab482dc00478e33679f15a30bc60510faab49c2bd0bf883ad0a45ad3160e424b35cddcc1ee85d1c';
  const expectedPub = '0x41f3b66efde8121599072d1c215c88682f491c4f9e3b2345667a3f9f4adb8449b3de23832f435f4d923872ed043449ee7843a0bfc3594c46c982ab5297009f78';
  expect(PersonalMessage.recoverPortalPersonalSign(portalSig, 'Hello World')).toEqual(expectedPub);
  expect(() => PersonalMessage.recoverPortalPersonalSign(`${portalSig}00`, 'Hello World')).toThrow();
});
