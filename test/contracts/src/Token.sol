// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// The contract that the tests deploy and call.
contract Token {
    struct Order {
        address to;
        uint256 value;
    }

    event Transfer(address indexed from, address indexed to, uint256 value);

    uint8 public constant decimals = 6;
    string public symbol;
    uint256 public deposits;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(string memory symbol_, uint256 supply) {
        symbol = symbol_;
        balanceOf[msg.sender] = supply;
        emit Transfer(address(0), msg.sender, supply);
    }

    function transfer(address to, uint256 value) public returns (bool) {
        require(balanceOf[msg.sender] >= value, "not enough tokens");
        balanceOf[msg.sender] -= value;
        balanceOf[to] += value;
        emit Transfer(msg.sender, to, value);
        return true;
    }

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        return true;
    }

    function pay(Order[] calldata orders) external {
        for (uint256 i = 0; i < orders.length; i++) {
            transfer(orders[i].to, orders[i].value);
        }
    }

    function deposit() external payable {
        deposits += msg.value;
    }

    function summary() external view returns (string memory name, uint256 paid) {
        return (symbol, deposits);
    }
}

/// Behaves in ways that a wallet or a server must survive.
contract Trap {
    error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callback, bytes extraData);

    event Tick(uint256 number);

    uint256 public decimals;
    string public symbol = "TRAP";
    string public url;

    constructor(uint256 decimals_, string memory url_) {
        decimals = decimals_;
        url = url_;
    }

    /// Asks the caller to fetch a URL (EIP-3668).
    function lookup() external view returns (string memory) {
        string[] memory urls = new string[](1);
        urls[0] = url;
        revert OffchainLookup(address(this), urls, "", this.finish.selector, "");
    }

    function finish(bytes calldata response, bytes calldata) external pure returns (string memory) {
        return string(response);
    }

    /// Says that everybody is rich, and then reports a failure instead of reverting, like some old tokens.
    function balanceOf(address) external pure returns (uint256) {
        return type(uint256).max;
    }

    function transfer(address, uint256) external pure returns (bool) {
        return false;
    }

    function tick(uint256 count) external {
        for (uint256 i = 0; i < count; i++) {
            emit Tick(i);
        }
    }
}
