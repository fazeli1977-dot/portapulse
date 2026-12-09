import assert from "node:assert/strict";
import test from "node:test";
import { createWalletEventHandlers } from "./wallet-events.js";
import { PORTALDOT_TESTNET_CHAIN_HEX, sendProofTransaction } from "./evm-wallet.js";

const TARGET_CHAIN = 420420777;

function setup() {
  const refs = {
    walletAttemptRef: { current: 1 },
    walletAccountEventRef: { current: 0 },
    walletEventAccountRef: { current: null },
    walletEventSeenRef: { current: false },
  };

  const state = {
    account: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    verified: true,
    connectionBusy: false,
    transactionBusy: true,
    message: "",
  };

  const handlers = createWalletEventHandlers({
    ...refs,
    targetChainId: TARGET_CHAIN,
    setWalletAccount: (value) => {
      state.account = value;
    },
    setWalletVerified: (value) => {
      state.verified = value;
    },
    setConnectionBusy: (value) => {
      state.connectionBusy = value;
    },
    setWalletMessage: (value) => {
      state.message = value;
    },
  });

  return { ...refs, state, ...handlers };
}

test("unexpected network change invalidates verification without unlocking a pending transaction", () => {
  const app = setup();
  app.state.connectionBusy = true;

  app.handleChainChanged("0x1");

  assert.equal(app.walletAttemptRef.current, 2);
  assert.equal(app.state.verified, false);
  assert.equal(app.state.connectionBusy, false);
  assert.equal(app.state.transactionBusy, true);
  assert.match(app.state.message, /Network changed/);
});

test("switching to the target network invalidates verification without unlocking a pending transaction", () => {
  const app = setup();
  app.state.connectionBusy = true;

  app.handleChainChanged(`0x${TARGET_CHAIN.toString(16)}`);

  assert.equal(app.walletAttemptRef.current, 1);
  assert.equal(app.state.verified, false);
  assert.equal(app.state.connectionBusy, true);
  assert.equal(app.state.transactionBusy, true);
  assert.match(app.state.message, /Network changed/);
});

test("invalid chain ID invalidates the attempt without unlocking a pending transaction", () => {
  const app = setup();
  app.state.connectionBusy = true;

  app.handleChainChanged("not-a-chain-id");

  assert.equal(app.walletAttemptRef.current, 2);
  assert.equal(app.state.verified, false);
  assert.equal(app.state.connectionBusy, false);
  assert.equal(app.state.transactionBusy, true);
});

test("accountsChanged updates the account and invalidates verification without unlocking a pending transaction", () => {
  const app = setup();
  const nextAccount = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  app.state.connectionBusy = true;

  app.handleAccountsChanged([nextAccount]);

  assert.equal(app.walletAccountEventRef.current, 1);
  assert.equal(app.walletEventAccountRef.current, nextAccount);
  assert.equal(app.state.account, nextAccount);
  assert.equal(app.state.verified, false);
  assert.equal(app.state.connectionBusy, false);
  assert.equal(app.state.transactionBusy, true);
  assert.match(app.state.message, /Account changed/);
});

test("accountsChanged with an empty list clears the wallet account without unlocking a pending transaction", () => {
  const app = setup();

  app.handleAccountsChanged([]);

  assert.equal(app.walletAccountEventRef.current, 1);
  assert.equal(app.walletEventAccountRef.current, null);
  assert.equal(app.state.account, null);
  assert.equal(app.state.verified, false);
  assert.equal(app.state.connectionBusy, false);
  assert.equal(app.state.transactionBusy, true);
  assert.match(app.state.message, /disconnected/i);
});

const TEST_ACCOUNT = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TEST_CONTRACT = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const TEST_TX_HASH = `0x${"1".repeat(64)}`;

async function startPendingProofTransaction(app) {
  let resolveReceipt;
  let notifyReceiptRequested;

  const receiptRequested = new Promise((resolve) => {
    notifyReceiptRequested = resolve;
  });

  const wallet = {
    async request({ method }) {
      if (method === "eth_chainId") return PORTALDOT_TESTNET_CHAIN_HEX;
      if (method === "eth_sendTransaction") return TEST_TX_HASH;
      if (method === "eth_getTransactionReceipt") {
        notifyReceiptRequested();
        return new Promise((resolve) => {
          resolveReceipt = resolve;
        });
      }
      throw new Error(`Unexpected wallet request: ${method}`);
    },
  };

  const transaction = (async () => {
    app.state.transactionBusy = true;
    try {
      return await sendProofTransaction(
        wallet,
        TEST_ACCOUNT,
        TEST_CONTRACT,
        "0x12345678",
      );
    } finally {
      app.state.transactionBusy = false;
    }
  })();

  await receiptRequested;

  return {
    transaction,
    resolveReceipt,
  };
}

test("accountsChanged invalidates verification without unlocking a proof transaction awaiting its receipt", async () => {
  const app = setup();
  const pending = await startPendingProofTransaction(app);

  app.handleAccountsChanged(["0xcccccccccccccccccccccccccccccccccccccccc"]);

  assert.equal(app.state.verified, false);
  assert.equal(app.state.transactionBusy, true);
  assert.match(app.state.message, /Account changed/);

  pending.resolveReceipt({ status: "0x1" });
  assert.equal(await pending.transaction, TEST_TX_HASH);
  assert.equal(app.state.transactionBusy, false);
});

test("chainChanged invalidates verification without unlocking a proof transaction awaiting its receipt", async () => {
  const app = setup();
  const pending = await startPendingProofTransaction(app);

  app.handleChainChanged("0x1");

  assert.equal(app.state.verified, false);
  assert.equal(app.state.transactionBusy, true);
  assert.match(app.state.message, /Network changed/);

  pending.resolveReceipt({ status: "0x1" });
  assert.equal(await pending.transaction, TEST_TX_HASH);
  assert.equal(app.state.transactionBusy, false);
});
