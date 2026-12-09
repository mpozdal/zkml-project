// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @dev Weryfikator Groth16 dla obwodu v3 na krzywej BLS12-381, oparty na
 *      prekompilatach EIP-2537 (dostepnych od Pectra). WYGENEROWANY przez
 *      zero-knowledge/bls12381/gen-verifier.mjs - nie edytowac recznie.
 *
 *      Sprawdza e(A,B) * e(alpha,-beta) * e(vk_x,-gamma) * e(C,-delta) = 1.
 *      Punkty dowodu sa podawane w kodowaniu EIP-2537 (G1: 128 B, G2: 256 B).
 */
contract Groth16VerifierBLS12381V3 {
    uint256 constant R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001;

    address constant G1ADD = address(0x0b);
    address constant G1MSM = address(0x0c);
    address constant PAIRING_CHECK = address(0x0f);

    bytes constant ALPHA = hex"000000000000000000000000000000000c47d2879efde8ecb825c278dcd114c987956a3888ff0e40518c79153a3ca7d4af4dcdaaa3f22327821f2fb1bf23d65c000000000000000000000000000000000aca79d1b10c78ffc9e66b466cf0714193c94d912cb86162a7f67bfd91190faaea1e5720da8e1349de9be6d1a3aa005c";
    bytes constant NEG_BETA = hex"000000000000000000000000000000000aa6275d63f3255656cde6de749651847a9733ca42d7b0ce780db19dd88ae61c71d35ee3310a859428809c5bd9aab0dc0000000000000000000000000000000016ab05f7d10575bffa045d7c3217754d567e3b7eaf40bbe038c87211bc5217e4591d2bf94dbaee5a5668db7677801a3900000000000000000000000000000000052ac17bce01ffc39b20a6a7b1679db200e0400e7c2b59aa54a05e75d149c81d676ee812b89ae283c5a5ab8c604de99200000000000000000000000000000000012109244e6fdd175c7e1ba9487ebd8b2768876961effab2e87ba4bcbafac130d5b2fa6a248c0a0a36de80c52a234e54";
    bytes constant NEG_GAMMA = hex"00000000000000000000000000000000024aa2b2f08f0a91260805272dc51051c6e47ad4fa403b02b4510b647ae3d1770bac0326a805bbefd48056c8c121bdb80000000000000000000000000000000013e02b6052719f607dacd3a088274f65596bd0d09920b61ab5da61bbdc7f5049334cf11213945d57e5ac7d055d042b7e000000000000000000000000000000000d1b3cc2c7027888be51d9ef691d77bcb679afda66c73f17f9ee3837a55024f78c71363275a75d75d86bab79f74782aa0000000000000000000000000000000013fa4d4a0ad8b1ce186ed5061789213d993923066dddaf1040bc3ff59f825c78df74f2d75467e25e0f55f8a00fa030ed";
    bytes constant NEG_DELTA = hex"000000000000000000000000000000000af864299f8a01d69d21aadbaaf1da158b514913a11d3544c6c4c54e8d74b735f7b114ee206ced6986c81e79f07fa67600000000000000000000000000000000128b9760bbf3694298a6a9d5b8ffbe3cb127471efa3531d24c2d543f1ca8c341f59a0ba9b2c99ccf3ae6d6606d32009b000000000000000000000000000000000ffaeae54a4dca957dc744e7d77f858a5405e38dce664431e4522a3c12fab75e45125b8eadaad3833c9fd8c46565587b000000000000000000000000000000000f202f7d10b764075121bd455372cdfaf70b34a9469e8b9cf149bd81c14d992072d84262a10b21e779f3f531c053ed08";
    bytes constant IC0 = hex"000000000000000000000000000000000c680c614b7f68a0a41729bba21a0ee93657a37917b5ead26c78fc2db544b9bd3d60ced30b85771901eda8c374538e35000000000000000000000000000000000a293bc91d773150560a1da0ae7cc1f34a0e50140972963b7109e486a9ef4e0f35d368f56950e49e98507d1a3d4c0d51";
    bytes constant IC1 = hex"00000000000000000000000000000000036273d59d1eaa56ef38c125d0298cc151c4735789635a23ac10eacf07937c7d8b4e04663e9a635b00d7425566aa96fd000000000000000000000000000000000ba3a0c598b81322029486f6ffabf1e34bd6dc13a4feab98097589361f32d2e0958314f592a448f5ad8836ece3928363";
    bytes constant IC2 = hex"000000000000000000000000000000001455b9026ede1fc26e47066a849c8df2cd523e21d6dd16b7012b488357021eb131d3434da435b4aeadb403dd6559ced90000000000000000000000000000000003c554944016759708d8cb2f7a5e937d9dd50990db9e24d4f82925b470793fd7c2f4479d2ac92cb742d9d87765d93623";

    function verifyProof(
        bytes calldata a,
        bytes calldata b,
        bytes calldata c,
        uint256[2] calldata pub
    ) external view returns (bool) {
        if (a.length != 128 || b.length != 256 || c.length != 128) return false;
        if (pub[0] >= R || pub[1] >= R) return false;

        // vk_x = IC0 + sum(pub_i * IC_i)
        (bool ok, bytes memory acc) = G1MSM.staticcall(abi.encodePacked(IC1, pub[0], IC2, pub[1]));
        if (!ok || acc.length != 128) return false;
        bytes memory vkx;
        (ok, vkx) = G1ADD.staticcall(abi.encodePacked(IC0, acc));
        if (!ok || vkx.length != 128) return false;

        // Wejscie parowania skladane w dwoch krokach (limit stosu przy 8 argumentach).
        bytes memory input = bytes.concat(a, b, ALPHA, NEG_BETA);
        input = bytes.concat(input, vkx, NEG_GAMMA, c, NEG_DELTA);
        bytes memory out;
        (ok, out) = PAIRING_CHECK.staticcall(input);
        return ok && out.length == 32 && abi.decode(out, (uint256)) == 1;
    }
}
