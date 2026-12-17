// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title SantaCoal — "coal for the naughty": buys a Pons v3 memecoin with its ERC20 quote token directly on the
/// Uniswap v4 PoolManager and sends every bought token to 0x…dEaD in the same transaction.
/// No owner, no storage, no upgrade. It never holds funds between calls: it pulls exactly `amountIn` from the caller,
/// swaps it, and the output can only go to the dead address.
/// coal()     pays with the quote token itself (tokenized NVDA).
/// coalWith() pays with another token (USDG): it buys the quote token on a Uniswap v3 pool first, then does the same.
interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
}

interface IV3Pool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160 sqrtPriceLimitX96, bytes calldata data) external returns (int256 amount0, int256 amount1);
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
    error OnlyPool();

    constructor(IPoolManager _manager) { manager = _manager; }

    /// @param key     the Pons v3 pool key (quote token / memecoin, Pons hook)
    /// @param quote   the quote token paid in (e.g. tokenized NVDA)
    /// @param amountIn exact amount of `quote` pulled from msg.sender (approve this contract first)
    /// @param minOut  minimum memecoin that must reach 0x…dEaD, else the whole tx reverts
    function coal(PoolKey calldata key, address quote, uint128 amountIn, uint128 minOut) external returns (uint256 burned) {
        require(quote == key.currency0 || quote == key.currency1, "quote not in pool");
        require(IERC20(quote).transferFrom(msg.sender, address(this), amountIn), "pull failed");
        burned = _coal(key, quote, amountIn, minOut);
    }

    /// Same burn, paid in another token (e.g. USDG) through a Uniswap v3 pool pay/quote.
    /// @param pool     the v3 pool that holds `pay` and `quote`
    /// @param pay      the token pulled from msg.sender (approve this contract first)
    /// @param amountIn exact amount of `pay`; anything the pool does not take goes back to msg.sender
    /// @param minOut   minimum memecoin that must reach 0x…dEaD, else the whole tx reverts and `pay` stays with the caller
    function coalWith(IV3Pool pool, PoolKey calldata key, address quote, address pay, uint128 amountIn, uint128 minOut) external returns (uint256 burned) {
        require(quote == key.currency0 || quote == key.currency1, "quote not in pool");
        bool zeroForOne = pay == pool.token0();
        require(zeroForOne ? quote == pool.token1() : (pay == pool.token1() && quote == pool.token0()), "wrong v3 pool");
        require(IERC20(pay).transferFrom(msg.sender, address(this), amountIn), "pull failed");
        assembly ("memory-safe") { tstore(0, pool) }
        (int256 a0, int256 a1) = pool.swap(address(this), zeroForOne, int256(uint256(amountIn)), zeroForOne ? MIN_SQRT_PRICE + 1 : MAX_SQRT_PRICE - 1, abi.encode(pay));
        assembly ("memory-safe") { tstore(0, 0) }
        (int256 paid, int256 got) = zeroForOne ? (a0, -a1) : (a1, -a0);
        require(got > 0 && got <= int256(uint256(type(uint128).max)), "no quote bought");
        if (uint256(paid) < amountIn) require(IERC20(pay).transfer(msg.sender, amountIn - uint256(paid)), "refund failed");
        burned = _coal(key, quote, uint128(uint256(got)), minOut);
    }

    /// The v3 pool asks to be paid; only the pool of the coalWith() call in progress may ask.
    function uniswapV3SwapCallback(int256 a0, int256 a1, bytes calldata data) external {
        address pool;
        assembly ("memory-safe") { pool := tload(0) }
        if (msg.sender != pool) revert OnlyPool();
        require(IERC20(abi.decode(data, (address))).transfer(msg.sender, uint256(a0 > 0 ? a0 : a1)), "pay failed");
    }

    function _coal(PoolKey calldata key, address quote, uint128 amountIn, uint128 minOut) internal returns (uint256 burned) {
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
