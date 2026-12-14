// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title FairlyFeeManager
/// @notice Holds per-platform fee configuration. The owner can change these values, but every
///         campaign copies the values that apply at creation time, so later changes never affect
///         an existing sale. The owner has no function that touches contributed funds.
/// @dev Basis points are out of 10_000. Fees are only taken from proceeds after a verified launch.
///      Platform split (from the product brief):
///        O1:   total 150 bps = O1 50 + creator 80 + Fairly 20  (creator share stays with creator)
///        Feel: total 170 bps = Feel 150 (PENDING CONFIRMATION) + creator 0 + Fairly 20
contract FairlyFeeManager is Ownable2Step {
    enum Platform {
        O1,
        Feel
    }

    struct FeeConfig {
        uint16 platformBps; // paid to platformRecipient
        uint16 fairlyBps; // paid to fairlyRecipient
        uint16 creatorBps; // retained by creator (not transferred, reported for transparency)
        address platformRecipient;
    }

    uint16 public constant MAX_TOTAL_BPS = 500; // hard cap: 5% total fee

    error FeeTooHigh();
    error ZeroAddress();

    address public fairlyRecipient;
    mapping(Platform => FeeConfig) private _configs;

    event FairlyRecipientSet(address recipient);
    event PlatformConfigSet(Platform indexed platform, uint16 platformBps, uint16 fairlyBps, uint16 creatorBps, address platformRecipient);

    constructor(address owner_, address fairlyRecipient_) Ownable(owner_) {
        if (fairlyRecipient_ == address(0)) revert ZeroAddress();
        fairlyRecipient = fairlyRecipient_;
        emit FairlyRecipientSet(fairlyRecipient_);
    }

    function setFairlyRecipient(address recipient) external onlyOwner {
        if (recipient == address(0)) revert ZeroAddress();
        fairlyRecipient = recipient;
        emit FairlyRecipientSet(recipient);
    }

    function setPlatformConfig(
        Platform platform,
        uint16 platformBps,
        uint16 fairlyBps,
        uint16 creatorBps,
        address platformRecipient
    ) external onlyOwner {
        uint256 total = uint256(platformBps) + fairlyBps + creatorBps;
        if (total > MAX_TOTAL_BPS) revert FeeTooHigh();
        if (platformRecipient == address(0)) revert ZeroAddress();
        _configs[platform] = FeeConfig(platformBps, fairlyBps, creatorBps, platformRecipient);
        emit PlatformConfigSet(platform, platformBps, fairlyBps, creatorBps, platformRecipient);
    }

    function getConfig(Platform platform) external view returns (FeeConfig memory) {
        return _configs[platform];
    }
}
