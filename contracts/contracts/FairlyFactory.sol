// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {FairlyFeeManager} from "./FairlyFeeManager.sol";
import {FairlySale} from "./FairlySale.sol";
import {FairlyDistribution} from "./FairlyDistribution.sol";

interface IAggregatorV3 {
    function decimals() external view returns (uint8);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// @title FairlyFactory
/// @notice Creates fair-launch campaigns. Each campaign is a FairlySale + FairlyDistribution clone pair.
///         Limits enforced here (all immutable after creation):
///         - target <= $15,000 (USD cents, converted to wei with a fresh Chainlink ETH/USD price)
///         - duration between 1 hour and 48 hours
///         - public allocation between 1 and 50% of total supply (bps)
///         - wallet cap = 3% of total supply, expressed as a contribution cap
///         The factory owner can change the keeper and fee config for FUTURE campaigns only.
///         The owner has no function that moves campaign funds.
contract FairlyFactory is Ownable2Step {
    enum Platform {
        O1,
        Feel
    }

    struct CampaignParams {
        uint256 targetUsdCents;
        uint256 totalSupply;
        uint16 publicBps;
        uint64 duration;
        Platform platform;
    }

    struct Campaign {
        address sale;
        address distribution;
        address creator;
        Platform platform;
        uint64 createdAt;
        uint64 deadline;
        uint256 targetWei;
        uint256 totalSupply;
        uint256 publicTokens;
    }

    uint256 public constant MIN_TARGET_USD_CENTS = 100_000; // $1,000
    uint256 public constant MAX_TARGET_USD_CENTS = 1_500_000; // $15,000
    uint64 public constant MIN_DURATION = 1 hours;
    uint64 public constant MAX_DURATION = 48 hours;
    uint16 public constant MAX_PUBLIC_BPS = 5_000; // 50%
    uint16 public constant WALLET_CAP_BPS = 300; // 3% of total supply
    uint256 public constant BPS = 10_000;
    uint256 public constant MAX_ORACLE_AGE = 1 hours;

    error InvalidTarget();
    error InvalidDuration();
    error InvalidPublicAllocation();
    error InvalidSupply();
    error InvalidOraclePrice();
    error ZeroAddress();
    error NoPlatformConfig();
    error PlatformNotEnabled();

    address public immutable saleImplementation;
    address public immutable distributionImplementation;
    FairlyFeeManager public immutable feeManager;
    IAggregatorV3 public immutable ethUsdFeed;
    address public keeper;
    uint64 public launchGrace;

    Campaign[] private _campaigns;

    event CampaignCreated(
        uint256 indexed id,
        address indexed creator,
        address sale,
        address distribution,
        Platform platform,
        uint256 targetWei,
        uint64 deadline,
        uint256 totalSupply,
        uint256 publicTokens
    );
    event KeeperSet(address keeper);
    event LaunchGraceSet(uint64 grace);

    constructor(
        address owner_,
        address saleImpl_,
        address distributionImpl_,
        FairlyFeeManager feeManager_,
        IAggregatorV3 ethUsdFeed_,
        address keeper_,
        uint64 launchGrace_
    ) Ownable(owner_) {
        if (saleImpl_ == address(0) || distributionImpl_ == address(0) || address(feeManager_) == address(0)
            || address(ethUsdFeed_) == address(0) || keeper_ == address(0)) revert ZeroAddress();
        saleImplementation = saleImpl_;
        distributionImplementation = distributionImpl_;
        feeManager = feeManager_;
        ethUsdFeed = ethUsdFeed_;
        keeper = keeper_;
        launchGrace = launchGrace_;
        emit KeeperSet(keeper_);
        emit LaunchGraceSet(launchGrace_);
    }

    function setKeeper(address keeper_) external onlyOwner {
        if (keeper_ == address(0)) revert ZeroAddress();
        keeper = keeper_;
        emit KeeperSet(keeper_);
    }

    function setLaunchGrace(uint64 grace) external onlyOwner {
        launchGrace = grace;
        emit LaunchGraceSet(grace);
    }

    function campaignCount() external view returns (uint256) {
        return _campaigns.length;
    }

    function getCampaign(uint256 id) external view returns (Campaign memory) {
        return _campaigns[id];
    }

    /// @notice USD cents -> wei at the current Chainlink ETH/USD price.
    /// @dev wei = cents * 1e24 / price8, where price8 is USD per ETH with 8 decimals.
    function usdCentsToWei(uint256 cents) public view returns (uint256) {
        (, int256 answer, , uint256 updatedAt, ) = ethUsdFeed.latestRoundData();
        if (answer <= 0) revert InvalidOraclePrice();
        if (updatedAt + MAX_ORACLE_AGE < block.timestamp) revert InvalidOraclePrice();
        return (cents * 1e24) / uint256(answer);
    }

    function createCampaign(CampaignParams calldata p) external returns (uint256 id, address sale, address distribution) {
        if (p.targetUsdCents < MIN_TARGET_USD_CENTS || p.targetUsdCents > MAX_TARGET_USD_CENTS) revert InvalidTarget();
        if (p.duration < MIN_DURATION || p.duration > MAX_DURATION) revert InvalidDuration();
        if (p.publicBps == 0 || p.publicBps > MAX_PUBLIC_BPS) revert InvalidPublicAllocation();
        if (p.totalSupply == 0 || p.totalSupply > type(uint128).max) revert InvalidSupply();
        // Launch platform: O1 only for now. Feel has no documented launch API.
        if (p.platform != Platform.O1) revert PlatformNotEnabled();

        FairlyFeeManager.FeeConfig memory fee = feeManager.getConfig(FairlyFeeManager.Platform(uint8(p.platform)));
        if (fee.platformRecipient == address(0)) revert NoPlatformConfig();

        uint256 targetWei = usdCentsToWei(p.targetUsdCents);
        if (targetWei == 0) revert InvalidTarget();
        uint256 publicTokens = (p.totalSupply * p.publicBps) / BPS;
        if (publicTokens == 0) revert InvalidPublicAllocation();
        // Wallet cap: contribution c buys c * publicTokens / targetWei tokens (total raised equals target).
        // Requiring tokens <= 3% of supply gives c <= 3% * supply * target / publicTokens = 300 * target / publicBps.
        uint256 walletCapWei = (targetWei * WALLET_CAP_BPS) / p.publicBps;

        uint64 deadline = uint64(block.timestamp) + p.duration;
        address creator = msg.sender;

        sale = Clones.clone(saleImplementation);
        distribution = Clones.clone(distributionImplementation);

        FairlySale(payable(sale)).initialize(
            FairlySale.InitParams({
                creator: creator,
                distribution: distribution,
                targetWei: targetWei,
                targetUsdCents: p.targetUsdCents,
                deadline: deadline,
                launchGrace: launchGrace,
                walletCapWei: walletCapWei,
                totalSupply: p.totalSupply,
                publicTokens: publicTokens,
                platformBps: fee.platformBps,
                fairlyBps: fee.fairlyBps,
                platformRecipient: fee.platformRecipient,
                fairlyRecipient: feeManager.fairlyRecipient()
            })
        );
        FairlyDistribution(distribution).initialize(sale, keeper, p.totalSupply, publicTokens);

        id = _campaigns.length;
        _campaigns.push(
            Campaign({
                sale: sale,
                distribution: distribution,
                creator: creator,
                platform: p.platform,
                createdAt: uint64(block.timestamp),
                deadline: deadline,
                targetWei: targetWei,
                totalSupply: p.totalSupply,
                publicTokens: publicTokens
            })
        );

        emit CampaignCreated(id, creator, sale, distribution, p.platform, targetWei, deadline, p.totalSupply, publicTokens);
    }
}
