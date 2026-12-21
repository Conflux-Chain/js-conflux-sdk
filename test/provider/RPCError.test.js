const http = require('http');
const { Conflux } = require('../../src');
const ErrorCoder = require('../../src/contract/method/ErrorCoder');
const RPCError = require('../../src/provider/RPCError');

describe('RPCError.paramsErrorDetail', () => {
  test('returns data for legacy Invalid params errors without changing the message', () => {
    const error = new RPCError({
      code: -32602,
      message: 'Invalid params',
      data: 'invalid epoch number',
    });

    expect(error.message).toEqual('Invalid params');
    expect(error.data).toEqual('invalid epoch number');
    expect(error.paramsErrorDetail()).toEqual('invalid epoch number');
  });

  test.each([
    ['Invalid params: invalid epoch number', 'invalid epoch number'],
    ['Invalid parameters: invalid epoch number', 'invalid epoch number'],
    ['Invalid params:   invalid epoch number   ', 'invalid epoch number'],
    ['Invalid params: "invalid epoch number"', 'invalid epoch number'],
    ['Invalid parameters: "invalid \\"epoch\\" number"', 'invalid "epoch" number'],
    ['Invalid params: invalid "epoch" number', 'invalid "epoch" number'],
  ])('extracts the detail from %s', (message, detail) => {
    const error = new RPCError({ code: -32602, message });

    expect(error.message).toEqual(message);
    expect(error.paramsErrorDetail()).toEqual(detail);
  });

  test('removes outer double quotes from legacy data without changing the data', () => {
    const data = '"invalid \\"epoch\\" number"';
    const error = new RPCError({
      code: -32602,
      message: 'Invalid params',
      data,
    });

    expect(error.data).toEqual(data);
    expect(error.paramsErrorDetail()).toEqual('invalid "epoch" number');
  });

  test.each([
    { code: -32601, message: 'Method not found' },
    { code: -32602, message: 'Invalid params' },
    { code: -32602, message: 'Invalid params', data: '' },
    { code: -32602, message: 'Invalid params', data: { reason: 'invalid epoch number' } },
  ])('returns null when no parameter error detail is available', object => {
    const error = new RPCError(object);

    expect(error.paramsErrorDetail()).toBeNull();
  });

  test('returns raw detail when quoted detail is not valid JSON', () => {
    const fromMessage = new RPCError({ code: -32602, message: 'Invalid params: "a"b"' });
    expect(fromMessage.paramsErrorDetail()).toEqual('"a"b"');

    const fromData = new RPCError({ code: -32602, message: 'Invalid params', data: '"a"b"' });
    expect(fromData.paramsErrorDetail()).toEqual('"a"b"');
  });
});

describe('RPCError malformed error handling', () => {
  test('handles empty object error without throwing TypeError', () => {
    const error = new RPCError({});

    expect(error).toBeInstanceOf(RPCError);
    expect(typeof error.message).toEqual('string');
    expect(error.message.length).toBeGreaterThan(0);
  });

  test('handles code-only error and preserves code and data', () => {
    const error = new RPCError({ code: -32000, data: 'extra' });

    expect(error).toBeInstanceOf(RPCError);
    expect(error.code).toEqual(-32000);
    expect(error.data).toEqual('extra');
    expect(typeof error.message).toEqual('string');
  });

  test('handles string and null errors without throwing TypeError', () => {
    const strError = new RPCError('node failure');
    expect(strError).toBeInstanceOf(RPCError);
    expect(strError.message).toEqual('node failure');

    const nullError = new RPCError(null);
    expect(nullError).toBeInstanceOf(RPCError);
    expect(typeof nullError.message).toEqual('string');
  });

  test('preserves message from native Error instances', () => {
    const nativeError = new Error('node failure');
    const error = new RPCError(nativeError);

    expect(error).toBeInstanceOf(RPCError);
    expect(error.message).toEqual('node failure');
  });
});

describe('RPCError revert reason decoding', () => {
  const errorCoder = new ErrorCoder();
  const revertHex = errorCoder.encodeData(['nope!']);

  test('preserves Error(string) hex data while decoding other hex data', () => {
    const revertErr = new RPCError({ code: -32015, message: 'Transaction reverted', data: revertHex });
    expect(revertErr.data).toEqual(revertHex);

    const upperRevertHex = `0x08C379A0${revertHex.slice(10)}`;
    const upperRevertErr = new RPCError({ code: -32015, message: 'Transaction reverted', data: upperRevertHex });
    expect(upperRevertErr.data).toEqual(upperRevertHex);

    const plainHex = `0x${Buffer.from('plain error').toString('hex')}`;
    const plainErr = new RPCError({ code: -32015, message: 'Execution error', data: plainHex });
    expect(plainErr.data).toEqual('plain error');
  });

  test('ErrorCoder.decodeError preserves RPCError instance and metadata and handles plain objects', () => {
    const rpcErr = new RPCError(
      { code: -32015, message: 'Transaction reverted', data: revertHex },
      { method: 'cfx_call', params: [{ to: '0x8000000000000000000000000000000000000001' }] },
    );
    const decodedRpcErr = errorCoder.decodeError(rpcErr);

    expect(decodedRpcErr).toBe(rpcErr);
    expect(decodedRpcErr).toBeInstanceOf(RPCError);
    expect(decodedRpcErr.message).toEqual('nope!');
    expect(decodedRpcErr.code).toEqual(-32015);
    expect(decodedRpcErr.data).toEqual(revertHex);
    expect(decodedRpcErr.method).toEqual('cfx_call');
    expect(decodedRpcErr.params).toEqual([{ to: '0x8000000000000000000000000000000000000001' }]);

    const decodedPlainErr = errorCoder.decodeError({ code: -32015, data: revertHex });
    expect(decodedPlainErr).toBeInstanceOf(Error);
    expect(decodedPlainErr).not.toBeInstanceOf(RPCError);
    expect(decodedPlainErr.message).toEqual('nope!');
    expect(decodedPlainErr.code).toEqual(-32015);
    expect(decodedPlainErr.data).toEqual(revertHex);
  });

  test('cfx.call rejects with decoded revert reason and preserves RPCError type and metadata', async () => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => {
        body += chunk;
      });
      req.on('end', () => {
        const payload = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: payload.id,
          error: {
            code: -32015,
            message: 'Transaction reverted',
            data: revertHex,
          },
        }));
      });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

    try {
      const cfx = new Conflux({ url: `http://127.0.0.1:${server.address().port}`, networkId: 1 });
      const err = await cfx.call({ to: '0x8000000000000000000000000000000000000001', data: '0x' }).catch(e => e);

      expect(err).toBeInstanceOf(RPCError);
      expect(err.message).toEqual('nope!');
      expect(err.code).toEqual(-32015);
      expect(err.data).toEqual(revertHex);
      expect(err.method).toEqual('cfx_call');
      expect(Array.isArray(err.params)).toBe(true);
      expect(err.params[0]).toMatchObject({ data: '0x' });
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });
});
