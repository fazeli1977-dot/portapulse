import { expect, test } from '@playwright/test';
import { PORTALDOT_TESTNET_CHAIN_HEX } from '../../src/lib/evm-wallet.js';

const owner = `0x${'a'.repeat(40)}`;
const nextAccount = `0x${'b'.repeat(40)}`;
const contractAddress = `0x${'c'.repeat(40)}`;
const txHash = `0x${'d'.repeat(64)}`;
const storageKey = 'portapulse.evmProof';

for (const action of ['deploy', 'pulse']) {
  for (const event of ['accountsChanged', 'chainChanged']) {
    for (const outcome of ['confirmed', 'reverted']) {
      test(`${action}: ${event} keeps wallet controls locked until receipt (${outcome})`, async ({ page }) => {
        // Serve only loopback resources; replace the unrelated dashboard RPC client.
        await page.route('**/*', (route) => {
          const url = new URL(route.request().url());
          if (url.origin !== 'http://127.0.0.1:4173') return route.abort();
          if (url.pathname.endsWith('/src/lib/portaldot.js')) {
            return route.fulfill({
              contentType: 'application/javascript',
              body: 'export async function connectApi() { throw new Error("Dashboard RPC disabled in browser tests"); }',
            });
          }
          return route.continue();
        });
        await page.routeWebSocket(/^wss?:\/\/(?!127\.0\.0\.1:4173\/)/, (socket) => socket.close());

        await page.addInitScript(({ owner, nextAccount, contractAddress, txHash, storageKey, action, targetChain }) => {
          const listeners = new Map();
          let account = owner;
          let chain = targetChain;
          let resolveReceipt;
          const receipt = new Promise((resolve) => { resolveReceipt = resolve; });
          const calls = [];

          if (action === 'pulse') {
            localStorage.setItem(storageKey, JSON.stringify({ owner, contractAddress, hash: txHash, pulseTxHash: null }));
          }

          window.ethereum = {
            on: (event, handler) => listeners.set(event, handler),
            removeListener: (event) => listeners.delete(event),
            async request({ method }) {
              calls.push(method);
              switch (method) {
                case 'eth_chainId': return chain;
                case 'eth_accounts':
                case 'eth_requestAccounts': return [account];
                case 'eth_sendTransaction': return txHash;
                case 'eth_getTransactionReceipt': return receipt;
                default: throw new Error(`Unexpected wallet request: ${method}`);
              }
            },
          };
          window.walletTest = {
            calls,
            fire(event) {
              if (event === 'accountsChanged') {
                account = nextAccount;
                listeners.get(event)([account]);
              } else {
                chain = '0x1';
                listeners.get(event)(chain);
              }
            },
            settle(outcome) {
              resolveReceipt({ status: outcome === 'confirmed' ? '0x1' : '0x0', contractAddress });
            },
          };
        }, { owner, nextAccount, contractAddress, txHash, storageKey, action, targetChain: PORTALDOT_TESTNET_CHAIN_HEX });

        await page.goto('./');
        const connect = page.getByRole('button', { name: /Connect MetaMask|Connecting|Verify network|0xaaaa/ });
        const deploy = page.getByRole('button', { name: /Deploy proof contract/ });
        const pulse = page.getByRole('button', { name: /Send on-chain pulse/ });
        const verificationRequired = page.getByText('Account detected · Network verification required');
        await connect.click();
        await expect(page.getByText('Connected · Portaldot V3 Testnet verified', { exact: true })).toBeVisible();
        await (action === 'deploy' ? deploy : pulse).click();
        const calls = () => page.evaluate(() => window.walletTest.calls);
        await expect.poll(calls).toContain('eth_getTransactionReceipt');
        await expect(connect).toBeDisabled();

        await page.evaluate((event) => window.walletTest.fire(event), event);
        await expect(verificationRequired).toBeVisible();
        await expect(connect).toBeDisabled();
        await expect(deploy).toBeDisabled();
        await expect(pulse).toBeDisabled();
        expect((await calls()).filter((method) => method === 'eth_sendTransaction')).toHaveLength(1);

        await page.evaluate((outcome) => window.walletTest.settle(outcome), outcome);
        await expect(connect).toBeEnabled();
        await expect(verificationRequired).toBeVisible();
        await expect(deploy).toBeDisabled();
        await expect(pulse).toBeDisabled();
        await expect(page.getByRole('status')).toHaveText(
          outcome === 'confirmed' ? /confirmed on Portaldot V3 Testnet/ : /was mined but reverted/,
        );

        const proof = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), storageKey);
        if (action === 'deploy') {
          expect(proof?.contractAddress ?? null).toBe(outcome === 'confirmed' ? contractAddress : null);
        } else {
          expect(proof.pulseTxHash).toBe(outcome === 'confirmed' ? txHash : null);
        }
      });
    }
  }
}
