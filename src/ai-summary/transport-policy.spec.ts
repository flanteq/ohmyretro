import { addressAllowed, pinAddress, endpointGrant } from './transport-policy';
import { fixtureTransportConfig } from '../../test/ai-transport-fixtures';
describe('R16b3 exact address and pinned DNS policy', () => {
  const publicOnly = { allowPublicAddresses: true, allowedCidrs: [] };
  it.each([
    '127.0.0.1',
    '::1',
    '10.0.0.1',
    '172.16.1.1',
    '192.168.1.1',
    'fc00::1',
    '100.100.100.200',
    '168.63.129.16',
    '169.254.169.254',
    'fd00:ec2::254',
    'fe80::1',
    '0.0.0.0',
    '::',
    '224.0.0.1',
    'ff01::1',
    '::ffff:127.0.0.1',
    '2002:7f00:1::',
    '2001:db8::1',
    '0177.0.0.1',
    '0x7f000001',
    '2130706433',
  ])('public grant rejects%s', (ip) =>
    expect(addressAllowed(ip, publicOnly)).toBe(false),
  );
  it('requires explicit private grants and cannot override metadata/linklocal deny even with /0', () => {
    expect(
      addressAllowed('127.0.0.1', {
        allowPublicAddresses: false,
        allowedCidrs: ['127.0.0.1/32'],
      }),
    ).toBe(true);
    expect(
      addressAllowed('::ffff:127.0.0.1', {
        allowPublicAddresses: false,
        allowedCidrs: ['127.0.0.1/32'],
      }),
    ).toBe(true);
    expect(
      addressAllowed('::1', {
        allowPublicAddresses: false,
        allowedCidrs: ['::1/128'],
      }),
    ).toBe(true);
    for (const ip of [
      '169.254.169.254',
      '100.100.100.200',
      '168.63.129.16',
      'fd00:ec2::254',
      'fe80::1',
    ])
      expect(
        addressAllowed(ip, {
          allowPublicAddresses: true,
          allowedCidrs: ['0.0.0.0/0', '::/0'],
        }),
      ).toBe(false);
    expect(addressAllowed('1.1.1.1', publicOnly)).toBe(true);
  });
  it('rejects a mixed DNS set and returns an exact approved IP without a second lookup', async () => {
    const signal = new AbortController().signal,
      lookup = jest.fn(() => Promise.resolve(['1.1.1.1', '127.0.0.1']));
    await expect(
      pinAddress('provider.example', publicOnly, signal, lookup),
    ).rejects.toThrow('AI_ENDPOINT_FORBIDDEN');
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(
      await pinAddress('provider.example', publicOnly, signal, () =>
        Promise.resolve(['1.1.1.1']),
      ),
    ).toEqual({ address: '1.1.1.1', family: 4 });
  });
  it('does not resolve IP literals or metadata names and discards resolution completed after abort', async () => {
    const abort = new AbortController(),
      lookup = jest.fn(() => Promise.resolve(['127.0.0.1'])),
      grant = { allowPublicAddresses: false, allowedCidrs: ['127.0.0.1/32'] };
    expect(
      await pinAddress('127.0.0.1', grant, abort.signal, lookup),
    ).toMatchObject({ address: '127.0.0.1' });
    expect(lookup).not.toHaveBeenCalled();
    await expect(
      pinAddress('metadata.google.internal', grant, abort.signal, lookup),
    ).rejects.toThrow();
    expect(lookup).not.toHaveBeenCalled();
    abort.abort();
    await expect(
      pinAddress('provider.example', grant, abort.signal, lookup),
    ).rejects.toThrow('AI_UNAVAILABLE');
    expect(lookup).not.toHaveBeenCalled();
  });
  it('keeps the selected scheme/origin/port/path-segment grant on final constructed requests', () => {
    const config = fixtureTransportConfig('https://provider.example/v1');
    expect(
      endpointGrant(
        config,
        new URL('https://provider.example/v1/chat/completions'),
      ),
    ).toHaveProperty('id', 'fixture');
    for (const target of [
      'https://provider.example/v1evil',
      'http://provider.example/v1',
      'https://provider.example:444/v1',
      'https://provider.example/v1/chat?key=x',
    ])
      expect(() => endpointGrant(config, new URL(target))).toThrow();
  });
});
