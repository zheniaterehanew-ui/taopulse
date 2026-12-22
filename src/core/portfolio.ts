import type { DynamicSubnetInfo, SimSwapResult } from './scale.js';

export const BLOCKS_PER_DAY = 7_200; // 12s Bittensor block time
export const DAYS_PER_YEAR = 365;

export type StrategyPresetId = 'bluechip' | 'yield' | 'balanced';

export interface SubnetMetrics {
  subnet: DynamicSubnetInfo;
  impliedAprPct: number;
  taoEmissionSharePct: number;
  momentumSpreadPct: number;
  liquidityTier: 'Deep' | 'Medium' | 'Thin';
  isPruneTarget: boolean;
  compositeScore: number;
}

export interface PortfolioAllocation {
  netuid: number;
  weightPct: number; // 0..100
}

export interface LegEvaluation {
  metrics: SubnetMetrics;
  weightPct: number;
  taoAllocated: number;
  estAlphaReceived: number;
  effectivePriceTao: number;
  entrySlippagePct: number;
  roundTripSlippagePct: number;
  feeTao: number;
  annualTaoYieldEst: number;
  dailyTaoYieldEst: number;
  quoteSource: 'on-chain' | 'amm-estimate';
}

export interface PortfolioSummary {
  totalCapitalTao: number;
  totalWeightPct: number;
  legs: LegEvaluation[];
  weightedAprPct: number;
  projectedDailyTao: number;
  projectedMonthlyTao: number;
  projectedAnnualTao: number;
  weightedEntrySlippagePct: number;
  weightedRoundTripSlippagePct: number;
  totalEntryCostTao: number;
  hhiScore: number; // 0..10000
  diversificationGrade: 'A+' | 'A' | 'B' | 'C' | 'D';
  hasPruneRisk: boolean;
  warnings: string[];
}

/**
 * Computes institutional dTAO yield, momentum, liquidity, and risk metrics
 * for every active non-root Bittensor subnet.
 */
export function computeSubnetMetrics(
  subnets: DynamicSubnetInfo[],
  subnetToPrune: number | null
): SubnetMetrics[] {
  const active = subnets.filter((s) => s.netuid > 0 && s.taoIn > 0 && s.alphaIn > 0);
  const totalTaoEmission = active.reduce((acc, s) => acc + s.taoInEmissionPerBlock, 0);

  return active.map((subnet) => {
    // Annualized Alpha emission yield relative to circulating staked alphaOut
    // Capped at 300% to avoid newborn-subnet denominator distortion in ranking
    const rawApr =
      subnet.alphaOut > 100
        ? ((subnet.alphaOutEmissionPerBlock * BLOCKS_PER_DAY * DAYS_PER_YEAR) / subnet.alphaOut) * 100
        : 0;
    const impliedAprPct = Math.min(300, Math.max(0, rawApr));

    const taoEmissionSharePct =
      totalTaoEmission > 0 ? (subnet.taoInEmissionPerBlock / totalTaoEmission) * 100 : 0;

    // Spot vs movingPrice EMA spread indicates real-time demand pressure
    const momentumSpreadPct =
      subnet.movingPrice > 0.000001
        ? ((subnet.spotPriceTao - subnet.movingPrice) / subnet.movingPrice) * 100
        : 0;

    const liquidityTier: SubnetMetrics['liquidityTier'] =
      subnet.taoIn >= 25_000 ? 'Deep' : subnet.taoIn >= 5_000 ? 'Medium' : 'Thin';

    const isPruneTarget = subnetToPrune !== null && subnet.netuid === subnetToPrune;

    // Composite quality score: 45% log-liquidity + 35% emission share + 20% sustainable APR
    const liqScore = Math.min(100, (Math.log10(Math.max(10, subnet.taoIn)) / 5.3) * 100);
    const emScore = Math.min(100, taoEmissionSharePct * 16);
    const aprScore = Math.min(100, impliedAprPct * 1.4);
    const prunePenalty = isPruneTarget ? 50 : 0;
    const compositeScore = Math.max(
      0,
      Math.round(liqScore * 0.45 + emScore * 0.35 + aprScore * 0.2 - prunePenalty)
    );

    return {
      subnet,
      impliedAprPct,
      taoEmissionSharePct,
      momentumSpreadPct,
      liquidityTier,
      isPruneTarget,
      compositeScore
    };
  });
}

/**
 * Generates an optimal multi-subnet allocation basket for the chosen risk profile.
 */
export function buildStrategyPreset(
  metrics: SubnetMetrics[],
  preset: StrategyPresetId
): PortfolioAllocation[] {
  const safe = metrics.filter((m) => !m.isPruneTarget && m.subnet.taoIn >= 500);
  if (safe.length === 0) return [];

  let chosen: SubnetMetrics[];
  if (preset === 'bluechip') {
    chosen = [...safe].sort((a, b) => b.subnet.taoIn - a.subnet.taoIn).slice(0, 5);
    const weights = chosen.map((c) => Math.sqrt(c.subnet.taoIn));
    return normalizeAllocations(chosen, weights);
  }

  if (preset === 'yield') {
    const liquidEnough = safe.filter((m) => m.subnet.taoIn >= 2_500);
    const pool = liquidEnough.length >= 5 ? liquidEnough : safe;
    chosen = [...pool].sort((a, b) => b.impliedAprPct - a.impliedAprPct).slice(0, 5);
    const weights = chosen.map((c) => Math.max(1, c.impliedAprPct));
    return normalizeAllocations(chosen, weights);
  }

  // 'balanced' — top 6 by composite quality score with smooth weighting
  chosen = [...safe].sort((a, b) => b.compositeScore - a.compositeScore).slice(0, 6);
  const weights = chosen.map((c) => Math.max(10, c.compositeScore));
  return normalizeAllocations(chosen, weights);
}

function normalizeAllocations(
  chosen: SubnetMetrics[],
  rawWeights: number[]
): PortfolioAllocation[] {
  const sum = rawWeights.reduce((a, b) => a + b, 0) || 1;
  const rounded = chosen.map((c, i) => ({
    netuid: c.subnet.netuid,
    weightPct: Math.max(1, Math.round((rawWeights[i] / sum) * 100))
  }));
  // Ensure exact sum of 100%
  const diff = 100 - rounded.reduce((a, r) => a + r.weightPct, 0);
  if (rounded.length > 0 && diff !== 0) {
    rounded[0].weightPct = Math.max(1, rounded[0].weightPct + diff);
  }
  return rounded;
}

/**
 * Evaluates a user's multi-subnet portfolio using live on-chain `SimSwapResult`
 * quotes where available and constant-product AMM fallback otherwise.
 */
export function evaluatePortfolio(
  capitalTao: number,
  allocations: PortfolioAllocation[],
  metricsByNetuid: Map<number, SubnetMetrics>,
  liveQuotes: Record<number, SimSwapResult> = {}
): PortfolioSummary {
  const safeCapital = Math.max(0, Number.isFinite(capitalTao) ? capitalTao : 0);
  const validAllocs = allocations.filter(
    (a) => a.weightPct > 0 && metricsByNetuid.has(a.netuid)
  );
  const totalWeightPct = validAllocs.reduce((acc, a) => acc + a.weightPct, 0);
  const normDivisor = totalWeightPct > 0 ? totalWeightPct : 100;

  const legs: LegEvaluation[] = validAllocs.map((alloc) => {
    const metrics = metricsByNetuid.get(alloc.netuid)!;
    const normWeight = (alloc.weightPct / normDivisor) * 100;
    const taoAllocated = (safeCapital * normWeight) / 100;
    const { taoIn, alphaIn, spotPriceTao } = metrics.subnet;
    const onChain = liveQuotes[alloc.netuid];

    let estAlphaReceived = 0;
    let effectivePriceTao = spotPriceTao;
    let entrySlippagePct = 0;
    let feeTao = 0;
    let quoteSource: 'on-chain' | 'amm-estimate' = 'amm-estimate';

    if (onChain && onChain.alphaAmount > 0 && Math.abs(onChain.taoAmount - taoAllocated) < Math.max(0.25, taoAllocated * 0.05)) {
      quoteSource = 'on-chain';
      estAlphaReceived = onChain.alphaAmount;
      effectivePriceTao = onChain.effectivePriceTaoPerAlpha;
      feeTao = onChain.taoFee;
      entrySlippagePct =
        spotPriceTao > 0
          ? Math.max(0, ((effectivePriceTao - spotPriceTao) / spotPriceTao) * 100)
          : 0;
    } else if (taoIn > 0 && alphaIn > 0 && taoAllocated > 0) {
      const feeRate = 0.0005;
      feeTao = taoAllocated * feeRate;
      const netTao = taoAllocated - feeTao;
      const k = taoIn * alphaIn;
      estAlphaReceived = alphaIn - k / (taoIn + netTao);
      effectivePriceTao = estAlphaReceived > 0 ? taoAllocated / estAlphaReceived : spotPriceTao;
      entrySlippagePct =
        spotPriceTao > 0
          ? Math.max(0, ((effectivePriceTao - spotPriceTao) / spotPriceTao) * 100)
          : 0;
    }

    // Round-trip exit impact (buying into pool then immediately selling back)
    const roundTripSlippagePct = entrySlippagePct * 2;
    const annualTaoYieldEst = taoAllocated * (metrics.impliedAprPct / 100);
    const dailyTaoYieldEst = annualTaoYieldEst / DAYS_PER_YEAR;

    return {
      metrics,
      weightPct: normWeight,
      taoAllocated,
      estAlphaReceived,
      effectivePriceTao,
      entrySlippagePct,
      roundTripSlippagePct,
      feeTao,
      annualTaoYieldEst,
      dailyTaoYieldEst,
      quoteSource
    };
  });

  const weightedAprPct = legs.reduce((acc, l) => acc + (l.metrics.impliedAprPct * l.weightPct) / 100, 0);
  const projectedAnnualTao = legs.reduce((acc, l) => acc + l.annualTaoYieldEst, 0);
  const projectedDailyTao = projectedAnnualTao / DAYS_PER_YEAR;
  const projectedMonthlyTao = projectedAnnualTao / 12;

  const weightedEntrySlippagePct = legs.reduce(
    (acc, l) => acc + (l.entrySlippagePct * l.weightPct) / 100,
    0
  );
  const weightedRoundTripSlippagePct = weightedEntrySlippagePct * 2;
  const totalEntryCostTao = legs.reduce(
    (acc, l) => acc + l.feeTao + (l.taoAllocated * l.entrySlippagePct) / 100,
    0
  );

  // HHI concentration index: 10,000 = single subnet, 2,000 = 5 equal subnets
  const hhiScore = Math.round(legs.reduce((acc, l) => acc + l.weightPct * l.weightPct, 0));
  const diversificationGrade: PortfolioSummary['diversificationGrade'] =
    legs.length >= 5 && hhiScore <= 2200
      ? 'A+'
      : legs.length >= 4 && hhiScore <= 3000
        ? 'A'
        : legs.length >= 3 && hhiScore <= 4200
          ? 'B'
          : legs.length >= 2 && hhiScore <= 6500
            ? 'C'
            : 'D';

  const hasPruneRisk = legs.some((l) => l.metrics.isPruneTarget);
  const warnings: string[] = [];
  if (hasPruneRisk) {
    const target = legs.find((l) => l.metrics.isPruneTarget);
    warnings.push(`Prune Alert: SN${target?.metrics.subnet.netuid} is currently flagged as next subnet to prune on-chain.`);
  }
  if (weightedEntrySlippagePct > 1.5) {
    warnings.push(`High Slippage (${weightedEntrySlippagePct.toFixed(2)}%): Consider splitting orders across blocks or shifting into deeper pools.`);
  }
  if (hhiScore > 4500 && legs.length > 0) {
    warnings.push(`Concentration Risk (HHI ${hhiScore}): Over-concentrated in too few subnets.`);
  }

  return {
    totalCapitalTao: safeCapital,
    totalWeightPct,
    legs,
    weightedAprPct,
    projectedDailyTao,
    projectedMonthlyTao,
    projectedAnnualTao,
    weightedEntrySlippagePct,
    weightedRoundTripSlippagePct,
    totalEntryCostTao,
    hhiScore,
    diversificationGrade,
    hasPruneRisk,
    warnings
  };
}

/**
 * Generates an executable `btcli` rebalance plan script for the current basket.
 */
export function generateBtcliPlan(summary: PortfolioSummary, network: 'finney' | 'testnet'): string {
  const lines = [
    `# TaoPulse dTAO Rebalance Plan (${network.toUpperCase()})`,
    `# Total Capital: ${summary.totalCapitalTao.toFixed(2)} TAO | Est. Weighted APR: ${summary.weightedAprPct.toFixed(1)}% | HHI Grade: ${summary.diversificationGrade}`,
    ''
  ];
  for (const leg of summary.legs) {
    lines.push(
      `btcli stake add --netuid ${leg.metrics.subnet.netuid} --amount ${leg.taoAllocated.toFixed(4)} --network ${network} # ${leg.metrics.subnet.subnetName} (${leg.weightPct.toFixed(1)}%, est ${leg.estAlphaReceived.toFixed(2)} ${leg.metrics.subnet.tokenSymbol})`
    );
  }
  return lines.join('\n');
}
