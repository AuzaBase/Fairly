// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface IFairlySaleView {
    function status() external view returns (uint8);
    function raised() external view returns (uint256);
    function contributed(address) external view returns (uint256);
    function succeededAt() external view returns (uint64);
    function launchGrace() external view returns (uint64);
    function totalSupply() external view returns (uint256);
    function publicTokens() external view returns (uint256);
}

/// @title FairlyDistribution
/// @notice Per-campaign token distribution (minimal clone). Allocation is computed on-chain:
///         allocation(user) = contributed(user) * publicTokens / totalRaised
///         Launch verification: the keeper calls markLaunched(token) only after the launched token's
///         total supply matches the campaign and the distribution contract already holds publicTokens.
///         The keeper cannot move contributor ETH; it can only mark the launch verified.
/// @dev Claims are pull-based and single-use per address. Dust (rounding) stays in this contract.
contract FairlyDistribution is Initializable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    error NotKeeper();
    error AlreadyLaunched();
    error SaleNotSucceeded();
    error LaunchWindowClosed();
    error SupplyMismatch();
    error InsufficientFunding();
    error NotLaunchedYet();
    error NothingToClaim();
    error ZeroAddress();

    event LaunchVerified(address indexed token, bytes32 launchRef, uint256 fundedAmount);
    event Claimed(address indexed user, uint256 amount);

    address public sale;
    address public keeper;
    address public token;
    bool public launched;
    bytes32 public launchRef;
    uint256 public publicTokens;
    uint256 public totalSupply;
    uint256 public totalClaimed;
    mapping(address => uint256) public claimed;

    constructor() {
        _disableInitializers();
    }

    function initialize(address sale_, address keeper_, uint256 totalSupply_, uint256 publicTokens_) external initializer {
        if (sale_ == address(0) || keeper_ == address(0)) revert ZeroAddress();
        sale = sale_;
        keeper = keeper_;
        totalSupply = totalSupply_;
        publicTokens = publicTokens_;
    }

    /// @notice Public allocation for a contributor, computed from on-chain sale state.
    function allocationOf(address user) public view returns (uint256) {
        IFairlySaleView s = IFairlySaleView(sale);
        uint256 raised = s.raised();
        if (raised == 0) return 0;
        return (s.contributed(user) * publicTokens) / raised;
    }

    /// @notice Verify the launch. Requires: sale succeeded, inside the launch window, token supply matches,
    ///         and publicTokens already transferred to this contract.
    function markLaunched(address token_, bytes32 launchRef_) external {
        if (msg.sender != keeper) revert NotKeeper();
        if (launched) revert AlreadyLaunched();
        if (token_ == address(0)) revert ZeroAddress();
        IFairlySaleView s = IFairlySaleView(sale);
        // status 1 == Succeeded
        if (s.status() != 1) revert SaleNotSucceeded();
        if (block.timestamp > uint256(s.succeededAt()) + uint256(s.launchGrace())) revert LaunchWindowClosed();
        if (IERC20Metadata(token_).totalSupply() != totalSupply) revert SupplyMismatch();
        uint256 funded = IERC20(token_).balanceOf(address(this));
        if (funded < publicTokens) revert InsufficientFunding();

        token = token_;
        launchRef = launchRef_;
        launched = true;
        emit LaunchVerified(token_, launchRef_, funded);
    }

    /// @notice Claim the caller's public allocation of the launched token.
    function claim() external nonReentrant {
        if (!launched) revert NotLaunchedYet();
        if (claimed[msg.sender] != 0) revert NothingToClaim();
        uint256 amount = allocationOf(msg.sender);
        if (amount == 0) revert NothingToClaim();

        claimed[msg.sender] = amount;
        totalClaimed += amount;
        emit Claimed(msg.sender, amount);
        IERC20(token).safeTransfer(msg.sender, amount);
    }
}
