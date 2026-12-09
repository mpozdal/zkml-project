import { defineConfig } from 'hardhat/config';
import hardhatIgnitionPlugin from '@nomicfoundation/hardhat-ignition';
import hardhatIgnitionViemPlugin from '@nomicfoundation/hardhat-ignition-viem';
import hardhatMochaPlugin from '@nomicfoundation/hardhat-mocha';
import hardhatVerifyPlugin from '@nomicfoundation/hardhat-verify';
import hardhatViemPlugin from '@nomicfoundation/hardhat-viem';

import 'dotenv/config';

export default defineConfig({
	plugins: [
		hardhatIgnitionPlugin,
		hardhatIgnitionViemPlugin,
		hardhatMochaPlugin,
		hardhatVerifyPlugin,
		hardhatViemPlugin,
	],
	solidity: {
		version: '0.8.29',
		settings: {
			optimizer: {
				enabled: true,
				runs: 200,
			},
			// Jawnie: domyslny cel solc 0.8.29. Wykonanie (hardfork sieci) jest
			// ustawiane osobno w networks.default.
			evmVersion: 'cancun',
		},
	},
	networks: {
		// Siec lokalna uzywana przez testy i pomiary gazu. Hardfork ustawiony
		// jawnie, bo koszt gazu zalezy od harmonogramu oplat danej wersji EVM.
		// Domyslnie Osaka (biezacy hardfork sieci glownej Ethereum); zmienna
		// GAS_HARDFORK pozwala powtorzyc pomiar np. dla 'prague'.
		default: {
			type: 'edr-simulated',
			hardfork: process.env.GAS_HARDFORK ?? 'osaka',
		},
		sepolia: {
			type: 'http',
			url: process.env.SEPOLIA_URL ?? '',
			accounts: process.env.PRIVATE_KEY ? [process.env.PRIVATE_KEY] : [],
		},
	},
});
