const EventEmitter = require('events');
const { Conflux, format } = require('../../src');
const { valueCoder } = require('../../src/contract/abi');
const FunctionCoder = require('../../src/contract/method/FunctionCoder');
const EventCoder = require('../../src/contract/event/EventCoder');
const namedTuple = require('../../src/util/namedTuple');
const PendingTransaction = require('../../src/subscribe/PendingTransaction');

const CONTRACT_ADDR = 'cfxtest:achc8nxj7r451c223m18w2dwjnmhkd6rxa2gc31euw';
const OTHER_ADDR = 'cfxtest:aak2rra2njvd77ezwjvx04kkds9fzagfe6d5r8e957';

describe('BytesCoder.encodeTopic (fixed vs dynamic bytes)', () => {
  test('fixed bytesN right-pads to 32 bytes instead of hashing and accepts hex strings', () => {
    const coder = valueCoder({ type: 'bytes4' });
    expect(format.hex(coder.encodeTopic('0xdeadbeef')))
      .toBe('0xdeadbeef00000000000000000000000000000000000000000000000000000000');
    expect(format.hex(coder.encodeTopic(Buffer.from('deadbeef', 'hex'))))
      .toBe('0xdeadbeef00000000000000000000000000000000000000000000000000000000');
    expect(() => coder.encodeTopic('0xdead')).toThrow(/length not match/);
  });

  test('dynamic bytes hashes Buffer or hex string with keccak256', () => {
    const coder = valueCoder({ type: 'bytes' });
    const expected = format.keccak256(Buffer.from('deadbeef', 'hex'));
    expect(format.hex(coder.encodeTopic('0xdeadbeef'))).toBe(expected);
    expect(format.hex(coder.encodeTopic(Buffer.from('deadbeef', 'hex')))).toBe(expected);
  });
});

describe('NamedTuple and FunctionCoder safety with reserved/length names', () => {
  test('field named length does not shadow Array.length or break decodeOutputs', () => {
    const Tuple = namedTuple('length', 'value');
    const t = new Tuple(100n, 200n);
    expect(t.length).toBe(2);
    expect([...t]).toEqual([100n, 200n]);
    expect(t.toObject()).toEqual({ length: 100n, value: 200n });

    const fn = new FunctionCoder({
      name: 'getInfo',
      inputs: [],
      outputs: [
        { name: 'length', type: 'uint256' },
        { name: 'value', type: 'uint256' },
      ],
    });
    const encoded = format.hex(fn.outputCoder.encode([0n, 42n]));
    const decoded = fn.decodeOutputs(encoded);
    expect(Array.isArray(decoded)).toBe(true);
    expect(decoded.length).toBe(2);
    expect(decoded[0]).toBe(0n);
    expect(decoded[1]).toBe(42n);
    expect(decoded.toObject()).toEqual({ length: 0n, value: 42n });
  });

  test('prototype keys do not pollute NamedTuple lookups', () => {
    const Tuple = namedTuple('__proto__', 'toString', 'ok');
    const t = new Tuple('a', 'b', 'c');
    expect(typeof t.toString).toBe('function');
    expect(t.ok).toBe('c');
    expect(t[0]).toBe('a');
    expect(t[1]).toBe('b');
    expect(t.toObject()).toEqual({ toString: 'b', ok: 'c' });
  });
});

describe('EventCoder duplicate non-indexed parameter names', () => {
  test('decodes positional values accurately when non-indexed params share a name', () => {
    const coder = new EventCoder({
      name: 'Dup',
      anonymous: false,
      inputs: [
        { name: 'val', type: 'uint256', indexed: false },
        { name: 'val', type: 'uint256', indexed: false },
      ],
    });
    const data = format.hex(coder.dataCoder.encode([1n, 2n]));
    const decoded = coder.decodeLog({ topics: [coder.signature], data });
    expect(decoded[0]).toBe(1n);
    expect(decoded[1]).toBe(2n);
  });
});

describe('MethodTransaction missing or undefined target protection', () => {
  const abi = [
    {
      type: 'function',
      name: 'ping',
      inputs: [],
      outputs: [{ type: 'uint256' }],
    },
  ];

  test('throws when calling or sending on a contract without an address', async () => {
    const conflux = new Conflux({ networkId: 1 });
    const contract = conflux.Contract({ abi });
    expect(() => contract.ping().sendTransaction({ from: OTHER_ADDR })).toThrow(/Contract address is not set/);
    await expect(contract.ping().call()).rejects.toThrow(/Contract address is not set/);
    expect(() => contract.ping().populateTransaction({ from: OTHER_ADDR })).toThrow(/Contract address is not set/);
  });

  test('does not let options.to=undefined or options.data=undefined overwrite method target/data', async () => {
    const conflux = new Conflux({ networkId: 1 });
    let captured;
    conflux.cfx.call = async opts => {
      captured = opts;
      return `0x${'0'.repeat(63)}1`;
    };
    const contract = conflux.Contract({ abi, address: CONTRACT_ADDR });
    const res = await contract.ping().call({ to: undefined, data: undefined });
    expect(res).toBe(1n);
    expect(captured.to).toBe(CONTRACT_ADDR);
    expect(captured.data).toBe(contract.ping().data);
  });

  test('rejects explicit to=null and attach(null) on a non-constructor method call', () => {
    const conflux = new Conflux({ networkId: 1 });
    const contract = conflux.Contract({ abi, address: CONTRACT_ADDR });
    expect(() => contract.ping().sendTransaction({ from: OTHER_ADDR, to: null })).toThrow(/Cannot set `to` to null/);

    contract.attach(null);
    expect(() => contract.ping().sendTransaction({ from: OTHER_ADDR })).toThrow(/Cannot set `to` to null/);
  });

  test('ignores __proto__ own key in options without mutating prototype', async () => {
    const conflux = new Conflux({ networkId: 1 });
    let captured;
    conflux.cfx.call = async opts => {
      captured = opts;
      return `0x${'0'.repeat(63)}1`;
    };
    const contract = conflux.Contract({ abi, address: CONTRACT_ADDR });
    const jsonOpts = JSON.parse('{"__proto__":{"polluted":true}}');
    await contract.ping().call(jsonOpts);
    expect(captured.polluted).toBeUndefined();
    expect(Object.getPrototypeOf(captured)).toBe(Object.prototype);
  });
});

describe('LogFilter address verification & PendingTransaction.mined hash check', () => {
  const abi = [
    {
      type: 'event',
      name: 'Ping',
      anonymous: false,
      inputs: [{ name: 'n', type: 'uint256', indexed: false }],
    },
  ];

  test('LogFilter.getLogs rejects spoofed logs from another contract address and preserves address on undefined', async () => {
    const conflux = new Conflux({ networkId: 1 });
    const contract = conflux.Contract({ abi, address: CONTRACT_ADDR });
    const topic0 = contract.Ping.signature;
    const data = `0x${'0'.repeat(63)}5`;

    let receivedFilter;
    conflux.cfx.getLogs = async filter => {
      receivedFilter = filter;
      return [{ address: OTHER_ADDR, topics: [topic0], data }];
    };

    await expect(contract.Ping(null).getLogs({ address: undefined })).rejects.toThrow(/does not match filter address/);
    expect(receivedFilter.address).toEqual([CONTRACT_ADDR]);
  });

  test('LogFilter.getLogs rejects logs with missing address and supports Buffer filter addresses', async () => {
    const conflux = new Conflux({ networkId: 1 });
    const contract = conflux.Contract({ abi, address: CONTRACT_ADDR });
    const topic0 = contract.Ping.signature;
    const data = `0x${'0'.repeat(63)}5`;

    conflux.cfx.getLogs = async () => [{ topics: [topic0], data }];
    await expect(contract.Ping(null).getLogs()).rejects.toThrow(/does not match filter address/);

    const addrBuf = format.hexBuffer(format.hexAddress(CONTRACT_ADDR));
    conflux.cfx.getLogs = async () => [{ address: CONTRACT_ADDR, topics: [topic0], data }];
    const logs = await contract.Ping(null).getLogs({ address: addrBuf });
    expect(logs.length).toBe(1);
    expect(logs[0].arguments.n).toBe(5n);
  });

  test('LogFilter.subscribeLogs blocks mismatched logs from reaching caller data listeners and forwards valid logs & revert', async () => {
    const conflux = new Conflux({ networkId: 1 });
    const contract = conflux.Contract({ abi, address: CONTRACT_ADDR });
    const topic0 = contract.Ping.signature;
    const data = `0x${'0'.repeat(63)}5`;

    const fakeSub = new EventEmitter();
    fakeSub.id = '0xsub1';
    conflux.subscribeLogs = async () => fakeSub;

    const sub = await contract.Ping(null).subscribeLogs();
    expect(sub.id).toBe('0xsub1');

    const received = [];
    const reverted = [];
    sub.on('data', log => received.push(log));
    sub.on('revert', rev => reverted.push(rev));

    // Without error listener, mismatched log is dropped without throwing or reaching data listeners
    const spoofed = { address: OTHER_ADDR, topics: [topic0], data };
    expect(() => fakeSub.emit('data', spoofed)).not.toThrow();
    expect(received.length).toBe(0);

    // With error listener, emits error and still does not reach data listeners
    const errors = [];
    sub.on('error', e => errors.push(e));
    fakeSub.emit('data', spoofed);
    expect(errors.length).toBe(1);
    expect(received.length).toBe(0);

    // Valid log reaches data listener with decoded arguments; revert is forwarded
    const valid = { address: CONTRACT_ADDR, topics: [topic0], data };
    fakeSub.emit('data', valid);
    expect(received.length).toBe(1);
    expect(received[0].arguments.n).toBe(5n);

    fakeSub.emit('revert', { revertTo: 10 });
    expect(reverted).toEqual([{ revertTo: 10 }]);
  });

  test('PendingTransaction.mined rejects mismatched transaction hash', async () => {
    const expectedHash = `0x${'a'.repeat(64)}`;
    const wrongHash = `0x${'b'.repeat(64)}`;
    const fakeConflux = {
      getTransactionByHash: async () => ({ hash: wrongHash, blockHash: `0x${'c'.repeat(64)}` }),
    };
    const pending = new PendingTransaction(fakeConflux, async () => expectedHash, []);
    await expect(pending.mined({ delta: 1, timeout: 100 })).rejects.toThrow(/hash mismatch/);
  });
});
