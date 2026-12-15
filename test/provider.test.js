const http = require('http');
const providerFactory = require('../src/provider');
const HttpProvider = require('../src/provider/HttpProvider');

const HTTP_URL = 'http://main.confluxrpc.org';
const WS_URL = 'ws://main.confluxrpc.org/ws';

test('BaseProvider', async () => {
  const provider = providerFactory({});
  expect(provider.constructor.name).toEqual('BaseProvider');

  await expect(provider.call('cfx_epochNumber')).rejects.toThrow('BaseProvider.request not implement');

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

  beforeEach(async () => {
    postCount = 0;
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => {
        body += chunk;
      });
      req.on('end', () => {
        postCount += 1;
        if (postCount === 1) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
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
});
