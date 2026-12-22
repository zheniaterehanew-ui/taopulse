import { describe, expect, it } from 'vitest';
import type { DynamicSubnetInfo, SimSwapResult } from './scale.js';
import {
  buildStrategyPreset,
  computeSubnetMetrics,
  evaluatePortfolio,
  generateBtcliPlan
} from './portfolio.js';

function mockSubnet(
  netuid: number,
  name: string,
  taoIn: number,
  alphaIn: number,
  alphaOut: number,
  taoEmission: number,
  alphaOutEmission: number
): DynamicSubnetInfo {
  return {
    netuid,
    ownerHotkeyHex: '0x00',
    ownerColdkeyHex: '0x00',
    subnetName: name,
    tokenSymbol: `α${netuid}`,
    tempo: 360,
    lastStep: 100,
    blocksSinceLastStep: 180,
    emissionRao: 0n,
    alphaInRao: 0n,
    alphaOutRao: 0n,
    taoInRao: 0n,
    alphaOutEmissionRao: 0n,
    alphaInEmissionRao: 0n,
    taoInEmissionRao: 0n,
    pendingAlphaEmissionRao: 0n,
    pendingRootEmissionRao: 0n,
    subnetVolumeRao: 0n,
    networkRegisteredAt: 1,
    identity: null,
    movingPrice: taoIn / alphaIn,
    taoIn,
    alphaIn,
    alphaOut,
    spotPriceTao: taoIn / alphaIn,
    taoInEmissionPerBlock: taoEmission,
    alphaOutEmissionPerBlock: alphaOutEmission,
    subnetVolumeTao: taoIn * 4,
    tempoProgressPct: 50
  };
}

const SAMPLE_SUBNETS: DynamicSubnetInfo[] = [
  mockSubnet(0, 'Root Network', 100000, 100000, 100000, 0, 0),
  mockSubnet(1, 'Apex Inference', 45000, 200000, 500000, 0.12, 0.08),
  mockSubnet(4, 'Targon Compute', 62000, 180000, 420000, 0.16, 0.09),
  mockSubnet(8, 'Proprietary Trading', 31000, 120000, 350000, 0.10, 0.07),
  mockSubnet(19, 'Vision AI', 18000, 95000, 260000, 0.07, 0.06),
  mockSubnet(64, 'Chutes Serverless', 85000, 240000, 600000, 0.22, 0.11),
  mockSubnet(99, 'At-Risk Subnet', 900, 50000, 80000, 0.005, 0.01)
];

describe('TaoPulse portfolio optimizer & risk engine', () => {
  it('excludes Root (SN0) and flags on-chain prune target', () => {
    const metrics = computeSubnetMetrics(SAMPLE_SUBNETS, 99);
    expect(metrics.some((m) => m.subnet.netuid === 0)).toBe(false);
    const sn99 = metrics.find((m) => m.subnet.netuid === 99);
    expect(sn99?.isPruneTarget).toBe(true);
    expect(sn99?.liquidityTier).toBe('Thin');
  });

  it('builds 100%-normalized strategy presets excluding prune targets', () => {
    const metrics = computeSubnetMetrics(SAMPLE_SUBNETS, 99);
    for (const preset of ['balanced', 'bluechip', 'yield'] as const) {
      const basket = buildStrategyPreset(metrics, preset);
      const sum = basket.reduce((acc, a) => acc + a.weightPct, 0);
      expect(sum).toBe(100);
      expect(basket.some((a) => a.netuid === 99)).toBe(false);
    }
  });

  it('grades diversified 5-subnet basket A+ and applies on-chain RPC quote when matched', () => {
    const metrics = computeSubnetMetrics(SAMPLE_SUBNETS, 99);
    const byId = new Map(metrics.map((m) => [m.subnet.netuid, m]));
    const allocs = [1, 4, 8, 19, 64].map((netuid) => ({ netuid, weightPct: 20 }));

    const liveQuote: SimSwapResult = {
      taoAmountRao: 50_000_000_000n,
      alphaAmountRao: 140_500_000_000n,
      taoFeeRao: 25_000_000n,
      alphaFeeRao: 0n,
      taoSlippageRao: 12_000_000n,
      alphaSlippageRao: 0n,
      taoAmount: 50,
      alphaAmount: 140.5,
      taoFee: 0.025,
      alphaFee: 0,
      taoSlippage: 0.012,
      alphaSlippage: 0,
      effectivePriceTaoPerAlpha: 50 / 140.5
    };

    const summary = evaluatePortfolio(250, allocs, byId, { 64: liveQuote });
    expect(summary.diversificationGrade).toBe('A+');
    expect(summary.hhiScore).toBe(2000);
    expect(summary.hasPruneRisk).toBe(false);
    const sn64Leg = summary.legs.find((l) => l.metrics.subnet.netuid === 64);
    expect(sn64Leg?.quoteSource).toBe('on-chain');
    expect(sn64Leg?.estAlphaReceived).toBeCloseTo(140.5, 4);
  });

  it('emits prune risk warning and valid btcli rebalance script', () => {
    const metrics = computeSubnetMetrics(SAMPLE_SUBNETS, 99);
    const byId = new Map(metrics.map((m) => [m.subnet.netuid, m]));
    const summary = evaluatePortfolio(100, [{ netuid: 99, weightPct: 100 }], byId);
    expect(summary.hasPruneRisk).toBe(true);
    expect(summary.diversificationGrade).toBe('D');
    expect(summary.warnings.some((w) => w.includes('Prune Alert'))).toBe(true);

    const script = generateBtcliPlan(summary, 'finney');
    expect(script).toContain('btcli stake add --netuid 99 --amount 100.0000 --network finney');
  });
});
