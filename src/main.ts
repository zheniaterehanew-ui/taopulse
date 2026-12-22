import './style.css';
import type { SimSwapResult } from './core/scale.js';
import {
  fetchLiveSubnets,
  quoteBasketOnChain,
  type BittensorNetwork,
  type ChainSnapshot
} from './core/subtensorRpc.js';
import {
  buildStrategyPreset,
  computeSubnetMetrics,
  evaluatePortfolio,
  generateBtcliPlan,
  type PortfolioAllocation,
  type StrategyPresetId,
  type SubnetMetrics
} from './core/portfolio.js';

const PALETTE = ['#0a7d55', '#0f766e', '#1d4ed8', '#b45309', '#7c3aed', '#be123c', '#334155', '#0284c7'];

interface AppState {
  network: BittensorNetwork;
  loading: boolean;
  quoting: boolean;
  error: string | null;
  snapshot: ChainSnapshot | null;
  metrics: SubnetMetrics[];
  metricsByNetuid: Map<number, SubnetMetrics>;
  activePreset: StrategyPresetId | 'custom';
  capitalTao: number;
  allocations: PortfolioAllocation[];
  liveQuotes: Record<number, SimSwapResult>;
  lastQuoteLatencyMs: number | null;
  search: string;
  sortBy: 'composite' | 'liquidity' | 'apr' | 'emission';
  copiedPlan: boolean;
}

const state: AppState = {
  network: 'finney',
  loading: true,
  quoting: false,
  error: null,
  snapshot: null,
  metrics: [],
  metricsByNetuid: new Map(),
  activePreset: 'balanced',
  capitalTao: 250,
  allocations: [],
  liveQuotes: {},
  lastQuoteLatencyMs: null,
  search: '',
  sortBy: 'composite',
  copiedPlan: false
};

function fmt(n: number, dec = 2): string {
  if (!Number.isFinite(n)) return '0';
  return n.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function loadChain(network: BittensorNetwork): Promise<void> {
  state.network = network;
  state.loading = true;
  state.error = null;
  state.liveQuotes = {};
  state.lastQuoteLatencyMs = null;
  render();

  try {
    const { snapshot, subnets } = await fetchLiveSubnets(network);
    const metrics = computeSubnetMetrics(subnets, snapshot.subnetToPrune);
    state.snapshot = snapshot;
    state.metrics = metrics;
    state.metricsByNetuid = new Map(metrics.map((m) => [m.subnet.netuid, m]));
    state.activePreset = 'balanced';
    state.allocations = buildStrategyPreset(metrics, 'balanced');
    state.loading = false;
    render();
    // Automatically run live on-chain swap quotes for the default basket!
    void runLiveBasketQuotes();
  } catch (err) {
    state.loading = false;
    state.error = err instanceof Error ? err.message : String(err);
    render();
  }
}

async function runLiveBasketQuotes(): Promise<void> {
  if (state.allocations.length === 0 || state.quoting) return;
  const summary = evaluatePortfolio(state.capitalTao, state.allocations, state.metricsByNetuid);
  state.quoting = true;
  render();
  try {
    const { quotes, latencyMs } = await quoteBasketOnChain(
      state.network,
      summary.legs.map((l) => ({ netuid: l.metrics.subnet.netuid, taoAmount: l.taoAllocated }))
    );
    state.liveQuotes = quotes;
    state.lastQuoteLatencyMs = latencyMs;
  } catch (err) {
    console.warn('Live basket quote error:', err);
  } finally {
    state.quoting = false;
    render();
  }
}

function applyPreset(preset: StrategyPresetId): void {
  state.activePreset = preset;
  state.allocations = buildStrategyPreset(state.metrics, preset);
  state.liveQuotes = {};
  state.lastQuoteLatencyMs = null;
  render();
  void runLiveBasketQuotes();
}

function toggleSubnetInBasket(netuid: number): void {
  state.activePreset = 'custom';
  const exists = state.allocations.some((a) => a.netuid === netuid);
  if (exists) {
    state.allocations = state.allocations.filter((a) => a.netuid !== netuid);
  } else {
    state.allocations = [...state.allocations, { netuid, weightPct: 15 }];
  }
  state.liveQuotes = {};
  render();
}

function render(): void {
  const root = document.getElementById('app');
  if (!root) return;

  const summary = evaluatePortfolio(
    state.capitalTao,
    state.allocations,
    state.metricsByNetuid,
    state.liveQuotes
  );
  const onChainCount = summary.legs.filter((l) => l.quoteSource === 'on-chain').length;
  const btcliScript = generateBtcliPlan(summary, state.network);

  const query = state.search.trim().toLowerCase();
  const filtered = state.metrics
    .filter((m) => {
      if (!query) return true;
      return (
        m.subnet.subnetName.toLowerCase().includes(query) ||
        String(m.subnet.netuid).includes(query) ||
        m.subnet.tokenSymbol.toLowerCase().includes(query)
      );
    })
    .sort((a, b) => {
      if (state.sortBy === 'liquidity') return b.subnet.taoIn - a.subnet.taoIn;
      if (state.sortBy === 'apr') return b.impliedAprPct - a.impliedAprPct;
      if (state.sortBy === 'emission') return b.taoEmissionSharePct - a.taoEmissionSharePct;
      return b.compositeScore - a.compositeScore;
    });

  const inBasketSet = new Set(state.allocations.map((a) => a.netuid));

  root.innerHTML = `
    <header class="topbar">
      <div class="topbar-inner">
        <div class="brand">
          <div class="brand-mark">τP</div>
          <div>
            <h1>TaoPulse</h1>
            <div class="brand-sub">Bittensor dTAO Multi-Subnet Staking Portfolio & On-Chain Yield Optimizer</div>
          </div>
        </div>
        <div class="chain-controls">
          ${
            state.snapshot
              ? `<span class="live-pill"><span class="live-dot"></span>Block #${state.snapshot.blockNumber.toLocaleString()} · ${state.metrics.length} Live Subnets · ${state.snapshot.latencyMs}ms</span>`
              : `<span class="live-pill">Connecting to Subtensor RPC…</span>`
          }
          <button class="net-btn ${state.network === 'finney' ? 'active' : ''}" data-net="finney">Finney Mainnet</button>
          <button class="net-btn ${state.network === 'testnet' ? 'active' : ''}" data-net="testnet">Testnet</button>
          <button class="refresh-btn" id="btn-refresh">Sync Live Chain</button>
        </div>
      </div>
    </header>

    <main class="shell">
      <section class="hero-strip">
        <div>
          <div class="hero-eyebrow">Direct Subtensor WebSocket RPC · Zero Backend · Live dTAO AMM Quotes</div>
          <h2 class="hero-title">Allocate TAO across Bittensor subnets with real on-chain execution clarity.</h2>
          <p class="hero-desc">
            Build diversified multi-subnet Alpha baskets, simulate exact batched <code>swap_simSwapTaoForAlpha</code> execution costs directly on Finney Mainnet, monitor HHI concentration &amp; on-chain prune risk, and export ready-to-run <code>btcli</code> rebalance plans.
          </p>
        </div>
        <div class="preset-bar">
          <button class="preset-btn ${state.activePreset === 'balanced' ? 'active' : ''}" data-preset="balanced">Balanced dTAO Basket</button>
          <button class="preset-btn ${state.activePreset === 'bluechip' ? 'active' : ''}" data-preset="bluechip">Blue-Chip Core</button>
          <button class="preset-btn ${state.activePreset === 'yield' ? 'active' : ''}" data-preset="yield">Emission Maximizer</button>
        </div>
      </section>

      ${
        state.error
          ? `<div class="warning-box">Connection error: ${escapeHtml(state.error)}. Click "Sync Live Chain" to retry.</div>`
          : ''
      }

      <section class="kpi-grid">
        <div class="kpi-card dark">
          <div class="kpi-label">Weighted Implied APR</div>
          <div class="kpi-val">${fmt(summary.weightedAprPct, 1)}%</div>
          <div class="kpi-sub">+${fmt(summary.projectedAnnualTao, 1)} τ / yr (${fmt(summary.projectedDailyTao, 2)} τ/day)</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Basket Entry Slippage</div>
          <div class="kpi-val">${fmt(summary.weightedEntrySlippagePct, 3)}%</div>
          <div class="kpi-sub">Total entry cost: ${fmt(summary.totalEntryCostTao, 3)} τ · RT: ${fmt(summary.weightedRoundTripSlippagePct, 2)}%</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Diversification Grade</div>
          <div class="kpi-val">${summary.diversificationGrade} <span style="font-size:13px;color:var(--ink-muted)">HHI ${summary.hhiScore}</span></div>
          <div class="kpi-sub">${summary.legs.length} active subnet positions</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Live On-Chain Quotes</div>
          <div class="kpi-val">${onChainCount} / ${summary.legs.length}</div>
          <div class="kpi-sub">${state.lastQuoteLatencyMs ? `Batch RPC verified in ${state.lastQuoteLatencyMs}ms` : 'AMM estimate · click Quote'}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">On-Chain Prune Guard</div>
          <div class="kpi-val">${state.snapshot?.subnetToPrune != null ? `SN${state.snapshot.subnetToPrune}` : 'None'}</div>
          <div class="kpi-sub">${summary.hasPruneRisk ? 'EXPOSED IN BASKET' : 'Basket immune · Lock ' + fmt(state.snapshot?.lockCostTao ?? 0, 1) + ' τ'}</div>
        </div>
      </section>

      <section class="main-grid">
        <div class="panel">
          <div class="panel-head">
            <div>
              <h3 class="panel-title">Multi-Subnet Allocation &amp; On-Chain Quote Simulator</h3>
              <div class="panel-sub">Weights auto-normalize across your basket · Live Subtensor runtime AMM math</div>
            </div>
          </div>

          <div class="capital-row">
            <label for="capital-input">Staking Capital (TAO):</label>
            <input id="capital-input" class="capital-input" type="number" min="1" max="100000" step="10" value="${state.capitalTao}" />
            <button class="quick-chip" data-cap="50">50 τ</button>
            <button class="quick-chip" data-cap="250">250 τ</button>
            <button class="quick-chip" data-cap="1000">1,000 τ</button>
            <button class="primary-btn" id="btn-quote" ${state.quoting ? 'disabled' : ''}>
              ${state.quoting ? 'Quoting On-Chain…' : 'Verify On-Chain Swap Quotes'}
            </button>
          </div>

          <div class="alloc-bar">
            ${summary.legs
              .map(
                (leg, idx) =>
                  `<div style="width:${leg.weightPct}%;background:${PALETTE[idx % PALETTE.length]}" title="SN${leg.metrics.subnet.netuid} ${escapeHtml(leg.metrics.subnet.subnetName)}: ${fmt(leg.weightPct, 1)}%"></div>`
              )
              .join('')}
          </div>

          <div class="leg-list">
            ${
              state.loading
                ? `<div style="padding:24px;text-align:center;color:var(--ink-muted)">Decoding live SCALE dynamic info from ${state.network}…</div>`
                : summary.legs.length === 0
                  ? `<div style="padding:24px;text-align:center;color:var(--ink-muted)">Add subnets from the Live Subnet Directory on the right or pick a strategy preset above.</div>`
                  : summary.legs
                      .map((leg, idx) => {
                        const s = leg.metrics.subnet;
                        const color = PALETTE[idx % PALETTE.length];
                        const rawAlloc = state.allocations.find((a) => a.netuid === s.netuid);
                        return `
                          <div class="leg-row">
                            <div class="leg-top">
                              <div class="leg-name">
                                <span class="swatch" style="background:${color}"></span>
                                <span>SN${s.netuid} · ${escapeHtml(s.subnetName)}</span>
                                <span class="badge ${leg.quoteSource === 'on-chain' ? 'badge-green' : 'badge-neutral'}">${
                                  leg.quoteSource === 'on-chain' ? 'ON-CHAIN RPC QUOTE' : 'AMM ESTIMATE'
                                }</span>
                                ${leg.metrics.isPruneTarget ? `<span class="badge badge-rose">PRUNE TARGET</span>` : ''}
                              </div>
                              <span style="font-family:var(--mono);font-size:12.5px;font-weight:600;color:var(--emerald)">
                                ${fmt(leg.weightPct, 1)}% · ${fmt(leg.taoAllocated, 2)} τ
                              </span>
                            </div>
                            <div class="leg-slider-row">
                              <input type="range" min="1" max="100" value="${rawAlloc?.weightPct ?? Math.round(leg.weightPct)}" data-weight-netuid="${s.netuid}" />
                              <span style="font-family:var(--mono);font-size:12px;text-align:right">APR ${fmt(leg.metrics.impliedAprPct, 1)}%</span>
                              <button class="remove-btn" data-remove="${s.netuid}" title="Remove subnet">×</button>
                            </div>
                            <div class="leg-stats">
                              <div>Est. Alpha Out<strong>${fmt(leg.estAlphaReceived, 2)} ${escapeHtml(s.tokenSymbol)}</strong></div>
                              <div>Eff. Price<strong>${fmt(leg.effectivePriceTao, 5)} τ</strong></div>
                              <div>Entry Slippage<strong>${fmt(leg.entrySlippagePct, 3)}%</strong></div>
                              <div>Est. Annual Yield<strong>+${fmt(leg.annualTaoYieldEst, 2)} τ</strong></div>
                            </div>
                          </div>
                        `;
                      })
                      .join('')
            }
          </div>

          ${summary.warnings.map((w) => `<div class="warning-box">${escapeHtml(w)}</div>`).join('')}

          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:16px">
            <strong style="font-size:13.5px">Executable <code>btcli</code> Rebalance Plan</strong>
            <button class="quick-chip" id="btn-copy-plan">${state.copiedPlan ? 'Copied Script!' : 'Copy btcli Script'}</button>
          </div>
          <pre class="code-block">${escapeHtml(btcliScript)}</pre>
        </div>

        <div class="panel">
          <div class="panel-head">
            <div>
              <h3 class="panel-title">Live dTAO Subnet Screener (${filtered.length})</h3>
              <div class="panel-sub">Click "+ Add" to include any live Finney subnet in your staking basket</div>
            </div>
          </div>

          <div class="search-row">
            <input id="search-input" class="search-input" type="text" placeholder="Search SN#, name, or symbol…" value="${escapeHtml(state.search)}" />
            <select id="sort-select" class="sort-select">
              <option value="composite" ${state.sortBy === 'composite' ? 'selected' : ''}>Sort: Quality Score</option>
              <option value="liquidity" ${state.sortBy === 'liquidity' ? 'selected' : ''}>Sort: TAO Liquidity</option>
              <option value="apr" ${state.sortBy === 'apr' ? 'selected' : ''}>Sort: Implied APR</option>
              <option value="emission" ${state.sortBy === 'emission' ? 'selected' : ''}>Sort: Emission Share</option>
            </select>
          </div>

          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Subnet</th>
                  <th class="num">Spot (τ)</th>
                  <th class="num">Pool (τ)</th>
                  <th class="num">APR</th>
                  <th class="num">Score</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${filtered
                  .slice(0, 65)
                  .map((m) => {
                    const s = m.subnet;
                    const active = inBasketSet.has(s.netuid);
                    return `
                      <tr>
                        <td>
                          <strong>SN${s.netuid}</strong> ${escapeHtml(s.subnetName)}
                          ${m.isPruneTarget ? `<span class="badge badge-rose">PRUNE</span>` : ''}
                          <div style="font-size:11px;color:var(--ink-muted)">
                            Emiss. ${fmt(m.taoEmissionSharePct, 2)}% · ${m.liquidityTier}
                          </div>
                        </td>
                        <td class="num">${fmt(s.spotPriceTao, 4)}</td>
                        <td class="num">${fmt(s.taoIn, 0)}</td>
                        <td class="num" style="color:var(--emerald);font-weight:600">${fmt(m.impliedAprPct, 1)}%</td>
                        <td class="num"><strong>${m.compositeScore}</strong></td>
                        <td style="text-align:right">
                          <button class="add-btn ${active ? 'in-basket' : ''}" data-toggle-netuid="${s.netuid}">
                            ${active ? 'In Basket' : '+ Add'}
                          </button>
                        </td>
                      </tr>
                    `;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <footer class="footer-note">
        <span>TaoPulse · Built for 2026 Bittensor Global Hackathon (Track 3: Build with Bittensor Subnets)</span>
        <span>Zero-dependency Substrate SCALE codec connected directly to ${escapeHtml(state.snapshot?.endpoint ?? 'Subtensor')}</span>
      </footer>
    </main>
  `;

  bindEvents(btcliScript);
}

function bindEvents(btcliScript: string): void {
  document.querySelectorAll<HTMLButtonElement>('[data-net]').forEach((btn) => {
    btn.onclick = () => {
      const net = btn.dataset.net as BittensorNetwork;
      if (net !== state.network) void loadChain(net);
    };
  });

  const refreshBtn = document.getElementById('btn-refresh');
  if (refreshBtn) refreshBtn.onclick = () => void loadChain(state.network);

  document.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
    btn.onclick = () => applyPreset(btn.dataset.preset as StrategyPresetId);
  });

  const capInput = document.getElementById('capital-input') as HTMLInputElement | null;
  if (capInput) {
    capInput.onchange = () => {
      state.capitalTao = Math.max(1, Number(capInput.value) || 100);
      state.liveQuotes = {};
      render();
    };
  }

  document.querySelectorAll<HTMLButtonElement>('[data-cap]').forEach((btn) => {
    btn.onclick = () => {
      state.capitalTao = Number(btn.dataset.cap) || 250;
      state.liveQuotes = {};
      render();
      void runLiveBasketQuotes();
    };
  });

  const quoteBtn = document.getElementById('btn-quote');
  if (quoteBtn) quoteBtn.onclick = () => void runLiveBasketQuotes();

  document.querySelectorAll<HTMLInputElement>('[data-weight-netuid]').forEach((slider) => {
    slider.oninput = () => {
      const netuid = Number(slider.dataset.weightNetuid);
      const val = Math.max(1, Number(slider.value));
      state.activePreset = 'custom';
      state.allocations = state.allocations.map((a) =>
        a.netuid === netuid ? { ...a, weightPct: val } : a
      );
      state.liveQuotes = {};
      render();
    };
  });

  document.querySelectorAll<HTMLButtonElement>('[data-remove]').forEach((btn) => {
    btn.onclick = () => toggleSubnetInBasket(Number(btn.dataset.remove));
  });

  document.querySelectorAll<HTMLButtonElement>('[data-toggle-netuid]').forEach((btn) => {
    btn.onclick = () => toggleSubnetInBasket(Number(btn.dataset.toggleNetuid));
  });

  const searchInput = document.getElementById('search-input') as HTMLInputElement | null;
  if (searchInput) {
    searchInput.oninput = () => {
      state.search = searchInput.value;
      const pos = searchInput.selectionStart ?? state.search.length;
      render();
      const restored = document.getElementById('search-input') as HTMLInputElement | null;
      if (restored) {
        restored.focus();
        restored.setSelectionRange(pos, pos);
      }
    };
  }

  const sortSelect = document.getElementById('sort-select') as HTMLSelectElement | null;
  if (sortSelect) {
    sortSelect.onchange = () => {
      state.sortBy = sortSelect.value as AppState['sortBy'];
      render();
    };
  }

  const copyBtn = document.getElementById('btn-copy-plan');
  if (copyBtn) {
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(btcliScript);
        state.copiedPlan = true;
        render();
        setTimeout(() => {
          state.copiedPlan = false;
          render();
        }, 2000);
      } catch {
        // ignore clipboard failure in restricted contexts
      }
    };
  }
}

void loadChain('finney');
