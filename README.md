# TaoPulse — Bittensor dTAO Multi-Subnet Staking Portfolio & On-Chain Yield Optimizer

**Live App:** [https://zheniaterehanew-ui.github.io/taopulse/](https://zheniaterehanew-ui.github.io/taopulse/)  
**Hackathon:** 2026 Bittensor Global Hackathon — **Track 3: Build with Bittensor Subnets**

![TaoPulse Live dTAO Multi-Subnet Staking Portfolio](demo/taopulse_hero.png)

**TaoPulse** is a zero-backend consumer DeFi portfolio studio built for **Track 3: Build with Bittensor Subnets** of the **2026 Bittensor Global Hackathon**.

![TaoPulse Blue-Chip Core 1,000 TAO Strategy](demo/taopulse_bluechip.png)

It connects directly from the browser to **Bittensor Finney Mainnet (`wss://entrypoint-finney.opentensor.ai:443`)** and **Bittensor Testnet (`wss://test.finney.opentensor.ai:443`)** using a custom zero-dependency Substrate SCALE binary decoder, empowering TAO holders to construct diversified multi-subnet Alpha staking baskets with live on-chain swap quotes and prune-risk protection.

## Key Features
- **Live 140+ dTAO Subnet Screener:** Decodes `subnetInfo_getAllDynamicInfo` in real time directly from Subtensor RPC with implied annualized emission APR, liquidity tiering, EMA momentum spread, and composite quality scoring.
- **1-Click Multi-Subnet Allocation Presets:** Switch seamlessly between **Balanced dTAO Basket**, **Blue-Chip Core** (liquidity-weighted), and **Emission Maximizer**, or customize weights across any live Bittensor subnet.
- **Batched On-Chain Execution Quotes (`swap_simSwapTaoForAlpha`):** Verifies exact Alpha output, protocol fees, and price impact across every leg of your portfolio in a single WebSocket RPC batch.
- **HHI Concentration & On-Chain Prune Guard:** Real-time Herfindahl-Hirschman Index diversification grading (`A+` to `D`), round-trip slippage warnings, and live alerts against `subnetInfo_getSubnetToPrune`.
- **1-Click `btcli` Rebalance Export:** Generates copy-ready `btcli stake add` execution scripts for Finney Mainnet or Testnet.

## Local Development & Verification
```bash
npm install
npm test
npm run build
npm run dev
```

## License
MIT
