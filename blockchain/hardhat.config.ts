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
			// Explicit: the default target of solc 0.8.29. Execution (the network
			// hardfork) is set separately in networks.default.
			evmVersion: 'cancun',
		},
	},
	networks: {
		// Local network used by the tests and gas measurements. The hardfork is
		// set explicitly because gas costs depend on the fee schedule of the EVM
		// version. Default: Osaka (the current Ethereum mainnet hardfork);
		// GAS_HARDFORK repeats the measurement, e.g. for 'prague'.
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
