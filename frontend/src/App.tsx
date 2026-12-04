import { useCallback, useEffect, useMemo, useState } from "react";
import {
  WALLET_META,
  clearActiveWallet,
  connectWallet,
  getAccounts,
  getActiveProvider,
  getChainId,
  getContractAddress,
  getExplorerUrl,
  getStoredWalletChoice,
  isAnyWalletInstalled,
  isMetaMaskInstalled,
  isPhantomInstalled,
  setActiveWallet,
  type WalletChoice,
} from "./lib/genlayer";
import { BountyJudge, type Bounty } from "./lib/bountyJudge";

const WEI_PER_GEN = 10n ** 18n;

function fmtGen(wei: bigint): string {
  const whole = wei / WEI_PER_GEN;
  const frac = wei % WEI_PER_GEN;
  if (frac === 0n) return `${whole} GEN`;
  const fracStr = frac.toString().padStart(18, "0").replace(/0+$/, "").slice(0, 4);
  return `${whole}.${fracStr} GEN`;
}

function shortAddr(addr: string): string {
  if (!addr) return "—";
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

/** Only render an evidence URL as a clickable link if it is http(s).
 * On-chain evidence_url is hunter-controlled; rendering it as href
 * verbatim would allow javascript:/data: URIs to run when clicked
 * (see review finding F-01). Returns "" for anything unsafe. */
function safeHttpUrl(url: string): string {
  if (!url) return "";
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
}

/** Parse "Rubric items met: 1, 2. Items failed: 3." out of a reasons
 * string, so the bounty card can show the per-item breakdown as chips.
 * Returns null when the reasons do not carry the lists. */
function parseVerdictItems(reasons: string): { met: string[]; failed: string[] } | null {
  const m = reasons.match(/Rubric items met: ([^.]*)\. Items failed: ([^.]*)\./);
  if (!m) return null;
  const split = (s: string) =>
    s.trim() === "none" ? [] : s.split(",").map((x) => x.trim()).filter(Boolean);
  return { met: split(m[1]), failed: split(m[2]) };
}

function VerdictBreakdown({ reasons }: { reasons: string }) {
  const items = parseVerdictItems(reasons);
  if (!items || (items.met.length === 0 && items.failed.length === 0)) return null;
  return (
    <p className="verdict-items">
      {items.met.map((n) => (
        <span key={`met-${n}`} className="verdict-item verdict-item-met">
          ✓ Item {n} met
        </span>
      ))}
      {items.failed.map((n) => (
        <span key={`failed-${n}`} className="verdict-item verdict-item-failed">
          ✗ Item {n} failed
        </span>
      ))}
    </p>
  );
}

function statusLabel(status: string): string {
  switch (status) {
    case "open":
      return "Open";
    case "submitted":
      return "Submitted — awaiting judge";
    case "accepted":
      return "Accepted — paid";
    case "partial":
      return "Partially accepted — split paid";
    case "rejected":
      return "Rejected — refunded";
    case "cancelled":
      return "Cancelled — refunded";
    default:
      return status;
  }
}

/** "29 Nov 2026, 19:41 UTC" for a unix-seconds timestamp (0 → "—"). */
function fmtDateTime(ts: number): string {
  if (!ts) return "—";
  return new Date(ts * 1000).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  });
}

/** "6d 23h 59m" until recoverable_at, or "now" once it has passed. */
function fmtCountdown(recoverableAt: number, now: number): string {
  if (!recoverableAt) return "—";
  const diff = recoverableAt - now;
  if (diff <= 0) return "now";
  const d = Math.floor(diff / 86400);
  const h = Math.floor((diff % 86400) / 3600);
  const m = Math.floor((diff % 3600) / 60);
  return `${d}d ${h}h ${m}m`;
}

export default function App() {
  const [account, setAccount] = useState<string>("");
  const [chainId, setChainId] = useState<number>(0);
  const [contractAddress, setContractAddress] = useState<string>(
    getContractAddress()
  );
  const [addressInput, setAddressInput] = useState<string>(getContractAddress());
  const [bounties, setBounties] = useState<Bounty[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string>("");
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  // Wallet the user picked in the chooser (MetaMask or Phantom).
  const [wallet, setWallet] = useState<WalletChoice | null>(null);
  const [showChooser, setShowChooser] = useState(false);
  // Unix seconds, re-rendered every 30s so the recovery countdown stays live.
  const [now, setNow] = useState<number>(() => Math.floor(Date.now() / 1000));

  // Create-bounty form
  const [title, setTitle] = useState("");
  const [rubric, setRubric] = useState(
    "1) The deliverable is complete.\n2) The evidence link shows the finished work.\n3) No placeholder or lorem ipsum text."
  );
  const [rewardGen, setRewardGen] = useState("1");

  // Submit-deliverable form (per bounty, keyed by id)
  const [submittingFor, setSubmittingFor] = useState<number | null>(null);
  const [deliverable, setDeliverable] = useState("");
  const [evidenceUrl, setEvidenceUrl] = useState("");

  const judge = useMemo(
    () =>
      new BountyJudge(
        contractAddress || undefined,
        account || undefined,
        getActiveProvider()
      ),
    [contractAddress, account, wallet]
  );

  const refresh = useCallback(async () => {
    if (!contractAddress) {
      setBounties([]);
      return;
    }
    setLoading(true);
    try {
      const list = await judge.getAllBounties();
      setBounties(list);
    } catch (e: any) {
      setNotice({ kind: "err", text: `Failed to load bounties: ${e.message}` });
    } finally {
      setLoading(false);
    }
  }, [judge, contractAddress]);

  // Runs once on mount: restore the saved wallet choice (or label the
  // detected provider) and pick up an already-connected account. Kept
  // separate from the refresh effect below on purpose: the refresh
  // callback changes identity whenever the account changes, and re-running
  // this detection then would undo a Disconnect (getAccounts would
  // re-detect the same address right after the user disconnected).
  useEffect(() => {
    const stored = getStoredWalletChoice();
    if (stored) {
      setActiveWallet(stored);
      setWallet(stored);
    } else {
      // No stored choice: label the detected provider, if any, so the
      // header shows which wallet the auto-detected account belongs to.
      const p = getActiveProvider();
      if (p?.isMetaMask) setWallet("metamask");
      else if (p?.isPhantom) setWallet("phantom");
    }
    getAccounts().then((accs) => {
      if (accs[0]) setAccount(accs[0]);
    });
    setChainId(getChainId());
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    const t = setInterval(
      () => setNow(Math.floor(Date.now() / 1000)),
      30_000
    );
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const provider = getActiveProvider();
    if (!provider?.on) return;
    const onAccounts = (accs: string[]) => setAccount(accs[0] || "");
    const onChain = () => window.location.reload();
    provider.on("accountsChanged", onAccounts);
    provider.on("chainChanged", onChain);
    return () => {
      provider.removeListener?.("accountsChanged", onAccounts);
      provider.removeListener?.("chainChanged", onChain);
    };
  }, [wallet]);

  async function onConnect(choice: WalletChoice) {
    setNotice(null);
    setShowChooser(false);
    try {
      const { address, wallet: connectedWallet } = await connectWallet(choice);
      setWallet(connectedWallet);
      setAccount(address);
      setChainId(await getChainId());
      setNotice({
        kind: "ok",
        text: `Connected with ${WALLET_META[connectedWallet].label} as ${address}`,
      });
    } catch (e: any) {
      setNotice({ kind: "err", text: e.message });
    }
  }

  function onDisconnect() {
    clearActiveWallet();
    setWallet(null);
    setAccount("");
    setNotice({
      kind: "ok",
      text: "Wallet disconnected. Choose a wallet to connect again.",
    });
  }

  function onSaveAddress() {
    const addr = addressInput.trim();
    if (addr && !/^0x[0-9a-fA-F]{40}$/.test(addr)) {
      setNotice({ kind: "err", text: "Contract address must be a 0x address (40 hex chars)." });
      return;
    }
    setContractAddress(addr);
    setNotice({
      kind: "ok",
      text: addr ? "Contract address saved for this session." : "Contract address cleared.",
    });
  }

  async function runAction(label: string, fn: () => Promise<any>, doneMsg: string) {
    setBusy(label);
    setNotice(null);
    try {
      await fn();
      setNotice({ kind: "ok", text: doneMsg });
      await refresh();
    } catch (e: any) {
      setNotice({ kind: "err", text: `${label} failed: ${e.message}` });
    } finally {
      setBusy("");
    }
  }

  async function onCreateBounty(e: React.FormEvent) {
    e.preventDefault();
    if (!account) {
      setNotice({ kind: "err", text: "Connect your wallet first." });
      return;
    }
    const rewardWei = BigInt(Math.round(parseFloat(rewardGen) * 1e18));
    if (rewardWei <= 0n) {
      setNotice({ kind: "err", text: "Reward must be greater than 0 GEN." });
      return;
    }
    await runAction("create", () => judge.createBounty(title.trim(), rubric.trim(), rewardWei), "Bounty created — reward locked in escrow.");
    setTitle("");
  }

  async function onSubmitDeliverable(bountyId: number) {
    if (!account) {
      setNotice({ kind: "err", text: "Connect your wallet first." });
      return;
    }
    await runAction(
      `submit-${bountyId}`,
      () => judge.submitDeliverable(bountyId, deliverable.trim(), evidenceUrl.trim()),
      "Deliverable submitted — anyone can now call Judge."
    );
    setSubmittingFor(null);
    setDeliverable("");
    setEvidenceUrl("");
  }

  const isPoster = (b: Bounty) =>
    account && b.poster.toLowerCase() === account.toLowerCase();
  const canSubmit = (b: Bounty) => b.status === "open" && account && !isPoster(b);
  const canJudge = (b: Bounty) => b.status === "submitted";
  const canCancel = (b: Bounty) => b.status === "open" && isPoster(b);
  // Recovery: submitted + poster + the 7-day deadline has passed. Before the
  // deadline the contract reverts, so the button stays hidden until then.
  const canRecover = (b: Bounty) =>
    b.status === "submitted" &&
    isPoster(b) &&
    b.recoverable_at > 0 &&
    now >= b.recoverable_at;

  return (
    <div className="page">
      <header className="header">
        <div>
          <h1>BountyJudge</h1>
          <p className="subtitle">
            On-chain AI bounty judge on GenLayer. Post a bounty with a rubric,
            lock GEN in escrow — an Intelligent Contract fetches the evidence,
            judges the deliverable, and pays or refunds automatically.
          </p>
        </div>
        <div className="wallet">
          {account ? (
            <>
              <span className="addr">
                {wallet ? `${WALLET_META[wallet].label} · ` : ""}
                {shortAddr(account)}
              </span>
              <span className="chain">chain {chainId || "?"}</span>
              <span className="wallet-actions">
                <button className="mini" onClick={() => setShowChooser(true)}>
                  Switch wallet
                </button>
                <button className="mini" onClick={onDisconnect}>
                  Disconnect
                </button>
              </span>
            </>
          ) : (
            <>
              <button onClick={() => setShowChooser(true)}>
                Connect wallet
              </button>
              {!isAnyWalletInstalled() && (
                <p className="hint">
                  No wallet detected — install MetaMask or Phantom to sign
                  transactions.
                </p>
              )}
            </>
          )}
        </div>
      </header>

      {notice && (
        <div className={`notice ${notice.kind === "ok" ? "notice-ok" : "notice-err"}`}>
          {notice.text}
        </div>
      )}

      {showChooser && (
        <div className="modal-overlay" onClick={() => setShowChooser(false)}>
          <div
            className="modal"
            role="dialog"
            aria-label="Choose a wallet"
            onClick={(e) => e.stopPropagation()}
          >
            <h2>Connect a wallet</h2>
            <p className="muted">
              Choose which wallet signs your BountyJudge transactions on
              GenLayer Bradbury.
            </p>
            <div className="wallet-options">
              {(["metamask", "phantom"] as WalletChoice[]).map((choice) => {
                const installed =
                  choice === "metamask"
                    ? isMetaMaskInstalled()
                    : isPhantomInstalled();
                return (
                  <div key={choice} className="wallet-option">
                    <div>
                      <strong>{WALLET_META[choice].label}</strong>
                      <p className="muted">
                        {installed ? "Installed" : "Not installed"}
                      </p>
                    </div>
                    {installed ? (
                      <button onClick={() => onConnect(choice)}>Connect</button>
                    ) : (
                      <a
                        href={WALLET_META[choice].installUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Install {WALLET_META[choice].label}
                      </a>
                    )}
                  </div>
                );
              })}
            </div>
            <button
              className="secondary"
              onClick={() => setShowChooser(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <section className="card">
        <h2>Contract</h2>
        <p className="muted">
          Point the app at your deployed BountyJudge contract (Bradbury testnet).
          Explorer:{" "}
          <a href={getExplorerUrl()} target="_blank" rel="noreferrer">
            {getExplorerUrl()}
          </a>
        </p>
        <div className="row">
          <input
            value={addressInput}
            onChange={(e) => setAddressInput(e.target.value)}
            placeholder="0x… BountyJudge contract address"
            spellCheck={false}
          />
          <button onClick={onSaveAddress}>Use contract</button>
          <button onClick={refresh} disabled={loading || !contractAddress}>
            {loading ? "Loading…" : "Refresh"}
          </button>
        </div>
        {!contractAddress && (
          <p className="hint">
            No contract configured yet. Deploy contracts/BountyJudge.py to Bradbury
            (see README), then paste its address here.
          </p>
        )}
      </section>

      <section className="card">
        <h2>Create a bounty</h2>
        <form onSubmit={onCreateBounty}>
          <label>
            Title
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Build a landing page"
              required
            />
          </label>
          <label>
            Rubric — numbered requirements the judge checks
            <textarea
              value={rubric}
              onChange={(e) => setRubric(e.target.value)}
              rows={4}
              required
            />
          </label>
          <label>
            Reward (GEN, testnet — locked in escrow)
            <input
              value={rewardGen}
              onChange={(e) => setRewardGen(e.target.value)}
              inputMode="decimal"
              placeholder="1"
              required
            />
          </label>
          <button type="submit" disabled={busy === "create" || !account || !contractAddress}>
            {busy === "create" ? "Creating…" : "Create bounty (payable)"}
          </button>
          {!account && <p className="hint">Connect your wallet to create a bounty.</p>}
        </form>
      </section>

      <section className="card">
        <h2>Bounties ({bounties.length})</h2>
        {loading && <p className="muted">Loading…</p>}
        {!loading && bounties.length === 0 && (
          <p className="muted">
            No bounties yet. Create one above — it will appear here once the
            transaction is accepted.
          </p>
        )}
        <div className="bounties">
          {bounties.map((b) => (
            <article key={b.id} className="bounty">
              <div className="bounty-head">
                <h3>
                  #{b.id} — {b.title}
                </h3>
                <span className={`badge badge-${b.status}`}>{statusLabel(b.status)}</span>
              </div>
              <dl>
                <div>
                  <dt>Reward</dt>
                  <dd>{fmtGen(b.reward)}</dd>
                </div>
                <div>
                  <dt>Poster</dt>
                  <dd>{shortAddr(b.poster)}</dd>
                </div>
                <div>
                  <dt>Hunter</dt>
                  <dd>{shortAddr(b.hunter)}</dd>
                </div>
              </dl>
              <p className="rubric">
                <strong>Rubric:</strong> {b.rubric}
              </p>
              {b.deliverable && (
                <p>
                  <strong>Deliverable:</strong> {b.deliverable}{" "}
                  {b.evidence_url && safeHttpUrl(b.evidence_url) ? (
                    <a href={safeHttpUrl(b.evidence_url)} target="_blank" rel="noreferrer">
                      evidence ↗
                    </a>
                  ) : (
                    <span className="muted">(evidence link not shown — non-http URL)</span>
                  )}
                </p>
              )}
              {b.verdict && (
                <>
                  <p className={`verdict verdict-${b.verdict}`}>
                    <strong>Verdict: {b.verdict}</strong> — {b.reasons}
                  </p>
                  <VerdictBreakdown reasons={b.reasons} />
                </>
              )}
              {b.status === "submitted" && (
                <p className="recovery">
                  <strong>Submitted:</strong> {fmtDateTime(b.submitted_at)}
                  {" · "}
                  <strong>Recoverable:</strong> {fmtDateTime(b.recoverable_at)}
                  {b.recoverable_at > 0 &&
                    (now >= b.recoverable_at
                      ? " — recovery is available now."
                      : ` — recoverable in ${fmtCountdown(b.recoverable_at, now)}. If judging never completes, the poster can reclaim the full reward after this deadline.`)}
                </p>
              )}
              <div className="actions">
                {canSubmit(b) && (
                  <button onClick={() => setSubmittingFor(submittingFor === b.id ? null : b.id)}>
                    {submittingFor === b.id ? "Cancel" : "Submit deliverable"}
                  </button>
                )}
                {canJudge(b) && (
                  <button
                    onClick={() =>
                      runAction(
                        `judge-${b.id}`,
                        () => judge.judgeBounty(b.id),
                        "Judge finished — verdict recorded on-chain."
                      )
                    }
                    disabled={busy === `judge-${b.id}`}
                  >
                    {busy === `judge-${b.id}` ? "Judging…" : "Judge (AI)"}
                  </button>
                )}
                {canCancel(b) && (
                  <button
                    className="danger"
                    onClick={() =>
                      runAction(
                        `cancel-${b.id}`,
                        () => judge.cancelBounty(b.id),
                        "Bounty cancelled — reward refunded."
                      )
                    }
                    disabled={busy === `cancel-${b.id}`}
                  >
                    Cancel + refund
                  </button>
                )}
                {canRecover(b) && (
                  <button
                    className="danger"
                    onClick={() =>
                      runAction(
                        `recover-${b.id}`,
                        () => judge.recoverBounty(b.id),
                        "Reward recovered — bounty cancelled and refunded in full."
                      )
                    }
                    disabled={busy === `recover-${b.id}`}
                  >
                    {busy === `recover-${b.id}` ? "Recovering…" : "Recover reward"}
                  </button>
                )}
              </div>
              {submittingFor === b.id && (
                <div className="submit-form">
                  <label>
                    Deliverable summary
                    <textarea
                      value={deliverable}
                      onChange={(e) => setDeliverable(e.target.value)}
                      rows={3}
                      placeholder="What did you build? Summarise it here."
                      required
                    />
                  </label>
                  <label>
                    Evidence URL (the judge fetches this page)
                    <input
                      value={evidenceUrl}
                      onChange={(e) => setEvidenceUrl(e.target.value)}
                      placeholder="https://…"
                      required
                    />
                  </label>
                  <button
                    onClick={() => onSubmitDeliverable(b.id)}
                    disabled={busy === `submit-${b.id}` || !deliverable.trim() || !evidenceUrl.trim()}
                  >
                    {busy === `submit-${b.id}` ? "Submitting…" : "Submit"}
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      </section>

      <footer className="footer">
        <p className="muted">
          Testnet only (Bradbury). Rewards are testnet GEN from the faucet — no
          real funds. If a bounty is rejected, the reward is refunded to the
          poster in full; if accepted, it is paid to the hunter; if partially
          accepted, the hunter is paid the share for the rubric items met
          and the poster is refunded the rest. If judging
          never completes, the poster can recover the full reward once the
          7-day recovery deadline shown on the bounty has passed — no funds
          are ever stuck.
        </p>
      </footer>
    </div>
  );
}
