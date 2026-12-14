// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {FairlySale} from "../FairlySale.sol";

/// @notice Test-only attacker: tries to re-enter FairlySale.refund() from its receive(). NOT deployed.
contract ReentrantRefunder {
    FairlySale public immutable sale;
    bool private _reenter;

    constructor(address sale_) {
        sale = FairlySale(payable(sale_));
    }

    function contribute() external payable {
        sale.contribute{value: msg.value}();
    }

    function attackRefund() external {
        _reenter = true;
        sale.refund();
        _reenter = false;
    }

    receive() external payable {
        if (_reenter) {
            sale.refund(); // must revert (nonReentrant), which makes the outer refund revert too
        }
    }
}
