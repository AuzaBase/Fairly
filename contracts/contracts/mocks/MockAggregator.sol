// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Test-only price feed. NOT deployed to Base.
contract MockAggregator {
    int256 public answer;
    uint256 public updatedAt;

    constructor(int256 initialAnswer) {
        setAnswer(initialAnswer);
    }

    function decimals() external pure returns (uint8) {
        return 8;
    }

    function setAnswer(int256 a) public {
        answer = a;
        updatedAt = block.timestamp;
    }

    function setUpdatedAt(uint256 t) external {
        updatedAt = t;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, answer, updatedAt, updatedAt, 1);
    }
}
