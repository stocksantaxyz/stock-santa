// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title SantaSack: the creator-fee wallet of $SANTA. It is a contract, and it has no withdraw function.
///
/// NVDA that enters can leave in two ways only:
///   1. drop()  a gift to $SANTA holders. The contract itself computes every gift:
///              gift pot x your $SANTA / circulating $SANTA. Nobody can be sent more than that, whoever runs the drop.
///   2. coal()  buys $SANTA on its own pool and sends every token to 0x…dEaD (through SantaCoal).
///
/// The elf (the server key that runs the drops) picks the Nice list and the time. It can leave a wallet out, and then
/// that share stays in the sack for the next drop. It cannot raise a share above what the wallet really holds, and it has no way to withdraw NVDA.
/// If the elf disappears for 21 days, anyone can burn the sack down as coal, so nothing is ever stuck.
/// No owner, no upgrade, no pause.
interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function totalSupply() external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function transfer(address, uint256) external returns (bool);
}
struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }
interface ISantaCoal { function coal(PoolKey calldata key, address quote, uint128 amountIn, uint128 minOut) external returns (uint256 burned); }
interface IPonsFactory {
    struct Launch { address token; address curve; address deployer; address creatorFeeRecipient; address pairToken; uint256 graduationThreshold; uint24 poolFee; int24 tickSpacing; uint16 creatorTaxBps; bool buybackEnabled; uint8 phase; uint256 sweptQuote; uint256 sweptTokens; uint256 sweptAt; bool exists; }
    function getLaunchedToken(address token) external view returns (Launch memory);
    function hookOf(address token) external view returns (address);
}
interface IPonsEscrow {
    function balanceOfToken(address account, address token) external view returns (uint256);
    function claimToken(address token) external;
}

contract SantaSack {
    address public constant NVDA = 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC;
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;
    address public constant POOL_MANAGER = 0x8366a39CC670B4001A1121B8F6A443A643e40951;             // holds the pooled $SANTA
    IPonsFactory public constant FACTORY = IPonsFactory(0x134216dE473810945cD63d6c874e7a5c42E64ced);
    IPonsEscrow public constant ESCROW = IPonsEscrow(0xBb7CfC31ce0f041D8C63C6A21d8C1076e29EE95C);

    uint256 public constant COAL_BPS = 2_000;           // 20% of new fees is coal, 80% is gifts
    uint256 public constant MIN_HOLD = 250_000e18;      // Nice list minimum
    uint256 public constant MIN_GAP = 12 hours;         // between two drops, so the same tokens can't be paid twice in a row
    uint256 public constant ELF_GONE = 21 days;
    uint256 public constant OLD_COAL = 0.5e18;          // most NVDA a stranger can burn per call once the elf is gone

    ISantaCoal public immutable santaCoal;
    address public elf;
    address public santa;                               // set once, never changes
    PoolKey public key;

    uint256 public lastDrop;
    uint256 public drops;
    uint256 public giftPot;                             // NVDA waiting for holders, including shares nobody collected yet
    uint256 public coalPot;                             // NVDA waiting to buy and burn
    uint256 public totalGifted;
    uint256 public totalCoal;
    uint256 public lastOldCoal;

    event TokenSet(address santa);
    event ElfSet(address elf);
    event Filled(uint256 toGifts, uint256 toCoal);
    event Gift(uint256 indexed drop, address indexed to, uint256 nvda, uint256 santaHeld);
    event Dropped(uint256 indexed drop, uint256 wallets, uint256 nvda, uint256 circulating, uint256 leftForNext);
    event Coal(uint256 nvda, uint256 santaBurned);

    bool private _in;
    modifier onlyElf() { require(msg.sender == elf, "only the elf"); _; }
    modifier once() { require(!_in, "busy"); _in = true; _; _in = false; }

    constructor(ISantaCoal burner) { santaCoal = burner; elf = msg.sender; lastDrop = block.timestamp - MIN_GAP; }

    /// Once. Only a Pons launch that is paired with NVDA and pays its creator fees to this contract is accepted.
    function setToken(address t) external onlyElf {
        require(santa == address(0), "already set");
        IPonsFactory.Launch memory l = FACTORY.getLaunchedToken(t);
        require(l.exists && l.pairToken == NVDA && l.creatorFeeRecipient == address(this), "not this sack's launch");
        santa = t;
        (address a, address b) = NVDA < t ? (NVDA, t) : (t, NVDA);
        key = PoolKey(a, b, l.poolFee, l.tickSpacing, FACTORY.hookOf(t));
        emit TokenSet(t);
    }

    function setElf(address e) external onlyElf { require(e != address(0), "zero"); elf = e; emit ElfSet(e); }

    /// Claims the creator fees from Pons and splits new NVDA 80/20. Anyone can call it.
    function fill() public {
        if (ESCROW.balanceOfToken(address(this), NVDA) > 0) ESCROW.claimToken(NVDA);
        uint256 bal = IERC20(NVDA).balanceOf(address(this));
        if (bal <= giftPot + coalPot) return;
        uint256 fresh = bal - giftPot - coalPot;
        uint256 c = fresh * COAL_BPS / 10_000;
        coalPot += c; giftPot += fresh - c;
        emit Filled(fresh - c, c);
    }

    /// $SANTA outside the pool and not burned. Every gift is a share of this number.
    function circulating() public view returns (uint256) {
        IERC20 s = IERC20(santa);
        return s.totalSupply() - s.balanceOf(DEAD) - s.balanceOf(POOL_MANAGER) - s.balanceOf(address(this));
    }

    /// One drop, in one transaction. `who` is the Nice list sorted by address (so nobody is listed twice).
    /// `held` is what counts for each wallet; it can never be more than the wallet holds right now.
    /// The elf must be a plain wallet calling directly: a contract could borrow $SANTA from the pool for one transaction.
    function drop(address[] calldata who, uint256[] calldata held) external onlyElf once {
        require(msg.sender == tx.origin && msg.sender.code.length == 0, "plain wallet only");
        require(santa != address(0) && who.length == held.length, "list");
        require(block.timestamp >= lastDrop + MIN_GAP, "too soon");
        fill();
        uint256 pot = giftPot; uint256 circ = circulating(); uint256 sent; uint256 n; address last;
        uint256 d = ++drops;
        lastDrop = block.timestamp;
        for (uint256 i; i < who.length; i++) {
            address a = who[i]; uint256 h = held[i];
            require(a > last, "sort the list"); last = a;
            require(h >= MIN_HOLD && h <= IERC20(santa).balanceOf(a), "not nice");
            require(_isWallet(a), "not a wallet");
            uint256 g = pot * h / circ;
            if (g == 0 || !_send(a, g)) continue;       // a wallet NVDA refuses keeps its share in the sack
            sent += g; n++;
            emit Gift(d, a, g, h);
        }
        require(sent <= pot, "over");
        giftPot = pot - sent; totalGifted += sent;
        emit Dropped(d, n, sent, circ, pot - sent);
    }

    /// Burns the whole coal pot.
    function coal(uint128 minBurn) external onlyElf once returns (uint256) { fill(); uint256 c = coalPot; coalPot = 0; return _coal(c, minBurn); }

    /// After 21 days without a drop anyone can turn the sack into coal, up to 0.5 NVDA, once per hour.
    function oldCoal(uint128 minBurn) external once returns (uint256) {
        require(santa != address(0) && block.timestamp >= lastDrop + ELF_GONE, "the elf is still here");
        require(block.timestamp >= lastOldCoal + 1 hours, "once per hour");
        lastOldCoal = block.timestamp;
        fill();
        uint256 c = coalPot + giftPot; if (c > OLD_COAL) c = OLD_COAL;
        if (c <= coalPot) coalPot -= c; else { giftPot -= c - coalPot; coalPot = 0; }
        return _coal(c, minBurn);
    }

    /// $SANTA that lands here can only be burned.
    function burnSanta() external { uint256 b = IERC20(santa).balanceOf(address(this)); require(IERC20(santa).transfer(DEAD, b), "burn"); }

    function _coal(uint256 amount, uint128 minBurn) internal returns (uint256 burned) {
        require(amount > 0 && amount <= type(uint128).max, "no coal");
        IERC20(NVDA).approve(address(santaCoal), amount);
        burned = santaCoal.coal(key, NVDA, uint128(amount), minBurn);
        totalCoal += amount;
        emit Coal(amount, burned);
    }

    function _send(address to, uint256 v) internal returns (bool) {
        (bool ok, bytes memory r) = NVDA.call(abi.encodeCall(IERC20.transfer, (to, v)));
        return ok && (r.length == 0 || abi.decode(r, (bool)));
    }

    /// A normal wallet: no code, or an EIP-7702 wallet (its code is a 23 byte pointer that starts with 0xef0100).
    function _isWallet(address a) internal view returns (bool) {
        if (a.code.length == 0) return true;
        return a.code.length == 23 && bytes3(a.code) == 0xef0100;
    }
}
