/**
 * Typed wrapper around the deployed AppealableBountyJudge Intelligent Contract.
 * Follows the genlayer-js read/write pattern: readContract for views,
 * writeContract (+ value for payable) for state changes, then wait for an
 * ACCEPTED receipt. Fee presets mirror the GenLayer fee model; Studionet
 * requires an explicit fee preset, so the estimate is mandatory here.
 *
 * Appeal and resolve are relay-only by design: appeal_bounty records a
 * Kleros dispute that the relay created on Arbitrum Sepolia, and
 * resolve_appeal executes the ruling the relay read on-chain. The
 * frontend shows the Kleros case link and ruling; it never calls those
 * two methods. See ../README.md and ../../relay/relay.js.
 */
import { createGenLayerClient, getContractAddress } from "./genlayer";

export interface Bounty {
  id: number;
  poster: string;
  title: string;
  rubric: string;
  reward: bigint;
  status: string;
  hunter: string;
  deliverable: string;
  evidence_url: string;
  verdict: string;
  reasons: string;
  /** Kleros dispute id on Arbitrum Sepolia (0 = no appeal). */
  kleros_dispute_id: number;
  /** 0 = none/refuse, 1 = refund poster, 2 = pay hunter. */
  kleros_ruling: number;
}

export interface TransactionReceipt {
  status: string;
  hash: string;
  blockNumber?: number;
  [key: string]: any;
}

/** Recursively turn genlayer-js Maps (TreeMap / dataclass) into plain objects. */
function toPlain(value: any): any {
  if (value instanceof Map) {
    const obj: Record<string, any> = {};
    for (const [k, v] of value.entries()) obj[String(k)] = toPlain(v);
    return obj;
  }
  if (Array.isArray(value)) return value.map(toPlain);
  return value;
}

function bountyFromRaw(raw: any): Bounty {
  const o = toPlain(raw);
  return {
    id: Number(o.id ?? 0),
    poster: String(o.poster ?? ""),
    title: String(o.title ?? ""),
    rubric: String(o.rubric ?? ""),
    reward: BigInt(o.reward ?? 0),
    status: String(o.status ?? ""),
    hunter: String(o.hunter ?? ""),
    deliverable: String(o.deliverable ?? ""),
    evidence_url: String(o.evidence_url ?? ""),
    verdict: String(o.verdict ?? ""),
    reasons: String(o.reasons ?? ""),
    kleros_dispute_id: Number(o.kleros_dispute_id ?? 0),
    kleros_ruling: Number(o.kleros_ruling ?? 0),
  };
}

export class InternetCourt {
  private contractAddress: `0x${string}`;
  private client: any;

  constructor(contractAddress?: string, account?: string | null) {
    this.contractAddress = (contractAddress ||
      getContractAddress()) as `0x${string}`;
    this.client = createGenLayerClient(account || undefined);
  }

  updateAccount(address: string): void {
    this.client = createGenLayerClient(address);
  }

  requireAddress(): void {
    if (!this.contractAddress) {
      throw new Error(
        "No contract address configured — set VITE_CONTRACT_ADDRESS to the deployed AppealableBountyJudge address."
      );
    }
  }

  /**
   * Build the fee preset for a write (genlayer-js 2.x).
   * Fees are MANDATORY on Studionet — a write without them fails. First
   * try the method-specific simulation-based estimate
   * (estimateTransactionFeesForWrite); if the simulation is unavailable,
   * fall back to the generic network preset. Returns undefined only when
   * both fail — the write then surfaces the "fees are required" error
   * instead of failing silently.
   */
  private async estimateFees(
    functionName: string,
    args: unknown[],
    value: bigint = 0n
  ): Promise<Record<string, unknown> | undefined> {
    try {
      if (typeof this.client?.estimateTransactionFeesForWrite === "function") {
        const est = await this.client.estimateTransactionFeesForWrite({
          address: this.contractAddress,
          functionName,
          args,
          value,
        });
        if (est?.distribution) {
          const fees: Record<string, unknown> = { distribution: est.distribution };
          if (est.messageAllocations) fees.messageAllocations = est.messageAllocations;
          if (est.feeValue !== undefined) fees.feeValue = est.feeValue;
          return fees;
        }
      }
    } catch {
      // Fall through to the generic preset below.
    }
    try {
      if (typeof this.client?.estimateTransactionFees === "function") {
        const est = await this.client.estimateTransactionFees();
        const e = est?.estimate ?? est;
        if (e?.distribution) {
          const fees: Record<string, unknown> = { distribution: e.distribution };
          if (e.messageAllocations) fees.messageAllocations = e.messageAllocations;
          if (e.feeValue !== undefined) fees.feeValue = e.feeValue;
          return fees;
        }
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  private async write(
    functionName: string,
    args: unknown[],
    value: bigint = 0n
  ): Promise<TransactionReceipt> {
    this.requireAddress();
    const fees = await this.estimateFees(functionName, args, value);
    const txHash = await this.client.writeContract({
      address: this.contractAddress,
      functionName,
      args,
      value,
      ...(fees ? { fees } : {}),
    });
    const receipt = await this.client.waitForTransactionReceipt({
      hash: txHash,
      status: "ACCEPTED" as any,
      retries: 24,
      interval: 5000,
    });
    return receipt as TransactionReceipt;
  }

  async getBountyCount(): Promise<number> {
    this.requireAddress();
    const count = await this.client.readContract({
      address: this.contractAddress,
      functionName: "get_bounty_count",
      args: [],
    });
    return Number(count);
  }

  async getBounty(bountyId: number): Promise<Bounty> {
    this.requireAddress();
    const raw = await this.client.readContract({
      address: this.contractAddress,
      functionName: "get_bounty",
      args: [bountyId],
    });
    return bountyFromRaw(raw);
  }

  async getAllBounties(): Promise<Bounty[]> {
    this.requireAddress();
    // NOTE 2026-11-30: get_all_bounties fails on the Studionet RPC
    // (gen_call cannot handle the dict-of-dicts return: "Missing or
    // invalid parameters"), while get_bounty_count and get_bounty(id)
    // work fine. List via count + per-id reads instead.
    const count = await this.getBountyCount();
    const list: Bounty[] = [];
    for (let i = 0; i < count; i++) {
      list.push(await this.getBounty(i));
    }
    return list.sort((a, b) => a.id - b.id);
  }

  async createBounty(
    title: string,
    rubric: string,
    rewardWei: bigint
  ): Promise<TransactionReceipt> {
    return this.write("create_bounty", [title, rubric], rewardWei);
  }

  async submitDeliverable(
    bountyId: number,
    deliverable: string,
    evidenceUrl: string
  ): Promise<TransactionReceipt> {
    return this.write("submit_deliverable", [bountyId, deliverable, evidenceUrl]);
  }

  async judgeBounty(bountyId: number): Promise<TransactionReceipt> {
    return this.write("judge_bounty", [bountyId]);
  }

  /**
   * Close a judged bounty with no appeal: pay per the GenLayer verdict
   * (accepted -> hunter, rejected -> poster). Anyone may call it once
   * the bounty is "judged".
   */
  async finalizeBounty(bountyId: number): Promise<TransactionReceipt> {
    return this.write("finalize_bounty", [bountyId]);
  }

  async cancelBounty(bountyId: number): Promise<TransactionReceipt> {
    return this.write("cancel_bounty", [bountyId]);
  }
}

export default InternetCourt;
