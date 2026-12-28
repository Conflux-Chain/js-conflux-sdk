const http = require('http');
const { inspect } = require('util');
const RPCError = require('../../src/provider/RPCError');
const HttpProvider = require('../../src/provider/HttpProvider');
const WebSocketProvider = require('../../src/provider/WebSocketProvider');
const { sanitizeRpcPayload, sanitizeUrl } = require('../../src/provider/sanitize');
const { hasNonIdempotentMethod } = require('../../src/provider/idempotency');

describe('RPCError prototype safety', () => {
  test('ignores __proto__, constructor, and prototype keys from server JSON', () => {
    const malicious = JSON.parse('{"code":-32602,"message":"Invalid params: bad","__proto__":{"polluted":true},"constructor":{"bad":1}}');
    const err = new RPCError(malicious);

    expect(err).toBeInstanceOf(RPCError);
    expect(err).toBeInstanceOf(Error);
    expect(err.polluted).toBeUndefined();
    expect(({}).polluted).toBeUndefined();
    expect(err.paramsErrorDetail()).toBe('bad');
  });
});

describe('sanitizeRpcPayload & sanitizeUrl', () => {
  test('redacts passwords and private keys for personal_* and sendTransaction methods', () => {
    expect(sanitizeRpcPayload({ method: 'cfx_sendTransaction', params: [{ from: '0x1' }, 'secret'] }).params)
      .toEqual([{ from: '0x1' }, '***']);
    expect(sanitizeRpcPayload({ method: 'personal_sendTransaction', params: [{ from: '0x1' }, 'secret'] }).params)
      .toEqual([{ from: '0x1' }, '***']);
    expect(sanitizeRpcPayload({ method: 'personal_unlockAccount', params: ['0x1', 'secret', 60] }).params)
      .toEqual(['0x1', '***', 60]);
    expect(sanitizeRpcPayload({ method: 'personal_newAccount', params: ['secret'] }).params)
      .toEqual(['***']);
    expect(sanitizeRpcPayload({ method: 'personal_importRawKey', params: ['0xprivkey', 'secret'] }).params)
      .toEqual(['***', '***']);
    expect(sanitizeRpcPayload({ method: 'personal_sign', params: ['0xmsg', '0x1', 'secret'] }).params)
      .toEqual(['0xmsg', '0x1', '***']);
  });

  test('sanitizeUrl strips userinfo, path tokens, and query strings', () => {
    expect(sanitizeUrl('https://user:pass@rpc.example.com/v2/secret-api-key?token=abc')).toBe('https://rpc.example.com');
    expect(sanitizeUrl('wss://user:pass@ws.example.com:8443/secret?key=1')).toBe('wss://ws.example.com:8443');
  });
});

describe('idempotency filter methods', () => {
  test('treats filter creation and getFilterChanges as non-idempotent', () => {
    for (const method of [
      'cfx_getFilterChanges',
      'cfx_newFilter',
      'cfx_newBlockFilter',
      'cfx_newPendingTransactionFilter',
      'eth_getFilterChanges',
      'eth_newFilter',
      'eth_newBlockFilter',
      'eth_newPendingTransactionFilter',
    ]) {
      expect(hasNonIdempotentMethod({ method })).toBe(true);
    }
    expect(hasNonIdempotentMethod({ method: 'cfx_epochNumber' })).toBe(false);
  });
});

describe('HttpProvider redirects and error redaction', () => {
  let server;
  let port;
  let targetHit = false;

  beforeAll(done => {
    server = http.createServer((req, res) => {
      if (req.url.includes('/redirect')) {
        res.statusCode = 307;
        res.setHeader('Location', `http://127.0.0.1:${port}/target`);
        res.end();
        return;
      }
      if (req.url.includes('/slow')) {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.statusCode = 200;
            res.end('{}');
          }
        }, 200);
        return;
      }
      if (req.url.startsWith('/target')) {
        targetHit = true;
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id: '1', result: '0x1' }));
        return;
      }
      res.statusCode = 500;
      res.end('Internal Error');
    });
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      done();
    });
  });

  afterAll(done => {
    server.close(done);
  });

  test('does not follow HTTP redirects', async () => {
    targetHit = false;
    const provider = new HttpProvider({
      url: `http://127.0.0.1:${port}/redirect`,
      retry: 0,
    });
    await expect(provider.request({ method: 'cfx_epochNumber' })).rejects.toThrow();
    expect(targetHit).toBe(false);
  });

  test('redacts credentials, path tokens, and Authorization header from HTTP errors', async () => {
    const provider = new HttpProvider({
      url: `http://user:supersecret@127.0.0.1:${port}/api/secret-key?token=xyz`,
      retry: 0,
    });
    provider.headers.Authorization = 'Bearer secret-token';

    let caught;
    try {
      await provider.request({ method: 'personal_unlockAccount', params: ['0x1', 'my-password'] });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeDefined();
    const serialized = JSON.stringify({
      message: caught.message,
      url: caught.response && caught.response.request && caught.response.request.url,
      header: caught.response && caught.response.request && caught.response.request.header,
      data: caught.response && caught.response.request && caught.response.request._data,
    });
    expect(serialized).not.toContain('supersecret');
    expect(serialized).not.toContain('secret-key');
    expect(serialized).not.toContain('token=xyz');
    expect(serialized).not.toContain('secret-token');
    expect(serialized).not.toContain('my-password');
  });

  test('strips raw superagent internals and secrets across 500, ECONNREFUSED, timeout, and 3xx', async () => {
    const PATH_SECRET = 'path-secret-key-111';
    const QUERY_SECRET = 'query-secret-key-222';
    const CRED_SECRET = 'cred-secret-key-333';
    const HEADER_SECRET = 'header-secret-key-444';
    const secrets = [PATH_SECRET, QUERY_SECRET, CRED_SECRET, HEADER_SECRET];

    function collectAllStrings(root) {
      const seen = new WeakSet();
      const strings = [];
      function walk(val) {
        if (typeof val === 'string') {
          strings.push(val);
          return;
        }
        if (typeof val === 'symbol') {
          strings.push(String(val));
          return;
        }
        if (!val || (typeof val !== 'object' && typeof val !== 'function')) {
          return;
        }
        if (seen.has(val)) {
          return;
        }
        seen.add(val);
        for (const key of Reflect.ownKeys(val)) {
          strings.push(String(key));
          try {
            walk(val[key]);
          } catch (e) {
            // ignore inaccessible getters
          }
        }
      }
      walk(root);
      return strings;
    }

    // Reserve and close a port for connection refused
    const closedServer = http.createServer();
    await new Promise(resolve => closedServer.listen(0, '127.0.0.1', resolve));
    const closedPort = closedServer.address().port;
    await new Promise(resolve => closedServer.close(resolve));

    const scenarios = [
      {
        name: '500 response',
        url: `http://user:${CRED_SECRET}@127.0.0.1:${port}/v1/${PATH_SECRET}?api_key=${QUERY_SECRET}`,
        timeout: 5000,
        check: err => {
          expect(err.status).toBe(500);
          expect(err.response.status).toBe(500);
          expect(err.response.text).toBe('Internal Error');
        },
      },
      {
        name: 'connection refused',
        url: `http://user:${CRED_SECRET}@127.0.0.1:${closedPort}/v1/${PATH_SECRET}?api_key=${QUERY_SECRET}`,
        timeout: 5000,
        check: err => {
          expect(err.code).toBe('ECONNREFUSED');
        },
      },
      {
        name: 'timeout',
        url: `http://user:${CRED_SECRET}@127.0.0.1:${port}/slow/${PATH_SECRET}?api_key=${QUERY_SECRET}`,
        timeout: 30,
        check: err => {
          expect(err.timeout).toBe(30);
          expect(err.code).toBe('ECONNABORTED');
        },
      },
      {
        name: '3xx redirect',
        url: `http://user:${CRED_SECRET}@127.0.0.1:${port}/redirect/${PATH_SECRET}?api_key=${QUERY_SECRET}`,
        timeout: 5000,
        check: err => {
          expect(err.status).toBe(307);
          expect(err.response.status).toBe(307);
        },
      },
    ];

    for (const scenario of scenarios) {
      const provider = new HttpProvider({
        url: scenario.url,
        retry: 0,
        timeout: scenario.timeout,
      });
      provider.headers.Authorization = `Bearer ${HEADER_SECRET}`;

      // eslint-disable-next-line no-await-in-loop
      const caught = await provider.request({ method: 'cfx_epochNumber' }).catch(e => e);
      expect(caught).toBeInstanceOf(Error);
      expect(caught.cause).toBeUndefined();
      scenario.check(caught);

      const allText = [
        ...collectAllStrings(caught),
        JSON.stringify(caught),
        caught.message,
        caught.stack || '',
        inspect(caught, { depth: 10, showHidden: true }),
      ].join('\n');

      for (const secret of secrets) {
        expect(allText).not.toContain(secret);
      }
    }
  });
});

describe('WebSocketProvider resilience and redaction', () => {
  test('resets this.client to null on unexpected close so next _send reconnects', async () => {
    const provider = new WebSocketProvider({ url: 'ws://127.0.0.1:12535' });
    let connectCalls = 0;
    const sockets = [];
    provider._connect = async () => {
      connectCalls += 1;
      const fakeClient = {
        send: jest.fn(),
        close: jest.fn(),
      };
      sockets.push(fakeClient);
      return fakeClient;
    };

    await provider._send('{"id":1}');
    expect(connectCalls).toBe(1);
    expect(provider.client).toBe(sockets[0]);

    // Simulate onclose behavior from _connect
    if (provider.client === sockets[0]) {
      provider.client = null;
    }
    provider.emit('close', 1006, 'abnormal');

    await provider._send('{"id":2}');
    expect(connectCalls).toBe(2);
    expect(provider.client).toBe(sockets[1]);
  });

  test('_requestBatch preserves fulfilled responses when one item times out', async () => {
    const provider = new WebSocketProvider({ url: 'ws://127.0.0.1:12535', timeout: 50 });
    provider._send = async raw => {
      const batch = JSON.parse(raw);
      // Respond only to the first item, let the second time out
      setTimeout(() => {
        provider._onData({ jsonrpc: '2.0', id: batch[0].id, result: '0xtxhash1' });
      }, 5);
    };

    const results = await provider.batch([
      { method: 'cfx_sendRawTransaction', params: ['0x01'] },
      { method: 'cfx_sendRawTransaction', params: ['0x02'] },
    ]);

    expect(results[0]).toBe('0xtxhash1');
    expect(results[1]).toBeInstanceOf(RPCError);
    expect(results[1].message).toMatch(/Timeout/);
  });

  test('error event emitted on failed WS connect does not leak credentials or query tokens', async () => {
    const provider = new WebSocketProvider({
      url: 'ws://user:ws-secret@127.0.0.1:1/secret-path?token=ws-token',
    });
    const emitted = [];
    provider.on('error', err => emitted.push(err));

    await expect(provider._connect(provider.websocketOptions)).rejects.toThrow(/ws:\/\/127\.0\.0\.1:1/);
    expect(emitted.length).toBeGreaterThan(0);
    for (const err of emitted) {
      expect(err).toBeInstanceOf(Error);
      expect(err.message).not.toContain('ws-secret');
      expect(err.message).not.toContain('secret-path');
      expect(err.message).not.toContain('ws-token');
      expect(err.target).toBeUndefined();
    }
  });
});
