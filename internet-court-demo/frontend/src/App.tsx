import { useCallback, useEffect, useMemo, useState } from "react";
import {
  connectWallet,
  getAccounts,
  getChainId,
  getContractAddress,
  getExplorerUrl,
  isMetaMaskInstalled,
} from "./lib/genlayer";
import { InternetCourt, type Bounty } from "./lib/internetCourt";

const WEI_PER_GEN = 10n ** 18n;
const KLEROS_CASE_URL = "https://v2.kleros.builders/#/cases/";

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

function statusLabel(status: string): string {
  switch (status) {
    case "open":
      return "Open";
    case "submitted":
      return "Submitted — awaiting judge";
    case "judged":
      return "Judged — appeal window open";
    case "appealed":
      return "Appealed — Kleros jury deciding";
    case "accepted":
      return "Accepted — paid";
    case "rejected":
      return "Rejected — refunded";
    case "resolved":
      return "Resolved — Kleros ruling executed";
    case "cancelled":
      return "Cancelled — refunded";
    default:
      return status;
  }
}

function rulingLabel(ruling: number): string {
  switch (ruling) {
    case 1:
      return "Refund poster";
    case 2:
      return "Pay hunter";
    case 0:
      return "Refuse to arbitrate — GenLayer verdict stands";
    default:
      return `Ruling ${ruling}`;
  }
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

  const court = useMemo(
    () => new InternetCourt(contractAddress || undefined, account || undefined),
    [contractAddress, account]
  );

  const refresh = useCallback(async () => {
    if (!contractAddress) {
      setBounties([]);
      return;
    }
    setLoading(true);
    try {
      const list = await court.getAllBounties();
      setBounties(list);
    } catch (e: any) {
      setNotice({ kind: "err", text: `Failed to load bounties: ${e.message}` });
    } finally {
      setLoading(false);
    }
  }, [court, contractAddress]);

  useEffect(() => {
    getAccounts().then((accs) => {
      if (accs[0]) setAccount(accs[0]);
    });
    setChainId(getChainId());
    refresh();
  }, [refresh]);

  useEffect(() => {
    const provider = (window as any).ethereum;
    if (!provider?.on) return;
    const onAccounts = (accs: string[]) => setAccount(accs[0] || "");
    const onChain = () => window.location.reload();
    provider.on("accountsChanged", onAccounts);
    provider.on("chainChanged", onChain);
    return () => {
      provider.removeListener?.("accountsChanged", onAccounts);
      provider.removeListener?.("chainChanged", onChain);
    };
  }, []);

  async function onConnect() {
    setNotice(null);
    try {
      const addr = await connectWallet();
      setAccount(addr);
      setChainId(await getChainId());
      setNotice({ kind: "ok", text: `Connected as ${addr}` });
    } catch (e: any) {
      setNotice({ kind: "err", text: e.message });
    }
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
    await runAction("create", () => court.createBounty(title.trim(), rubric.trim(), rewardWei), "Bounty created — reward locked in escrow.");
    setTitle("");
  }

  async function onSubmitDeliverable(bountyId: number) {
    if (!account) {
      setNotice({ kind: "err", text: "Connect your wallet first." });
      return;
    }
    await runAction(
      `submit-${bountyId}`,
      () => court.submitDeliverable(bountyId, deliverable.trim(), evidenceUrl.trim()),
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
  const canFinalize = (b: Bounty) => b.status === "judged";
  const canCancel = (b: Bounty) => b.status === "open" && isPoster(b);

  return (
    <div className="page">
      <header className="header">
        <div>
          <h1>Internet Court</h1>
          <p className="subtitle">
            AI jury first, human jury on appeal. Post a bounty with a rubric,
            lock GEN in escrow — a GenLayer Intelligent Contract judges the
            deliverable, and a disputed verdict escalates to a Kleros human
            jury (Agentic Commerce Court) whose ruling executes back on-chain.
          </p>
        </div>
        <div className="wallet">
          {account ? (
            <>
              <span className="addr">{shortAddr(account)}</span>
              <span className="chain">chain {chainId || "?"}</span>
            </>
          ) : (
            <button onClick={onConnect} disabled={!isMetaMaskInstalled()}>
              Connect MetaMask
            </button>
          )}
          {!isMetaMaskInstalled() && (
            <p className="hint">MetaMask is required to sign transactions.</p>
          )}
        </div>
      </header>

      {notice && (
        <div className={`notice ${notice.kind === "ok" ? "notice-ok" : "notice-err"}`}>
          {notice.text}
        </div>
      )}

      <section className="card">
        <h2>How it works</h2>
        <ol className="steps">
          <li><strong>Post</strong> — the poster locks GEN in escrow with a numbered rubric.</li>
          <li><strong>Submit</strong> — a hunter delivers the work with an evidence URL.</li>
          <li><strong>Judge</strong> — GenLayer&apos;s AI jury checks every rubric item and records a verdict. No payout yet.</li>
          <li><strong>Appeal or finalize</strong> — a disputed verdict escalates to a Kleros human jury; otherwise anyone can finalize and pay per the GenLayer verdict.</li>
        </ol>
        <p className="muted">
          Appeals run through a relay (see the repo&apos;s relay/): it creates the
          Kleros dispute on Arbitrum Sepolia, records the dispute id on
          GenLayer, then reads the ruling on-chain and executes it. GenLayer
          cannot read Arbitrum, so the relay is a trusted off-chain bridge
          that prints every transaction hash for independent verification.
        </p>
      </section>

      <section className="card">
        <h2>Contract</h2>
        <p className="muted">
          Point the app at your deployed AppealableBountyJudge contract (Studionet testnet).
          Explorer:{" "}
          <a href={getExplorerUrl()} target="_blank" rel="noreferrer">
            {getExplorerUrl()}
          </a>
        </p>
        <div className="row">
          <input
            value={addressInput}
            onChange={(e) => setAddressInput(e.target.value)}
            placeholder="0x… AppealableBountyJudge contract address"
            spellCheck={false}
          />
          <button onClick={onSaveAddress}>Use contract</button>
          <button onClick={refresh} disabled={loading || !contractAddress}>
            {loading ? "Loading…" : "Refresh"}
          </button>
        </div>
        {!contractAddress && (
          <p className="hint">
            No contract configured yet. Deploy contracts/AppealableBountyJudge.py to Studionet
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
                  {b.evidence_url && (
                    <a href={b.evidence_url} target="_blank" rel="noreferrer">
                      evidence ↗
                    </a>
                  )}
                </p>
              )}
              {b.verdict && (
                <p className={`verdict verdict-${b.verdict}`}>
                  <strong>Verdict: {b.verdict}</strong> — {b.reasons}
                </p>
              )}
              {b.kleros_dispute_id > 0 && (
                <p className="kleros">
                  <strong>Kleros appeal:</strong>{" "}
                  <a href={`${KLEROS_CASE_URL}${b.kleros_dispute_id}`} target="_blank" rel="noreferrer">
                    Case #{b.kleros_dispute_id} ↗
                  </a>
                  {b.status === "resolved" && (
                    <> — ruling: <strong>{rulingLabel(b.kleros_ruling)}</strong></>
                  )}
                  {b.status === "appealed" && (
                    <> — jurors are deciding (Agentic Commerce Court, ~1–2h on testnet).</>
                  )}
                </p>
              )}
              {b.status === "judged" && (
                <p className="muted">
                  Verdict recorded, no payout yet. If nobody appeals, anyone can
                  finalize and pay per the GenLayer verdict. To appeal, the
                  relay creates a Kleros dispute (see README — relay/).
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
                        () => court.judgeBounty(b.id),
                        "Judge finished — verdict recorded on-chain."
                      )
                    }
                    disabled={busy === `judge-${b.id}`}
                  >
                    {busy === `judge-${b.id}` ? "Judging…" : "Judge (AI)"}
                  </button>
                )}
                {canFinalize(b) && (
                  <button
                    onClick={() =>
                      runAction(
                        `finalize-${b.id}`,
                        () => court.finalizeBounty(b.id),
                        "Bounty finalized — paid per the GenLayer verdict."
                      )
                    }
                    disabled={busy === `finalize-${b.id}`}
                  >
                    {busy === `finalize-${b.id}` ? "Finalizing…" : "Finalize (no appeal)"}
                  </button>
                )}
                {canCancel(b) && (
                  <button
                    className="danger"
                    onClick={() =>
                      runAction(
                        `cancel-${b.id}`,
                        () => court.cancelBounty(b.id),
                        "Bounty cancelled — reward refunded."
                      )
                    }
                    disabled={busy === `cancel-${b.id}`}
                  >
                    Cancel + refund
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
          Testnet only (GenLayer Studionet + Arbitrum Sepolia). Rewards are
          testnet GEN from the faucet — no real funds. A judged bounty pays
          out only when finalized (no appeal) or resolved (Kleros ruling
          executed by the relay): ruling 1 refunds the poster, ruling 2 pays
          the hunter, ruling 0 leaves the GenLayer verdict standing. Proven
          live end-to-end on 26 Nov 2026: bounty 1 was judged, appealed,
          Kleros dispute 220 ruled 0, bounty resolved &apos;accepted&apos;,
          hunter paid 1 GEN.
        </p>
      </footer>
    </div>
  );
}
