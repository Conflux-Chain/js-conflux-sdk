const { Conflux, format } = require('../../src');
const { MockProvider } = require('../../mock');

const ADDRESS = 'cfxtest:acc7uawf5ubtnmezvhu9dhc6sghea0403ywjz6wtpg';
const HOLDER = '0x1000000000000000000000000000000000000001';

const abi = [
  {
    type: 'event',
    name: 'Anon',
    anonymous: true,
    inputs: [
      { indexed: true, name: 'holder', type: 'address' },
      { indexed: false, name: 'amount', type: 'uint256' },
    ],
  },
  {
    type: 'event',
    name: 'Named',
    anonymous: false,
    inputs: [
      { indexed: true, name: 'holder', type: 'address' },
      { indexed: false, name: 'amount', type: 'uint256' },
    ],
  },
];

const conflux = new Conflux({ networkId: 1 });
conflux.provider = new MockProvider();
const contract = conflux.Contract({ abi, address: ADDRESS });

const holderTopic = format.hex(format.hexBuffer(HOLDER)).replace('0x', '0x000000000000000000000000');

test('anonymous event filter does not include the signature topic', () => {
  const filter = contract.Anon(HOLDER, null);
  expect(filter.topics).toEqual([holderTopic]);

  expect(contract.Anon(null, null).topics).toEqual([null]);
});

test('non-anonymous event filter still starts with the signature topic', () => {
  const filter = contract.Named(HOLDER, null);
  expect(filter.topics).toEqual([format.keccak256('Named(address,uint256)'), holderTopic]);
});

test('anonymous event getLogs sends matching topics and decodes logs', async () => {
  const call = jest.spyOn(conflux.provider, 'call');
  call.mockReturnValueOnce([
    {
      address: ADDRESS,
      epochNumber: '0x0',
      logIndex: '0x0',
      transactionIndex: '0x0',
      transactionLogIndex: '0x0',
      topics: [holderTopic],
      data: '0x0000000000000000000000000000000000000000000000000000000000000005',
    },
  ]);

  const logs = await contract.Anon(HOLDER, null).getLogs();
  expect(call).toHaveBeenLastCalledWith('cfx_getLogs', { address: [ADDRESS], topics: [holderTopic] });
  expect(logs[0].arguments.amount).toEqual(BigInt(5));
  expect(format.hexAddress(logs[0].arguments.holder)).toEqual(HOLDER);

  call.mockRestore();
});
