/**
 * GenLayer connection helpers for BountyJudge.
 *
 * Default network is the Bradbury testnet (chain 4221, GEN testnet tokens
 * from the faucet — no real funds). Set VITE_GENLAYER_NETWORK=studio to
 * point at a local GenLayer Studio instance instead, and
 * VITE_CONTRACT_ADDRESS to the deployed BountyJudge address.
 */
import { createClient } from "genlayer-js";
import { testnetBradbury, studionet } from "genlayer-js/chains";
import { createWalletClient, custom, type WalletClient } from "viem";

export const BRADBURY_CHAIN_ID = 4221;

export function getChain() {
  const net = (import.meta.env.VITE_GENLAYER_NETWORK || "bradbury").toLowerCase();
  return net === "studio" ? studionet : testnetBradbury;
}

export function getChainId(): number {
  return getChain().id as number;
}

export function getRpcUrl(): string {
  return (
    import.meta.env.VITE_GENLAYER_RPC_URL ||
    (getChain().rpcUrls.default.http[0] as string)
  );
}

export function getContractAddress(): string {
  return (import.meta.env.VITE_CONTRACT_ADDRESS as string) || "";
}

export function getExplorerUrl(): string {
  const ex = (getChain() as any).blockExplorers?.default?.url as string | undefined;
  return ex || "https://explorer-bradbury.genlayer.com/";
}

/** Network params for wallet_addEthereumChain (MetaMask). */
export function getNetworkParams() {
  const chain = getChain() as any;
  return {
    chainId: `0x${chain.id.toString(16)}`,
    chainName: chain.name,
    nativeCurrency: chain.nativeCurrency,
    rpcUrls: [getRpcUrl()],
    blockExplorerUrls: [getExplorerUrl()],
  };
}

/** The wallets the app lets the user pick from. */
export type WalletChoice = "metamask" | "phantom";

const WALLET_STORAGE_KEY = "bountyjudge-wallet";

export const WALLET_META = {
  metamask: { label: "MetaMask", installUrl: "https://metamask.io/download/" },
  phantom: { label: "Phantom", installUrl: "https://phantom.com/download" },
} as const;

interface EthereumProvider {
  isMetaMask?: boolean;
  isPhantom?: boolean;
  /** EIP-5749: several wallets inject one shared window.ethereum. */
  providers?: EthereumProvider[];
  request: (args: { method: string; params?: any[] }) => Promise<any>;
  on: (event: string, handler: (...args: any[]) => void) => void;
  removeListener: (event: string, handler: (...args: any[]) => void) => void;
}

declare global {
  interface Window {
    ethereum?: EthereumProvider;
    phantom?: { ethereum?: EthereumProvider };
  }
}

/**
 * All injected EVM providers: the EIP-5749 `providers` array when several
 * wallets are installed, otherwise window.ethereum, plus Phantom's own
 * window.phantom.ethereum slot (Phantom only claims window.ethereum when
 * no other EVM wallet is installed, and the order depends on the browser).
 */
export function getInjectedProviders(): EthereumProvider[] {
  if (typeof window === "undefined") return [];
  const found: EthereumProvider[] = [];
  const eth = window.ethereum;
  if (eth?.providers?.length) {
    for (const p of eth.providers) if (!found.includes(p)) found.push(p);
  } else if (eth) {
    found.push(eth);
  }
  const phantomEth = window.phantom?.ethereum;
  if (phantomEth && !found.includes(phantomEth)) found.push(phantomEth);
  return found;
}

export function getWalletProviders(): {
  metamask: EthereumProvider | null;
  phantom: EthereumProvider | null;
} {
  const providers = getInjectedProviders();
  return {
    metamask: providers.find((p) => p.isMetaMask) || null,
    phantom:
      providers.find((p) => p.isPhantom) || window.phantom?.ethereum || null,
  };
}

export function isMetaMaskInstalled(): boolean {
  return !!getWalletProviders().metamask;
}

export function isPhantomInstalled(): boolean {
  return !!getWalletProviders().phantom;
}

export function isAnyWalletInstalled(): boolean {
  const { metamask, phantom } = getWalletProviders();
  return !!metamask || !!phantom;
}

/** The wallet the user picked (module state, restored from localStorage). */
let activeWallet: WalletChoice | null = null;
let activeProvider: EthereumProvider | null = null;

export function getStoredWalletChoice(): WalletChoice | null {
  try {
    const v = window.localStorage.getItem(WALLET_STORAGE_KEY);
    return v === "metamask" || v === "phantom" ? v : null;
  } catch {
    return null;
  }
}

export function setActiveWallet(choice: WalletChoice): EthereumProvider | null {
  const provider = getWalletProviders()[choice];
  activeWallet = choice;
  activeProvider = provider;
  try {
    window.localStorage.setItem(WALLET_STORAGE_KEY, choice);
  } catch {
    // Storage unavailable (private mode) — the choice just won't persist.
  }
  return provider;
}

export function clearActiveWallet(): void {
  activeWallet = null;
  activeProvider = null;
  try {
    window.localStorage.removeItem(WALLET_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function getActiveWallet(): WalletChoice | null {
  return activeWallet;
}

export function getActiveProvider(): EthereumProvider | null {
  if (activeProvider) return activeProvider;
  const { metamask, phantom } = getWalletProviders();
  return (
    metamask ||
    phantom ||
    (typeof window !== "undefined" ? window.ethereum || null : null)
  );
}

/** Back-compat: the default injected provider (whatever claimed window.ethereum). */
export function getEthereumProvider(): EthereumProvider | null {
  return getActiveProvider();
}

function walletLabel(
  provider: EthereumProvider | null,
  choice: WalletChoice | null
): string {
  if (choice) return WALLET_META[choice].label;
  if (provider?.isMetaMask) return "MetaMask";
  if (provider?.isPhantom) return "Phantom";
  return "wallet";
}

export async function requestAccounts(
  provider?: EthereumProvider | null
): Promise<string[]> {
  const p = provider ?? getActiveProvider();
  if (!p) throw new Error("No wallet installed — install MetaMask or Phantom first");
  try {
    return await p.request({ method: "eth_requestAccounts" });
  } catch (error: any) {
    if (error.code === 4001) throw new Error("User rejected the connection request");
    throw new Error(
      `Failed to connect to ${walletLabel(p, activeWallet)}: ${error.message}`
    );
  }
}

export async function getAccounts(
  provider?: EthereumProvider | null
): Promise<string[]> {
  const p = provider ?? getActiveProvider();
  if (!p) return [];
  try {
    return await p.request({ method: "eth_accounts" });
  } catch {
    return [];
  }
}

export async function getCurrentChainId(
  provider?: EthereumProvider | null
): Promise<string | null> {
  const p = provider ?? getActiveProvider();
  if (!p) return null;
  try {
    return await p.request({ method: "eth_chainId" });
  } catch {
    return null;
  }
}

export async function switchToGenLayerNetwork(
  provider?: EthereumProvider | null
): Promise<void> {
  const p = provider ?? getActiveProvider();
  if (!p) throw new Error("No wallet installed — install MetaMask or Phantom first");
  const chainIdHex = `0x${getChainId().toString(16)}`;
  try {
    await p.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: chainIdHex }],
    });
  } catch (error: any) {
    if (error.code === 4902) {
      await p.request({
        method: "wallet_addEthereumChain",
        params: [getNetworkParams()],
      });
    } else if (error.code === 4001) {
      throw new Error("User rejected switching the network");
    } else {
      throw new Error(`Failed to switch network: ${error.message}`);
    }
  }
}

export async function isOnGenLayerNetwork(
  provider?: EthereumProvider | null
): Promise<boolean> {
  const chainId = await getCurrentChainId(provider);
  if (!chainId) return false;
  return parseInt(chainId, 16) === getChainId();
}

export async function connectWallet(
  choice: WalletChoice
): Promise<{ address: string; wallet: WalletChoice }> {
  const provider = setActiveWallet(choice);
  if (!provider) throw new Error(`${WALLET_META[choice].label} is not installed`);
  const accounts = await requestAccounts(provider);
  if (!accounts || accounts.length === 0) throw new Error("No accounts found");
  if (!(await isOnGenLayerNetwork(provider))) await switchToGenLayerNetwork(provider);
  return { address: accounts[0], wallet: choice };
}

export function createWalletClientFor(
  provider?: EthereumProvider | null
): WalletClient | null {
  const p = provider ?? getActiveProvider();
  if (!p) return null;
  try {
    return createWalletClient({
      chain: getChain() as any,
      transport: custom(p),
    });
  } catch {
    return null;
  }
}

/**
 * Create a GenLayer client. The chosen wallet's provider is passed through
 * (ClientConfig.provider) so signing uses the wallet the user picked
 * (MetaMask or Phantom), instead of whichever provider happened to claim
 * window.ethereum.
 */
export function createGenLayerClient(
  address?: string,
  provider?: EthereumProvider | null
) {
  const config: any = { chain: getChain() };
  if (address) config.account = address as `0x${string}`;
  const p = provider ?? getActiveProvider();
  if (p) config.provider = p;
  const rpc = getRpcUrl();
  if (rpc) config.endpoint = rpc;
  return createClient(config);
}

export async function getClient() {
  const accounts = await getAccounts();
  return createGenLayerClient(accounts[0]);
}
