// @vitest-environment happy-dom
//
// 12. The session transport setting (`configureDexterConnect({ sessionTransport })`): 'token' or 'cookie', anything
// else refused with a named error; fixed once connect has used a store or made an Account call.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { configureDexterConnect, resetConnectSettingsForTests, storageNamespace } from './storageNamespace';
import { getActiveHandle } from './walletStore';

beforeEach(() => { resetConnectSettingsForTests(); localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { resetConnectSettingsForTests(); });

describe('12. the sessionTransport setting', () => {
  it.each<[string, unknown]>([
    ['an empty string', ''],
    ['another word', 'bearer'],
    ['capitals', 'Cookie'],
    ['a number', 1],
    ['null', null],
    ['true', true],
    ['an object', { cookie: true }],
  ])('is refused when it is neither token nor cookie: %s', (_label, value) => {
    expect(() => configureDexterConnect({ sessionTransport: value as 'cookie' }))
      .toThrow(expect.objectContaining({ code: 'invalid_session_transport' }));
  });

  it('takes token and cookie, and the same value again', () => {
    expect(() => configureDexterConnect({ sessionTransport: 'token' })).not.toThrow();
    expect(() => configureDexterConnect({ sessionTransport: 'cookie' })).not.toThrow();
    getActiveHandle();
    expect(() => configureDexterConnect({ sessionTransport: 'cookie' })).not.toThrow();
  });

  it('is refused when changed after a store was used, both ways', () => {
    getActiveHandle();
    expect(() => configureDexterConnect({ sessionTransport: 'cookie' }))
      .toThrow(expect.objectContaining({ code: 'session_transport_fixed' }));
    resetConnectSettingsForTests();
    configureDexterConnect({ sessionTransport: 'cookie' });
    getActiveHandle();
    expect(() => configureDexterConnect({ sessionTransport: 'token' }))
      .toThrow(expect.objectContaining({ code: 'session_transport_fixed' }));
    // Left out means 'token': a later call that names only the namespace is a change too.
    expect(() => configureDexterConnect({}))
      .toThrow(expect.objectContaining({ code: 'session_transport_fixed' }));
  });

  it('applies nothing from a call it refuses', () => {
    expect(() => configureDexterConnect({ storageNamespace: 'run', sessionTransport: 'session' as 'cookie' }))
      .toThrow(expect.objectContaining({ code: 'invalid_session_transport' }));
    expect(storageNamespace()).toBeNull();
  });

  it('still refuses settings it does not know', () => {
    expect(() => configureDexterConnect({ sessionTransport: 'cookie', apiBase: 'https://example.test' } as never))
      .toThrow(expect.objectContaining({ code: 'invalid_connect_settings' }));
  });
});
