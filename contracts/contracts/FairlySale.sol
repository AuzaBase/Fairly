// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface IFairlyDistributionView {
    function launched() external view returns (bool);
}

/// @title FairlySale
/// @notice One fixed-price ETH sale per campaign (minimal clone, created by FairlyFactory).
///         - Accepts contributions until the target is reached (then closes immediately) or the deadline passes.
///         - Caps each wallet at walletCapWei (derived from the 3% of total supply rule).
///         - Partially accepts contributions that exceed the remaining target or wallet cap and refunds the excess.
///         - Failed sale (deadline passed, target missed): every contributor can refund once, permissionlessly.
///         - Successful sale: the creator can withdraw proceeds only after the launch is verified on-chain
///           (through FairlyDistribution). If no verified launch exists within launchGrace, contributors can refund.
///         No function lets an admin or creator withdraw or redirect contributions before those conditions.
/// @dev Reentrancy: all ETH-moving functions are nonReentrant and follow checks-effects-interactions.
contract FairlySale is Initializable, ReentrancyGuard {
    enum Status {
        Active,
        Succeeded,
        Failed
    }

    uint256 public constant MIN_CONTRIBUTION = 0.0001 ether;
    uint256 public constant BPS = 10_000;

    error NotInitializedBy();
    error NotActive();
    error ZeroAmount();
    error BelowMinimum();
    error WalletCapReached();
    error RefundNotAvailable();
    error NothingToRefund();
    error NotCreator();
    error NotSucceeded();
    error NotLaunched();
    error AlreadyWithdrawn();
    error TransferFailed();

    event Contributed(address indexed contributor, uint256 accepted, uint256 excessReturned, uint256 totalRaised);
    event SaleClosed(uint64 at, uint256 totalRaised);
    event Refunded(address indexed contributor, uint256 amount);
    event ProceedsWithdrawn(uint256 toCreator, uint256 toPlatform, uint256 toFairly);

    address public factory;
    address public creator;
    address public distribution;
    uint256 public targetWei;
    uint256 public targetUsdCents;
    uint64 public deadline;
    uint64 public launchGrace;
    uint256 public walletCapWei;
    uint256 public totalSupply;
    uint256 public publicTokens;
    uint16 public platformBps;
    uint16 public fairlyBps;
    address public platformRecipient;
    address public fairlyRecipient;

    uint256 public raised;
    uint64 public succeededAt;
    uint256 public contributorCount;
    bool public proceedsWithdrawn;
    mapping(address => uint256) public contributed;
    mapping(address => bool) public refunded;

    constructor() {
        _disableInitializers();
    }

    struct InitParams {
        address creator;
        address distribution;
        uint256 targetWei;
        uint256 targetUsdCents;
        uint64 deadline;
        uint64 launchGrace;
        uint256 walletCapWei;
        uint256 totalSupply;
        uint256 publicTokens;
        uint16 platformBps;
        uint16 fairlyBps;
        address platformRecipient;
        address fairlyRecipient;
    }

    /// @notice Called once by the factory in the same transaction that creates the clone.
    function initialize(InitParams calldata p) external initializer {
        factory = msg.sender;
        creator = p.creator;
        distribution = p.distribution;
        targetWei = p.targetWei;
        targetUsdCents = p.targetUsdCents;
        deadline = p.deadline;
        launchGrace = p.launchGrace;
        walletCapWei = p.walletCapWei;
        totalSupply = p.totalSupply;
        publicTokens = p.publicTokens;
        platformBps = p.platformBps;
        fairlyBps = p.fairlyBps;
        platformRecipient = p.platformRecipient;
        fairlyRecipient = p.fairlyRecipient;
    }

    /// @notice Sale status derived from state and time. Raised can never exceed target.
    function status() public view returns (Status) {
        if (raised == targetWei) return Status.Succeeded;
        if (block.timestamp >= deadline) return Status.Failed;
        return Status.Active;
    }

    function maxContributionFor(address who) public view returns (uint256) {
        if (status() != Status.Active) return 0;
        uint256 remainingTarget = targetWei - raised;
        uint256 used = contributed[who];
        uint256 remainingWallet = walletCapWei > used ? walletCapWei - used : 0;
        return remainingTarget < remainingWallet ? remainingTarget : remainingWallet;
    }

    /// @notice Contribute ETH. Excess above target or wallet cap is returned in the same transaction.
    function contribute() external payable nonReentrant {
        if (status() != Status.Active) revert NotActive();
        if (msg.value == 0) revert ZeroAmount();

        uint256 remainingTarget = targetWei - raised;
        uint256 used = contributed[msg.sender];
        uint256 remainingWallet = walletCapWei > used ? walletCapWei - used : 0;
        if (remainingWallet == 0) revert WalletCapReached();

        uint256 accepted = msg.value;
        if (accepted > remainingTarget) accepted = remainingTarget;
        if (accepted > remainingWallet) accepted = remainingWallet;
        if (accepted < MIN_CONTRIBUTION && accepted != remainingTarget) revert BelowMinimum();

        uint256 excess = msg.value - accepted;

        if (used == 0) {
            contributorCount += 1;
        }
        contributed[msg.sender] = used + accepted;
        raised += accepted;

        if (raised == targetWei) {
            succeededAt = uint64(block.timestamp);
            emit SaleClosed(succeededAt, raised);
        }

        emit Contributed(msg.sender, accepted, excess, raised);

        if (excess > 0) {
            (bool ok, ) = payable(msg.sender).call{value: excess}("");
            if (!ok) revert TransferFailed();
        }
    }

    /// @notice Refund a contribution once. Available when the sale failed, or when the sale succeeded but the
    ///         launch was never verified within launchGrace. Mutually exclusive with withdrawProceeds.
    function refund() external nonReentrant {
        Status s = status();
        bool failed = s == Status.Failed;
        bool stalled = s == Status.Succeeded &&
            succeededAt != 0 &&
            block.timestamp > uint256(succeededAt) + launchGrace &&
            !IFairlyDistributionView(distribution).launched();
        if (!failed && !stalled) revert RefundNotAvailable();

        uint256 amount = contributed[msg.sender];
        if (amount == 0 || refunded[msg.sender]) revert NothingToRefund();

        refunded[msg.sender] = true;
        emit Refunded(msg.sender, amount);

        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    /// @notice Creator withdraws proceeds after the launch is verified. Fees are taken here, using the
    ///         split snapshot taken at creation. The creator's remaining share is transferred to the creator.
    function withdrawProceeds() external nonReentrant {
        if (msg.sender != creator) revert NotCreator();
        if (status() != Status.Succeeded) revert NotSucceeded();
        if (!IFairlyDistributionView(distribution).launched()) revert NotLaunched();
        if (proceedsWithdrawn) revert AlreadyWithdrawn();
        proceedsWithdrawn = true;

        uint256 total = raised;
        uint256 toPlatform = (total * platformBps) / BPS;
        uint256 toFairly = (total * fairlyBps) / BPS;
        uint256 toCreator = total - toPlatform - toFairly;

        emit ProceedsWithdrawn(toCreator, toPlatform, toFairly);

        if (toPlatform > 0) {
            (bool okP, ) = payable(platformRecipient).call{value: toPlatform}("");
            if (!okP) revert TransferFailed();
        }
        if (toFairly > 0) {
            (bool okF, ) = payable(fairlyRecipient).call{value: toFairly}("");
            if (!okF) revert TransferFailed();
        }
        (bool okC, ) = payable(creator).call{value: toCreator}("");
        if (!okC) revert TransferFailed();
    }

    /// @notice Sale never accepts ETH outside contribute(), so accounting stays exact.
    receive() external payable {
        revert NotActive();
    }
}
