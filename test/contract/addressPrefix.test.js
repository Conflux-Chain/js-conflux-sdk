const { Conflux, format } = require('../../src');

const ESPACE_ADDRESS = '0x2cAD0B19Bb29D4674531D6f115237E16AFcE377c';
const CORE_ADDRESS = '0x8cad0b19bb29d4674531d6f115237e16afce377c';
const ERROR = 'invalid Core Space address prefix';

const conflux = new Conflux({ url: 'http://localhost:12537', networkId: 1029 });

function build(input, options = {}, client = conflux) {
  const abi = [{ type: 'function', name: 'f', inputs: [{ name: 'a', ...input }], outputs: [] }];
  return client.Contract({ abi, address: CORE_ADDRESS, ...options });
}

const components = [{ name: 'x', type: 'address' }];

describe('Core Space address prefix check', () => {
  test.each([
    ['address', { type: 'address' }, v => v],
    ['address[]', { type: 'address[]' }, v => [v]],
    ['address[1]', { type: 'address[1]' }, v => [v]],
    ['address[1][]', { type: 'address[1][]' }, v => [[v]]],
    ['tuple', { type: 'tuple', components }, v => [v]],
    ['tuple[]', { type: 'tuple[]', components }, v => [[v]]],
  ])('%s', (_name, input, wrap) => {
    expect(() => build(input).f(wrap(ESPACE_ADDRESS))).toThrow(ERROR);
    expect(() => build(input).f(wrap(CORE_ADDRESS))).not.toThrow();
    expect(() => build(input, { skipAddressPrefixCheck: true }).f(wrap(ESPACE_ADDRESS))).not.toThrow();
  });

  test.each([
    ['address', { type: 'address' }, v => v],
    ['address[]', { type: 'address[]' }, v => [v]],
    ['tuple[]', { type: 'tuple[]', components }, v => [[v]]],
  ])('rejects base32 %s of another network', (_name, input, wrap) => {
    const mainnetAddress = format.address(CORE_ADDRESS, 1029);
    const testnetAddress = format.address(CORE_ADDRESS, 1);
    const message = 'networkId does not match the contract';

    expect(build(input).f(wrap(mainnetAddress)).data).toEqual(build(input).f(wrap(CORE_ADDRESS)).data);
    expect(() => build(input).f(wrap(testnetAddress))).toThrow(message);
    expect(() => build(input, { skipAddressPrefixCheck: true }).f(wrap(testnetAddress))).toThrow(message);
    expect(() => build(input, {}, new Conflux({ url: 'http://localhost:12537' })).f(wrap(testnetAddress))).not.toThrow();
  });

  test('internal contract address[] parameter', () => {
    const sponsor = conflux.InternalContract('SponsorWhitelistControl');
    expect(() => sponsor.addPrivilegeByAdmin(CORE_ADDRESS, [ESPACE_ADDRESS])).toThrow(ERROR);
    expect(() => sponsor.addPrivilegeByAdmin(CORE_ADDRESS, [CORE_ADDRESS])).not.toThrow();
  });

  test('cross space bridge with skipAddressPrefixCheck', () => {
    const abi = ['function crossToEvm(address _token, address _evmAccount, uint256 _amount)'];
    const strict = conflux.Contract({ abi, address: CORE_ADDRESS });
    const bridge = conflux.Contract({ abi, address: CORE_ADDRESS, skipAddressPrefixCheck: true });

    expect(() => strict.crossToEvm(CORE_ADDRESS, ESPACE_ADDRESS, 1)).toThrow('skipAddressPrefixCheck');
    expect(bridge.crossToEvm(CORE_ADDRESS, ESPACE_ADDRESS, 1).data).toContain(ESPACE_ADDRESS.slice(2).toLowerCase());
  });

  test('abi object shared by several contracts', () => {
    const abi = [{ type: 'function', name: 'f', inputs: [{ name: 'a', type: 'address' }], outputs: [] }];
    const noNetwork = new Conflux({ url: 'http://localhost:12537' });

    const strict = conflux.Contract({ abi });
    const skipped = conflux.Contract({ abi, skipAddressPrefixCheck: true });
    const unchecked = noNetwork.Contract({ abi });

    expect(() => strict.f(ESPACE_ADDRESS)).toThrow(ERROR);
    expect(() => skipped.f(ESPACE_ADDRESS)).not.toThrow();
    expect(() => unchecked.f(ESPACE_ADDRESS)).not.toThrow();
  });

  test('address[] is still decoded to hex addresses', () => {
    const contract = build({ type: 'address[]' });
    const { data } = contract.f([CORE_ADDRESS]);
    expect(contract.abi.decodeData(data).object.a).toEqual([CORE_ADDRESS]);
  });
});
