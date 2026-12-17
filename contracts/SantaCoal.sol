// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title SantaCoal — "coal for the naughty": buys a Pons v3 memecoin with its ERC20 quote token directly on the
/// Uniswap v4 PoolManager and sends every bought token to 0x…dEaD in the same transaction.
/// No owner, no storage, no upgrade. It never holds funds between calls: it pulls exactly `amountIn` of the quote
/// token from the caller, swaps it, and the output can only go to the dead address.
interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
}

struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }
struct SwapParams { bool zeroForOne; int256 amountSpecified; uint160 sqrtPriceLimitX96; }

interface IPoolManager {
    function unlock(bytes calldata data) external returns (bytes memory);
    function swap(PoolKey memory key, SwapParams memory params, bytes calldata hookData) external returns (int256 delta);
    function sync(address currency) external;
    function settle() external payable returns (uint256);
    function take(address currency, address to, uint256 amount) external;
}

contract SantaCoal {
    IPoolManager public immutable manager;
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;
    uint160 internal constant MIN_SQRT_PRICE = 4295128739;
    uint160 internal constant MAX_SQRT_PRICE = 1461446703485210103287273052203988822378723970342;

    event Coal(address indexed payer, address indexed token, uint256 quoteIn, uint256 burned);

    error OnlyManager();
    error TooLittleBurned(uint256 burned, uint256 minOut);

    constructor(IPoolManager _manager) { manager = _manager; }

    /// @param key     the Pons v3 pool key (quote token / memecoin, Pons hook)
    /// @param quote   the quote token paid in (e.g. tokenized NVDA)
    /// @param amountIn exact amount of `quote` pulled from msg.sender (approve this contract first)
    /// @param minOut  minimum memecoin that must reach 0x…dEaD, else the whole tx reverts
    function coal(PoolKey calldata key, address quote, uint128 amountIn, uint128 minOut) external returns (uint256 burned) {
        require(quote == key.currency0 || quote == key.currency1, "quote not in pool");
        require(IERC20(quote).transferFrom(msg.sender, address(this), amountIn), "pull failed");
        burned = abi.decode(manager.unlock(abi.encode(key, quote, amountIn, msg.sender)), (uint256));
        if (burned < minOut) revert TooLittleBurned(burned, minOut);
        emit Coal(msg.sender, quote == key.currency0 ? key.currency1 : key.currency0, amountIn, burned);
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(manager)) revert OnlyManager();
        (PoolKey memory key, address quote, uint128 amountIn, address payer) = abi.decode(data, (PoolKey, address, uint128, address));
        bool zeroForOne = quote == key.currency0;
        int256 delta = manager.swap(
            key,
            SwapParams({ zeroForOne: zeroForOne, amountSpecified: -int256(uint256(amountIn)), sqrtPriceLimitX96: zeroForOne ? MIN_SQRT_PRICE + 1 : MAX_SQRT_PRICE - 1 }),
            ""
        );
        int128 a0 = int128(delta >> 128);
        int128 a1 = int128(delta);
        (int128 paid, int128 got) = zeroForOne ? (a0, a1) : (a1, a0);
        address out = zeroForOne ? key.currency1 : key.currency0;
        // pay what we owe in the quote token
        uint256 owe = uint256(uint128(-paid));
        manager.sync(quote);
        require(IERC20(quote).transfer(address(manager), owe), "pay failed");
        manager.settle();
        // every memecoin bought goes to the dead address
        uint256 amountOut = uint256(uint128(got));
        manager.take(out, DEAD, amountOut);
        // refund any quote token the hook did not use (exact-in normally uses all of it)
        if (owe < amountIn) require(IERC20(quote).transfer(payer, amountIn - owe), "refund failed");
        return abi.encode(amountOut);
    }

}
