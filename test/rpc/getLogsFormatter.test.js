const cfxFormat = require('../../src/rpc/types/formatter');

const BLOCK_HASH = `0x${'11'.repeat(32)}`;

describe('getLogs formatter', () => {
  test('preserves fromBlock and toBlock in getLogs and getLogsAdvance', () => {
    const formatted = cfxFormat.getLogs({
      fromBlock: 10,
      toBlock: 20,
      fromEpoch: 'earliest',
      toEpoch: 'latest_state',
    });
    expect(formatted.fromBlock).toBe('0xa');
    expect(formatted.toBlock).toBe('0x14');

    const adv = cfxFormat.getLogsAdvance(1)({
      fromBlock: 100,
      toBlock: 200,
    });
    expect(adv.fromBlock).toBe('0x64');
    expect(adv.toBlock).toBe('0xc8');
  });

  test('rejects blockHashes combined with epoch or block bounds', () => {
    expect(() => cfxFormat.getLogs({
      blockHashes: [BLOCK_HASH],
      fromBlock: 1,
    })).toThrow(/OverrideError/);

    expect(() => cfxFormat.getLogsAdvance(1)({
      blockHashes: [BLOCK_HASH],
      toEpoch: 'latest_state',
    })).toThrow(/OverrideError/);
  });
});
