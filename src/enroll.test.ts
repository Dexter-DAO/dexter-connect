import { describe, expect, it, vi } from 'vitest';
import { createWallet, DEXTER_WALLET_CLOSED_CODE, DEXTER_WALLET_CLOSED_MESSAGE } from './enroll';

describe('createWallet (closed)', () => {
  it('rejects with dexter_wallet_closed before any network call, window or passkey prompt', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(createWallet({ name: 'Mine', transport: 'popup' })).rejects.toMatchObject({
      name: 'ConnectError', code: DEXTER_WALLET_CLOSED_CODE, message: DEXTER_WALLET_CLOSED_MESSAGE,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('uses the code and message the hosted /connect page sends', () => {
    expect(DEXTER_WALLET_CLOSED_CODE).toBe('dexter_wallet_closed');
    expect(DEXTER_WALLET_CLOSED_MESSAGE).toBe("Dexter Wallet is now Dexter Account. Your Account works at dexter.cash; this app can't use it yet.");
  });
});
