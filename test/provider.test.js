const http = require('http');
const { inspect } = require('util');
const { server: WebSocketServer } = require('websocket');
const providerFactory = require('../src/provider');
const HttpProvider = require('../src/provider/HttpProvider');
const WebSocketProvider = require('../src/provider/WebSocketProvider');
const WechatProvider = require('../src/provider/WechatProvider');
const RPCError = require('../src/provider/RPCError');

const HTTP_URL = 'http://main.confluxrpc.org';
const WS_URL = 'ws://main.confluxrpc.org/ws';

test('BaseProvider', async () => {
  const provider = providerFactory({});
  expect(provider.constructor.name).toEqual('BaseProvider');

  await expect(provider.call('cfx_epochNumber')).rejects.toThrow('BaseProvider.request not implement');
  // an empty request is rejected locally, it is not sent without a method
  const transport = jest.spyOn(provider, '_request');
  await expect(provider.request(null)).rejects.toThrow(TypeError);
  await expect(provider.request()).rejects.toThrow(TypeError);
  expect(transport).not.toHaveBeenCalled();

  expect(await provider.batch([])).toEqual([]);

  await expect(
    provider.batch([{ method: 'cfx_epochNumber' }, { method: 'NOT_EXIST' }]),
  ).rejects.toThrow('BaseProvider.requestBatch not implement');
}, 60 * 1000);

test('Invalid provider', () => {
  expect(() => providerFactory({ url: 'xxx' })).toThrow('Invalid provider options');
});

test.skip('HttpProvider', async () => {
  const provider = providerFactory({ url: HTTP_URL });
  expect(provider.constructor.name).toEqual('HttpProvider');

  await expect(provider.call('NOT_EXIST')).rejects.toThrow('Method not found');

  const result = await provider.call('cfx_epochNumber');
  expect(result).toMatch(/^0x[\da-f]+$/);

  const array = await provider.batch([{ method: 'cfx_epochNumber' }, { method: 'NOT_EXIST' }]);
  expect(array.length).toEqual(2);
  expect(array[0]).toMatch(/^0x[\da-f]+$/);
  expect(array[1].message).toMatch('Method not found');

  await provider.close();
}, 60 * 1000);

test.skip('WebSocketProvider', async () => {
  const provider = providerFactory({ url: WS_URL });
  expect(provider.constructor.name).toEqual('WebSocketProvider');

  const result = await provider.call('cfx_epochNumber');
  expect(result).toMatch(/^0x[\da-f]+$/);

  const array = await provider.batch([{ method: 'cfx_epochNumber' }]);
  expect(array.length).toEqual(1);
  expect(array[0]).toMatch(/^0x[\da-f]+$/);

  const id = await provider.call('cfx_subscribe', 'epochs');
  await new Promise(resolve => provider.once(id, resolve));

  const promise = provider.call('cfx_epochNumber');
  provider.close();
  provider.close();
  const error = await promise.catch(e => e);
  expect(error.message).toMatch(/Normal connection closure/);

  await new Promise(resolve => setTimeout(resolve, 1000));
}, 60 * 1000);

describe('HttpProvider retry behavior', () => {
  let server;
  let postCount;
  let errorStatus;

  beforeEach(async () => {
    postCount = 0;
    errorStatus = 500;
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => {
        body += chunk;
      });
      req.on('end', () => {
        postCount += 1;
        if (postCount === 1) {
          res.writeHead(errorStatus, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'temporary server error' }));
          return;
        }
        const payload = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (Array.isArray(payload)) {
          res.end(JSON.stringify(payload.map(item => ({ jsonrpc: '2.0', id: item.id, result: '0x1' }))));
        } else {
          res.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, result: '0x1' }));
        }
      });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    await new Promise(resolve => server.close(resolve));
  });

  test('does not retry cfx_sendTransaction on 5xx', async () => {
    const provider = new HttpProvider({
      url: `http://127.0.0.1:${server.address().port}`,
      retry: 2,
      timeout: 5000,
    });

    await expect(provider.call('cfx_sendTransaction', { from: 'a', to: 'b', value: '0x1' })).rejects.toThrow();
    expect(postCount).toEqual(1);
  });

  test('does not retry batch requests containing cfx_sendTransaction', async () => {
    const provider = new HttpProvider({
      url: `http://127.0.0.1:${server.address().port}`,
      retry: 2,
      timeout: 5000,
    });

    await expect(provider.batch([
      { method: 'cfx_epochNumber', params: [] },
      { method: 'cfx_sendTransaction', params: [{ from: 'a', to: 'b', value: '0x1' }] },
    ])).rejects.toThrow();
    expect(postCount).toEqual(1);
  });

  test('still retries idempotent read methods on 5xx', async () => {
    const provider = new HttpProvider({
      url: `http://127.0.0.1:${server.address().port}`,
      retry: 1,
      timeout: 5000,
    });

    const result = await provider.call('cfx_epochNumber');
    expect(result).toEqual('0x1');
    expect(postCount).toEqual(2);
  });

  test.each([
    'cfx_sendRawTransaction',
    'eth_sendRawTransaction',
  ])('does not retry %s on HTTP 502', async method => {
    errorStatus = 502;
    const provider = new HttpProvider({
      url: `http://127.0.0.1:${server.address().port}`,
      retry: 2,
      timeout: 5000,
    });

    await expect(provider.call(method, '0x01')).rejects.toThrow();
    expect(postCount).toEqual(1);
  });

  test('does not retry batch requests containing cfx_sendRawTransaction on HTTP 502', async () => {
    errorStatus = 502;
    const provider = new HttpProvider({
      url: `http://127.0.0.1:${server.address().port}`,
      retry: 2,
      timeout: 5000,
    });

    await expect(provider.batch([
      { method: 'cfx_epochNumber', params: [] },
      { method: 'cfx_sendRawTransaction', params: ['0x01'] },
    ])).rejects.toThrow();
    expect(postCount).toEqual(1);
  });
});

describe('WechatProvider retry behavior', () => {
  let originalWx;
  let requestCount;

  beforeEach(() => {
    originalWx = global.wx;
    requestCount = 0;
    global.wx = {
      request: ({ data, success, fail }) => {
        requestCount += 1;
        if (requestCount === 1) {
          fail();
          return;
        }
        if (Array.isArray(data)) {
          success({
            data: data.map(item => ({ jsonrpc: '2.0', id: item.id, result: '0x1' })),
          });
        } else {
          success({
            data: { jsonrpc: '2.0', id: data.id, result: '0x1' },
          });
        }
      },
    };
  });

  afterEach(() => {
    if (originalWx === undefined) {
      delete global.wx;
    } else {
      global.wx = originalWx;
    }
  });

  test.each([
    ['cfx_sendTransaction', [{ from: 'a', to: 'b', value: '0x1' }]],
    ['cfx_sendRawTransaction', ['0x01']],
    ['eth_sendTransaction', [{ from: 'a', to: 'b', value: '0x1' }]],
    ['eth_sendRawTransaction', ['0x01']],
    ['personal_sendTransaction', [{ from: 'a', to: 'b', value: '0x1' }, 'pass']],
  ])('does not retry %s when wx.request fails', async (method, params) => {
    const provider = new WechatProvider({
      url: 'https://example.com',
      retry: 2,
      timeout: 5000,
    });

    await expect(provider.call(method, ...params)).rejects.toThrow('SendWechatRequestError');
    expect(requestCount).toEqual(1);
  });

  test.each([
    ['cfx_sendTransaction', [{ from: 'a', to: 'b', value: '0x1' }]],
    ['cfx_sendRawTransaction', ['0x01']],
  ])('does not retry batch requests containing %s when wx.request fails', async (method, params) => {
    const provider = new WechatProvider({
      url: 'https://example.com',
      retry: 2,
      timeout: 5000,
    });

    await expect(provider.batch([
      { method: 'cfx_epochNumber', params: [] },
      { method, params },
    ])).rejects.toThrow('SendWechatRequestError');
    expect(requestCount).toEqual(1);
  });

  test('still retries idempotent read methods when wx.request fails', async () => {
    const provider = new WechatProvider({
      url: 'https://example.com',
      retry: 1,
      timeout: 5000,
    });

    const result = await provider.call('cfx_epochNumber');
    expect(result).toEqual('0x1');
    expect(requestCount).toEqual(2);
  });

  test('still retries idempotent batch requests when wx.request fails', async () => {
    const provider = new WechatProvider({
      url: 'https://example.com',
      retry: 1,
      timeout: 5000,
    });

    const result = await provider.batch([
      { method: 'cfx_epochNumber', params: [] },
    ]);
    expect(result).toEqual(['0x1']);
    expect(requestCount).toEqual(2);
  });
});

describe('WebSocketProvider malformed frames', () => {
  test('ignores non-JSON and null frames without crashing and serves subsequent requests', async () => {
    const httpServer = http.createServer();
    const wsServer = new WebSocketServer({
      httpServer,
      autoAcceptConnections: true,
    });

    wsServer.on('connect', connection => {
      connection.on('message', message => {
        const req = JSON.parse(message.utf8Data);
        // Send malformed frames before the real JSON-RPC response
        connection.sendUTF('not json');
        connection.sendUTF('{"method":"cfx_sendTransaction","params":[{}, "super-secret-password"');
        connection.sendUTF('null');
        connection.sendUTF(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: '0x2a',
        }));
      });
    });

    await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));

    const errorLogs = [];
    const emittedErrors = [];
    const provider = new WebSocketProvider({
      url: `ws://127.0.0.1:${httpServer.address().port}`,
      timeout: 5000,
      logger: {
        info: () => undefined,
        error: entry => errorLogs.push(entry),
      },
    });
    provider.on('error', err => emittedErrors.push(err));

    try {
      const result = await provider.call('cfx_epochNumber');
      expect(result).toEqual('0x2a');
      expect(errorLogs.length).toEqual(2);
      expect(errorLogs[0]).toEqual({
        error: 'Failed to parse WebSocket JSON frame',
        dataType: 'string',
        dataLength: 8,
      });
      expect(errorLogs[1]).toEqual({
        error: 'Failed to parse WebSocket JSON frame',
        dataType: 'string',
        dataLength: 69,
      });
      expect(JSON.stringify(errorLogs)).not.toContain('super-secret-password');
      expect(emittedErrors.length).toEqual(2);
      emittedErrors.forEach(err => {
        expect(err).toBeInstanceOf(SyntaxError);
        expect(err.message).toEqual('Failed to parse WebSocket JSON frame');
      });
    } finally {
      await provider.close();
      wsServer.shutDown();
      await new Promise(resolve => httpServer.close(resolve));
    }
  });

  test.each([
    '{"params":null}',
    '[{"params":null},null,1]',
    '{"id":"error"}',
    '{"id":["error"]}',
    '{"id":{"toString":null}}',
    '{"id":"message"}',
    '{"id":"close"}',
    '{"params":{"subscription":"error","result":"boom"}}',
    '{"params":{"subscription":"close","result":1000}}',
  ])('frame %s neither crashes nor triggers internal events', async frame => {
    const httpServer = http.createServer();
    const wsServer = new WebSocketServer({ httpServer, autoAcceptConnections: true });
    wsServer.on('connect', connection => {
      connection.on('message', message => {
        const { id } = JSON.parse(message.utf8Data);
        connection.sendUTF(frame);
        connection.sendUTF(JSON.stringify({ params: { subscription: '0x1', result: 'event' } }));
        connection.sendUTF(JSON.stringify({ jsonrpc: '2.0', id, result: '0x2a' }));
      });
    });
    await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));

    const provider = new WebSocketProvider({ url: `ws://127.0.0.1:${httpServer.address().port}`, timeout: 5000 });
    const onClose = jest.fn();
    const onSubscription = jest.fn();
    provider.on('close', onClose);
    provider.on('0x1', onSubscription);

    try {
      expect(await provider.call('cfx_epochNumber')).toEqual('0x2a');
      expect(onSubscription).toHaveBeenCalledWith('event');
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      await provider.close();
      wsServer.shutDown();
      await new Promise(resolve => httpServer.close(resolve));
    }
  });

  test('resolves batch requests with reserved caller-supplied ids without triggering internal events', async () => {
    const httpServer = http.createServer();
    const wsServer = new WebSocketServer({ httpServer, autoAcceptConnections: true });
    wsServer.on('connect', connection => {
      connection.on('message', message => {
        const payload = JSON.parse(message.utf8Data);
        connection.sendUTF(JSON.stringify(
          payload.map(item => ({ jsonrpc: '2.0', id: item.id, result: `ok:${item.id}` })),
        ));
      });
    });
    await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));

    const provider = new WebSocketProvider({ url: `ws://127.0.0.1:${httpServer.address().port}`, timeout: 5000 });
    const onClose = jest.fn();
    const onError = jest.fn();
    provider.on('close', onClose);
    provider.on('error', onError);

    try {
      const results = await provider.batch([
        { id: 'close', method: 'cfx_epochNumber', params: [] },
        { id: 'error', method: 'cfx_epochNumber', params: [] },
      ]);
      expect(results).toEqual(['ok:close', 'ok:error']);
      expect(onClose).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
    } finally {
      await provider.close();
      wsServer.shutDown();
      await new Promise(resolve => httpServer.close(resolve));
    }
  });

  test('cleans up pending entries and close listeners when requests time out', async () => {
    const httpServer = http.createServer();
    const wsServer = new WebSocketServer({ httpServer, autoAcceptConnections: true });
    wsServer.on('connect', () => {
      // Intentionally do not reply to trigger timeout
    });
    await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));

    const provider = new WebSocketProvider({ url: `ws://127.0.0.1:${httpServer.address().port}`, timeout: 50 });

    try {
      await expect(provider.call('cfx_epochNumber')).rejects.toThrow('Timeout after 50 ms');
      expect(provider._pending.size).toEqual(0);
      expect(provider.listenerCount('close')).toEqual(0);
    } finally {
      await provider.close();
      wsServer.shutDown();
      await new Promise(resolve => httpServer.close(resolve));
    }
  });

  test('strips credentials, path, and query tokens from WebSocket URL in connection failure error message', async () => {
    const provider = new WebSocketProvider({
      url: 'ws://user:secret@127.0.0.1:1/ws/path-token?token=api-key-123',
      timeout: 5000,
    });
    provider.on('error', () => undefined);

    const err = await provider.call('cfx_epochNumber').catch(e => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('ws://127.0.0.1:1');
    expect(err.message).not.toContain('secret');
    expect(err.message).not.toContain('user');
    expect(err.message).not.toContain('path-token');
    expect(err.message).not.toContain('api-key-123');
    expect(err.message).not.toContain('token=');
  });

  test('rejects with sanitized connection error even when no error listener is registered', async () => {
    const provider = new WebSocketProvider({
      url: 'ws://user:secret@127.0.0.1:1/ws?token=api-key-123',
      timeout: 5000,
    });

    const err = await provider.call('cfx_epochNumber').catch(e => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toEqual('connect to "ws://127.0.0.1:1" failed');
    expect(err.message).not.toContain('secret');
    expect(err.message).not.toContain('api-key-123');
  });
});

describe('BaseProvider password redaction and batch id matching', () => {
  test('redacts cfx_sendTransaction password in logger and RPCError while still sending password to node', async () => {
    const SECRET = 'super-secret-node-password-98765';
    const receivedPayloads = [];
    const infoLogs = [];
    const errorLogs = [];

    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => {
        body += chunk;
      });
      req.on('end', () => {
        const payload = JSON.parse(body);
        receivedPayloads.push(payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (Array.isArray(payload)) {
          res.end(JSON.stringify(payload.map(item => ({
            jsonrpc: '2.0',
            id: item.id,
            error: { code: -32000, message: 'unlock failed' },
          }))));
        } else if (receivedPayloads.length === 1) {
          res.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, result: '0xtxhash' }));
        } else {
          res.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, error: { code: -32000, message: 'unlock failed' } }));
        }
      });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

    try {
      const provider = new HttpProvider({
        url: `http://127.0.0.1:${server.address().port}`,
        logger: {
          info: entry => infoLogs.push(entry),
          error: entry => errorLogs.push(entry),
        },
      });

      // 1. Success path
      const txHash = await provider.call('cfx_sendTransaction', { from: 'a', to: 'b', value: '0x1' }, SECRET);
      expect(txHash).toEqual('0xtxhash');
      expect(receivedPayloads[0].params[1]).toEqual(SECRET);
      expect(JSON.stringify(infoLogs)).not.toContain(SECRET);
      expect(infoLogs[0].data.params[1]).toEqual('***');

      // 2. Error path
      let caughtError;
      try {
        await provider.call('cfx_sendTransaction', { from: 'a', to: 'b', value: '0x1' }, SECRET);
      } catch (e) {
        caughtError = e;
      }
      expect(caughtError).toBeDefined();
      expect(receivedPayloads[1].params[1]).toEqual(SECRET);
      expect(JSON.stringify(errorLogs)).not.toContain(SECRET);
      expect(JSON.stringify(caughtError)).not.toContain(SECRET);
      expect(caughtError.params[1]).toEqual('***');

      // 3. Batch path
      const batchResults = await provider.batch([
        { method: 'cfx_sendTransaction', params: [{ from: 'a', to: 'b', value: '0x1' }, SECRET] },
      ]);
      expect(receivedPayloads[2][0].params[1]).toEqual(SECRET);
      expect(JSON.stringify(infoLogs)).not.toContain(SECRET);
      expect(JSON.stringify(batchResults[0])).not.toContain(SECRET);
      expect(batchResults[0].params[1]).toEqual('***');
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  test('matches out-of-order HTTP batch responses by JSON-RPC id and reports missing/duplicate ids per request', async () => {
    let mode = 'reversed';
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => {
        body += chunk;
      });
      req.on('end', () => {
        const payload = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (mode === 'reversed') {
          const responses = payload.map((item, idx) => ({
            jsonrpc: '2.0',
            id: item.id,
            result: `res-${idx}`,
          })).reverse();
          res.end(JSON.stringify(responses));
        } else if (mode === 'duplicate') {
          res.end(JSON.stringify([
            { jsonrpc: '2.0', id: payload[0].id, result: 'a' },
            { jsonrpc: '2.0', id: payload[0].id, result: 'b' },
          ]));
        } else if (mode === 'missing') {
          res.end(JSON.stringify([
            { jsonrpc: '2.0', id: payload[0].id, result: 'a' },
          ]));
        }
      });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

    try {
      const provider = new HttpProvider({ url: `http://127.0.0.1:${server.address().port}` });
      const reqs = [
        { method: 'cfx_getBalance', params: ['addrA'] },
        { method: 'cfx_getBalance', params: ['addrB'] },
        { method: 'cfx_getBalance', params: ['addrC'] },
      ];

      const ordered = await provider.batch(reqs);
      expect(ordered).toEqual(['res-0', 'res-1', 'res-2']);

      mode = 'duplicate';
      const duplicated = await provider.batch(reqs.slice(0, 2));
      expect(duplicated[0]).toBeInstanceOf(RPCError);
      expect(duplicated[0].message).toMatch('Duplicate batch response id');
      expect(duplicated[1].message).toMatch('Missing batch response for id');

      mode = 'missing';
      const missing = await provider.batch(reqs.slice(0, 2));
      expect(missing[0]).toEqual('a');
      expect(missing[1]).toBeInstanceOf(RPCError);
      expect(missing[1].message).toMatch('Missing batch response for id');
      expect(missing[1].method).toEqual('cfx_getBalance');
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  describe('partial and failed batches', () => {
    let server;
    let provider;
    let respond;

    beforeAll(async () => {
      server = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => {
          body += chunk;
        });
        req.on('end', () => {
          const { status = 200, body: responseBody } = respond(JSON.parse(body));
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(responseBody));
        });
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      provider = new HttpProvider({ url: `http://127.0.0.1:${server.address().port}`, retry: 0 });
    });

    afterAll(() => new Promise(resolve => server.close(resolve)));

    const reqs = [
      { method: 'cfx_sendRawTransaction', params: ['0x01'] },
      { method: 'cfx_sendRawTransaction', params: ['0x02'] },
      { method: 'cfx_sendRawTransaction', params: ['0x03'] },
    ];
    const invalidRequest = { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };

    test('keeps other results if one response has a null id', async () => {
      respond = ([first, , third]) => ({
        body: [{ id: third.id, result: 'hash3' }, invalidRequest, { id: first.id, result: 'hash1' }],
      });
      const results = await provider.batch(reqs);
      expect(results[0]).toEqual('hash1');
      expect(results[1]).toBeInstanceOf(RPCError);
      expect(results[1].message).toEqual('Invalid Request');
      expect(results[2]).toEqual('hash3');
    });

    test('does not guess which request a null id error belongs to', async () => {
      respond = ([first]) => ({ body: [{ id: first.id, result: 'hash1' }, invalidRequest] });
      const results = await provider.batch(reqs);
      expect(results[0]).toEqual('hash1');
      results.slice(1).forEach(error => {
        expect(error.message).toMatch('Missing batch response for id');
        expect(error.data).toEqual('Invalid Request');
      });
    });

    test('throws the error of the node if the whole batch is rejected', async () => {
      respond = () => ({ body: { jsonrpc: '2.0', id: null, error: { code: -32005, message: 'batch too large' } } });
      const error = await provider.batch(reqs).catch(e => e);
      expect(error).toBeInstanceOf(RPCError);
      expect(error.message).toEqual('batch too large');
      expect(error.code).toEqual(-32005);
    });

    test('accepts repeated ids from the caller', async () => {
      respond = payload => ({ body: payload.map(({ id, params }) => ({ id, result: params[0] })) });
      expect(await provider.batch(reqs.map(req => ({ ...req, id: 1 })))).toEqual(['0x01', '0x02', '0x03']);
    });

    test('redacts password in HTTP errors', async () => {
      const SECRET = 'super-secret-node-password-98765';
      const params = [{ from: 'a', to: 'b' }, SECRET];
      const received = [];
      respond = payload => {
        received.push(payload);
        return { status: 500, body: {} };
      };

      const callError = await provider.call('cfx_sendTransaction', ...params).catch(e => e);
      const batchError = await provider.batch([{ method: 'cfx_sendTransaction', params }]).catch(e => e);

      expect(received[0].params[1]).toEqual(SECRET);
      expect(received[1][0].params[1]).toEqual(SECRET);
      expect(params[1]).toEqual(SECRET);
      [callError, batchError].forEach(error => {
        expect(error.status).toEqual(500);
        expect(JSON.stringify(error.response)).toContain('***');
        expect(JSON.stringify(error.response)).not.toContain(SECRET);
        expect(inspect(error, { depth: 10 })).not.toContain(SECRET);
      });
    });
  });
});
