import {
  decodeAllDynamicInfo,
  decodeSimSwapResult,
  raoToTao,
  taoToRao,
  type DynamicSubnetInfo,
  type SimSwapResult
} from './scale.js';

export type BittensorNetwork = 'finney' | 'testnet';

export const NETWORK_ENDPOINTS: Record<BittensorNetwork, { label: string; wss: string }> = {
  finney: { label: 'Finney Mainnet', wss: 'wss://entrypoint-finney.opentensor.ai:443' },
  testnet: { label: 'Bittensor Testnet', wss: 'wss://test.finney.opentensor.ai:443' }
};

export interface ChainSnapshot {
  network: BittensorNetwork;
  endpoint: string;
  chainName: string;
  specVersion: number;
  blockNumber: number;
  lockCostTao: number;
  subnetToPrune: number | null;
  latencyMs: number;
  fetchedAtIso: string;
}

interface RpcResponse {
  id: number;
  result?: unknown;
  error?: { code: number; message: string };
}

export async function rpcBatch(
  endpoint: string,
  calls: Array<{ method: string; params?: unknown[] }>,
  timeoutMs = 18000
): Promise<{ results: unknown[]; latencyMs: number }> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(endpoint);
    const results = new Array<unknown>(calls.length);
    let settled = false;
    let received = 0;

    const cleanup = () => {
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        // ignore close error
      }
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`Subtensor RPC timeout (${timeoutMs}ms)`));
    }, timeoutMs);

    ws.onopen = () => {
      calls.forEach((call, i) => {
        ws.send(
          JSON.stringify({
            jsonrpc: '2.0',
            id: i + 1,
            method: call.method,
            params: call.params ?? []
          })
        );
      });
    };

    ws.onmessage = (event) => {
      if (settled) return;
      try {
        const raw = typeof event.data === 'string' ? event.data : String(event.data);
        const msg = JSON.parse(raw) as RpcResponse;
        const idx = msg.id - 1;
        if (idx < 0 || idx >= calls.length) return;
        if (msg.error) {
          settled = true;
          clearTimeout(timer);
          cleanup();
          reject(new Error(`RPC ${calls[idx].method}: ${msg.error.message}`));
          return;
        }
        results[idx] = msg.result;
        received++;
        if (received === calls.length) {
          settled = true;
          clearTimeout(timer);
          cleanup();
          resolve({ results, latencyMs: Date.now() - started });
        }
      } catch (err) {
        settled = true;
        clearTimeout(timer);
        cleanup();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };

    ws.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      reject(new Error(`WebSocket connection failed (${endpoint})`));
    };
  });
}

export async function fetchLiveSubnets(
  network: BittensorNetwork
): Promise<{ snapshot: ChainSnapshot; subnets: DynamicSubnetInfo[] }> {
  const endpoint = NETWORK_ENDPOINTS[network].wss;
  const { results, latencyMs } = await rpcBatch(endpoint, [
    { method: 'system_chain' },
    { method: 'state_getRuntimeVersion' },
    { method: 'chain_getHeader' },
    { method: 'subnetInfo_getLockCost' },
    { method: 'subnetInfo_getSubnetToPrune' },
    { method: 'subnetInfo_getAllDynamicInfo' }
  ]);

  const chainName = String(results[0] ?? 'Bittensor');
  const runtime = (results[1] ?? {}) as { specVersion?: number };
  const header = (results[2] ?? {}) as { number?: string };
  const lockCostRaw = Number(results[3] ?? 0);
  const subnetToPrune = typeof results[4] === 'number' ? results[4] : null;
  const dynamicBytes = results[5] as number[];

  const subnets = Array.isArray(dynamicBytes) ? decodeAllDynamicInfo(dynamicBytes) : [];
  const blockNumber = header.number ? parseInt(header.number, 16) : 0;

  return {
    snapshot: {
      network,
      endpoint,
      chainName,
      specVersion: runtime.specVersion ?? 0,
      blockNumber,
      lockCostTao: raoToTao(lockCostRaw),
      subnetToPrune,
      latencyMs,
      fetchedAtIso: new Date().toISOString()
    },
    subnets
  };
}

/**
 * Fetches live on-chain `swap_simSwapTaoForAlpha` quotes for an entire multi-subnet
 * staking basket over a single batched Subtensor WebSocket connection.
 */
export async function quoteBasketOnChain(
  network: BittensorNetwork,
  legs: Array<{ netuid: number; taoAmount: number }>
): Promise<{ quotes: Record<number, SimSwapResult>; latencyMs: number }> {
  const validLegs = legs.filter((l) => l.netuid > 0 && l.taoAmount > 0.001);
  if (validLegs.length === 0) return { quotes: {}, latencyMs: 0 };

  const endpoint = NETWORK_ENDPOINTS[network].wss;
  const calls = validLegs.map((leg) => ({
    method: 'swap_simSwapTaoForAlpha',
    params: [leg.netuid, Number(taoToRao(leg.taoAmount))]
  }));

  const { results, latencyMs } = await rpcBatch(endpoint, calls);
  const quotes: Record<number, SimSwapResult> = {};
  validLegs.forEach((leg, i) => {
    const bytes = results[i] as number[];
    if (Array.isArray(bytes) && bytes.length >= 48) {
      quotes[leg.netuid] = decodeSimSwapResult(bytes);
    }
  });
  return { quotes, latencyMs };
}
