/**
 * Zero-dependency Substrate SCALE binary decoder for Bittensor Subtensor
 * runtime RPC structs (`DynamicInfo`, `SubnetIdentityV3`, `SimSwapResult`).
 */

export const RAO_PER_TAO = 1_000_000_000;
const I96F32_SCALE = 2 ** 32;
const textDecoder = new TextDecoder('utf-8', { fatal: false });

export interface SubnetIdentityV3 {
  subnetName: string;
  githubRepo: string;
  subnetContact: string;
  subnetUrl: string;
  discord: string;
  description: string;
  logoUrl: string;
  additional: string;
}

export interface DynamicSubnetInfo {
  netuid: number;
  ownerHotkeyHex: string;
  ownerColdkeyHex: string;
  subnetName: string;
  tokenSymbol: string;
  tempo: number;
  lastStep: number;
  blocksSinceLastStep: number;
  emissionRao: bigint;
  alphaInRao: bigint;
  alphaOutRao: bigint;
  taoInRao: bigint;
  alphaOutEmissionRao: bigint;
  alphaInEmissionRao: bigint;
  taoInEmissionRao: bigint;
  pendingAlphaEmissionRao: bigint;
  pendingRootEmissionRao: bigint;
  subnetVolumeRao: bigint;
  networkRegisteredAt: number;
  identity: SubnetIdentityV3 | null;
  movingPrice: number;
  taoIn: number;
  alphaIn: number;
  alphaOut: number;
  spotPriceTao: number;
  taoInEmissionPerBlock: number;
  alphaOutEmissionPerBlock: number;
  subnetVolumeTao: number;
  tempoProgressPct: number;
}

export interface SimSwapResult {
  taoAmountRao: bigint;
  alphaAmountRao: bigint;
  taoFeeRao: bigint;
  alphaFeeRao: bigint;
  taoSlippageRao: bigint;
  alphaSlippageRao: bigint;
  taoAmount: number;
  alphaAmount: number;
  taoFee: number;
  alphaFee: number;
  taoSlippage: number;
  alphaSlippage: number;
  effectivePriceTaoPerAlpha: number;
}

export function raoToTao(rao: bigint | number): number {
  if (typeof rao === 'number') return rao / RAO_PER_TAO;
  return Number(rao) / RAO_PER_TAO;
}

export function taoToRao(tao: number): bigint {
  if (!Number.isFinite(tao) || tao <= 0) return 0n;
  return BigInt(Math.round(tao * RAO_PER_TAO));
}

export class ScaleReader {
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  public offset = 0;

  constructor(input: Uint8Array | number[]) {
    this.bytes = input instanceof Uint8Array ? input : Uint8Array.from(input);
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
  }

  get remaining(): number {
    return this.bytes.length - this.offset;
  }

  private ensure(n: number): void {
    if (this.offset + n > this.bytes.length) {
      throw new RangeError(
        `SCALE buffer underflow at offset ${this.offset}: needed ${n}, remaining ${this.remaining}`
      );
    }
  }

  readU8(): number {
    this.ensure(1);
    return this.bytes[this.offset++];
  }

  readU64(): bigint {
    this.ensure(8);
    const val = this.view.getBigUint64(this.offset, true);
    this.offset += 8;
    return val;
  }

  readI128(): bigint {
    this.ensure(16);
    const lo = this.view.getBigUint64(this.offset, true);
    const hi = this.view.getBigInt64(this.offset + 8, true);
    this.offset += 16;
    return (hi << 64n) | lo;
  }

  readI96F32(): number {
    return Number(this.readI128()) / I96F32_SCALE;
  }

  readCompact(): bigint {
    const first = this.readU8();
    const mode = first & 0x03;
    if (mode === 0) return BigInt(first >> 2);
    if (mode === 1) {
      const b1 = this.readU8();
      return BigInt(((b1 << 8) | first) >> 2);
    }
    if (mode === 2) {
      const b1 = this.readU8();
      const b2 = this.readU8();
      const b3 = this.readU8();
      return BigInt(((b3 << 24) | (b2 << 16) | (b1 << 8) | first) >>> 2);
    }
    const byteLen = (first >> 2) + 4;
    this.ensure(byteLen);
    let result = 0n;
    for (let i = 0; i < byteLen; i++) {
      result |= BigInt(this.bytes[this.offset++]) << BigInt(i * 8);
    }
    return result;
  }

  readCompactNumber(): number {
    return Number(this.readCompact());
  }

  readFixedHex(length: number): string {
    this.ensure(length);
    let hex = '0x';
    for (let i = 0; i < length; i++) {
      hex += this.bytes[this.offset++].toString(16).padStart(2, '0');
    }
    return hex;
  }

  readByteVecString(): string {
    const len = this.readCompactNumber();
    this.ensure(len);
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    return cleanUtf8(textDecoder.decode(slice));
  }

  readCompactU8VecString(): string {
    const len = this.readCompactNumber();
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = this.readCompactNumber() & 0xff;
    }
    return cleanUtf8(textDecoder.decode(out));
  }
}

function cleanUtf8(s: string): string {
  return s.replace(/\u0000/g, '').trim();
}

export function decodeSubnetIdentityV3(reader: ScaleReader): SubnetIdentityV3 {
  return {
    subnetName: reader.readByteVecString(),
    githubRepo: reader.readByteVecString(),
    subnetContact: reader.readByteVecString(),
    subnetUrl: reader.readByteVecString(),
    discord: reader.readByteVecString(),
    description: reader.readByteVecString(),
    logoUrl: reader.readByteVecString(),
    additional: reader.readByteVecString()
  };
}

export function decodeDynamicInfoStruct(reader: ScaleReader): DynamicSubnetInfo {
  const netuid = reader.readCompactNumber();
  const ownerHotkeyHex = reader.readFixedHex(32);
  const ownerColdkeyHex = reader.readFixedHex(32);
  const rawSubnetName = reader.readCompactU8VecString();
  const tokenSymbol = reader.readCompactU8VecString();
  const tempo = reader.readCompactNumber();
  const lastStep = reader.readCompactNumber();
  const blocksSinceLastStep = reader.readCompactNumber();
  const emissionRao = reader.readCompact();
  const alphaInRao = reader.readCompact();
  const alphaOutRao = reader.readCompact();
  const taoInRao = reader.readCompact();
  const alphaOutEmissionRao = reader.readCompact();
  const alphaInEmissionRao = reader.readCompact();
  const taoInEmissionRao = reader.readCompact();
  const pendingAlphaEmissionRao = reader.readCompact();
  const pendingRootEmissionRao = reader.readCompact();
  const subnetVolumeRao = reader.readCompact();
  const networkRegisteredAt = reader.readCompactNumber();

  const hasIdentity = reader.readU8();
  const identity = hasIdentity === 1 ? decodeSubnetIdentityV3(reader) : null;
  const movingPrice = reader.readI96F32();

  const taoIn = raoToTao(taoInRao);
  const alphaIn = raoToTao(alphaInRao);
  const alphaOut = raoToTao(alphaOutRao);
  const spotPriceTao = netuid === 0 ? 1 : alphaIn > 0 ? taoIn / alphaIn : 0;
  const subnetName = identity?.subnetName || rawSubnetName || (netuid === 0 ? 'Root Network' : `Subnet ${netuid}`);
  const tempoProgressPct = tempo > 0 ? Math.min(100, (blocksSinceLastStep / tempo) * 100) : 0;

  return {
    netuid,
    ownerHotkeyHex,
    ownerColdkeyHex,
    subnetName,
    tokenSymbol: tokenSymbol || (netuid === 0 ? 'τ' : `α${netuid}`),
    tempo,
    lastStep,
    blocksSinceLastStep,
    emissionRao,
    alphaInRao,
    alphaOutRao,
    taoInRao,
    alphaOutEmissionRao,
    alphaInEmissionRao,
    taoInEmissionRao,
    pendingAlphaEmissionRao,
    pendingRootEmissionRao,
    subnetVolumeRao,
    networkRegisteredAt,
    identity,
    movingPrice,
    taoIn,
    alphaIn,
    alphaOut,
    spotPriceTao,
    taoInEmissionPerBlock: raoToTao(taoInEmissionRao),
    alphaOutEmissionPerBlock: raoToTao(alphaOutEmissionRao),
    subnetVolumeTao: raoToTao(subnetVolumeRao),
    tempoProgressPct
  };
}

export function decodeAllDynamicInfo(bytes: Uint8Array | number[]): DynamicSubnetInfo[] {
  const reader = new ScaleReader(bytes);
  const count = reader.readCompactNumber();
  const subnets: DynamicSubnetInfo[] = [];
  for (let i = 0; i < count; i++) {
    const present = reader.readU8();
    if (present === 1) {
      subnets.push(decodeDynamicInfoStruct(reader));
    }
  }
  return subnets;
}

export function decodeSimSwapResult(bytes: Uint8Array | number[]): SimSwapResult {
  const reader = new ScaleReader(bytes);
  const taoAmountRao = reader.readU64();
  const alphaAmountRao = reader.readU64();
  const taoFeeRao = reader.readU64();
  const alphaFeeRao = reader.readU64();
  const taoSlippageRao = reader.readU64();
  const alphaSlippageRao = reader.readU64();

  const taoAmount = raoToTao(taoAmountRao);
  const alphaAmount = raoToTao(alphaAmountRao);

  return {
    taoAmountRao,
    alphaAmountRao,
    taoFeeRao,
    alphaFeeRao,
    taoSlippageRao,
    alphaSlippageRao,
    taoAmount,
    alphaAmount,
    taoFee: raoToTao(taoFeeRao),
    alphaFee: raoToTao(alphaFeeRao),
    taoSlippage: raoToTao(taoSlippageRao),
    alphaSlippage: raoToTao(alphaSlippageRao),
    effectivePriceTaoPerAlpha: alphaAmount > 0 ? taoAmount / alphaAmount : 0
  };
}
