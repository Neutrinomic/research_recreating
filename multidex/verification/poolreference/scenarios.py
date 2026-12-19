"""Generate calls and independent expected E8 snapshots for the pinned Motoko actor."""

U = 100_000_000


def scenarios():
    cases, calls, expected = [], [], {}
    state, owner = {}, ''

    def begin(group):
        nonlocal owner, state
        owner = group
        calls.append(f'suite("{group}");')
        cases.append(f'if (groupName == "{group}") {{')
        state = dict(next=1, count=0, mode=0, aliceCount=0, boCount=0, alice=250*U, available=250*U,
                     bo=100*U, pool=0, free=0, second=0, debt=0, staged=0, resting=0, visible=0,
                     positions=0, firstId=0, firstSize=0, transfers=0, journal=4, history=[])

    def check(name, expr, verdict='ok', **changes):
        if f'{owner}.{name}' in expected or not changes.keys() <= state.keys():
            raise ValueError(f'Bad observation {owner}.{name}')
        state.update(changes)
        cases.append(f'  show("{name}", {expr});')
        expected[f'{owner}.{name}'] = dict(result=verdict, **state)

    def create(isolated=True, title="Markets"):
        check('create', f'create("{title}",{str(isolated).lower()})',
              next=2, count=1, aliceCount=1, mode=1 if isolated else 2)

    def transfer(name, amount, pid=1):
        pool = 'second' if pid == 2 else 'pool'
        changes = {pool: state[pool]+amount}
        if pid == 1:
            changes['free'] = state['free']+amount
        method = 'fund' if amount > 0 else 'withdraw'
        check(name, f'{method}MarginPool({pid},{abs(amount)})',
              alice=state['alice']-amount, available=state['available']-amount,
              history=state['history'] + [f'{pid}{amount:+}'], journal=state['journal']+2,
              transfers=state['transfers']+1, **changes)

    def end():
        cases.append('};')

    begin('names')
    for test, name, result in [
        ('over64','界'*65,'length'), ('equals','=x','leading'), ('plus','+x','leading'),
        ('minus','-x','leading'), ('at','@x','leading'), ('tab',r'B\tC','control'),
        ('del',r'B\u{7f}C','control'), ('c1',r'B\u{9f}C','control')]:
        check(test,f'create("{name}",true)',result)
    create(False,'界'*64)
    check('punctuation','create("BTC-swing α=b",true)',next=3,count=2,aliceCount=2)
    check('apiBlank','create("",false)',next=4,count=3,aliceCount=3)
    end()

    begin('registry')
    create()
    cases.append('for (_ in Nat.range(0,62)) { ignore create("Pool",false) };')
    check('sixtyFour','create("last",false)',next=65,count=64,aliceCount=64)
    check('sixtyFive','create("extra",false)','count')
    cases.append('msg := { caller = bo };')
    check('independent','create("Bo",false)',next=66,count=65,boCount=1)
    end()

    begin('season')
    create()
    cases.append('resetRegistry(true);')
    cases.append('let frozen = switch (Map.get(_seasonPoolOwners,Nat.compare,1)) { case (?m) m; case null Debug.todo() };')
    cases.append('assert Map.get(frozen,Text.compare,Principal.toText(alice)) == ?[poolPrincipalOf(1)];')
    check('detached','fundMarginPool(1,10*unit)','foreign',count=0,mode=0,aliceCount=0)
    cases.append('msg := { caller = bo };')
    check('newOwner','create("Bo",false)',next=3,count=1,boCount=1)
    check('oldId','withdrawMarginPool(1,1)','foreign')
    end()

    begin('cash')
    create()
    cases.append('addReserved(alice,usd,231*unit);')
    check('noZero','fundMarginPool(1,0)','zero',available=19*U)
    check('below','fundMarginPool(1,10*unit-1)','minimum')
    check('held','fundMarginPool(1,19*unit+1)','wallet')
    transfer('minimum',10*U)
    check('oneShort','fundMarginPool(1,9*unit-1)','minimum')
    transfer('wholeFree',9*U)
    check('tooMuch','withdrawMarginPool(1,19*unit+1)','pool')
    check('noZeroExit','withdrawMarginPool(1,0)','zero')
    cases.append('sealing := true;')
    check('noNewPool','create("closed",false)','sealed')
    check('noNewFunding','fundMarginPool(1,unit)','sealed')
    transfer('oneAtom',-1)
    transfer('drain',1-19*U)
    check('empty','withdrawMarginPool(1,1)','pool')
    end()

    begin('repeated')
    create(False)
    transfer('funded',50*U)
    transfer('sameCallAgain',50*U)
    transfer('oneExit',-50*U)
    transfer('sameExitAgain',-50*U)
    end()

    opening = 'openPosition(1,btc,#buy,unit/10,0,?(100*unit))'
    other = opening.replace('btc','eth')
    # Match the original form replay's submitted SOL order. In this branch
    # a stale feed produces an actual refusal. No further top-up is needed.
    form = 'openPosition(1,"SOL-ICPUSD",#buy,unit,5_000_000,null)'
    begin('form')
    create(False)
    transfer('funded',50*U)
    cases.append('setMark("SOL",100*unit,300_000_000_001);')
    check('refused',form,'stale')
    cases.append('setMark("SOL",100*unit,0);')
    check('corrected',form.replace('unit,','unit/2,'),free=0,staged=1,positions=1,visible=1,firstId=1,firstSize=U//2)
    end()

    begin('context')
    create(False)
    transfer('funded',50*U)
    cases.append('setMark("SOL",100*unit,0); msg := { caller = bo };')
    check('bo',form,'foreign',history=[],transfers=0)
    cases.append('msg := { caller = alice };')
    check('newMarket',form.replace('"SOL-ICPUSD"','btc'),history=[f'1+{50*U}'],transfers=1,
          free=0,staged=1,positions=1,visible=1,firstId=1,firstSize=U)
    end()

    begin('topup')
    create(False)
    transfer('resumed',50*U)
    check('zeroDebt','openPosition(1,btc,#buy,3*unit,0,?(100*unit))','leverage')
    check('dust',opening.replace('unit/10','unit/10-1'),'dust')
    cases.append('clock += 300_000_000_001;')
    check('stale',opening,'stale')
    cases.append('setMark("BTC",100*unit,300_000_000_000);')
    check('corrected','openPosition(1,btc,#buy,2*unit,0,?(100*unit))',
          staged=1,positions=1,visible=1,firstId=1,firstSize=2*U,free=0)
    check('held','withdrawMarginPool(1,1)','pool')
    check('committed','cancelPoolOrder(1,1)','committed')
    cases.append('clock += 3_000_000_000;')
    check('cancel','cancelPoolOrder(1,1)',staged=0,visible=0,firstId=0,firstSize=0,free=50*U)
    transfer('oneExit',-50*U)
    end()

    # Each 0.1 BTC at 100 reserves 10 quote and the 0.01 ceiling fee.
    hold = 1_001_000_000
    begin('isolated')
    create()
    transfer('funded',50*U)
    check('btc',opening,staged=1,positions=1,visible=1,firstId=1,firstSize=U//10,free=50*U-hold)
    check('second',other,'pending')
    cases.append('msg := { caller = bo };')
    check('hidden','fundMarginPool(1,10*unit)','foreign',visible=0,firstId=0,firstSize=0,transfers=0,history=[])
    check('foreignExit','withdrawMarginPool(1,1)','foreign')
    check('foreignOpen',opening,'foreign')
    cases.append('clock += 3_000_000_000;')
    check('foreignCancel','cancelPoolOrder(1,1)','foreign')
    cases.append('msg := { caller = alice }; rest(1);')
    check('rested',other,'pending',visible=1,firstId=2,firstSize=U//10,staged=0,resting=1,
          free=50*U,transfers=1,history=[f'1+{50*U}'])
    check('alias','cancelPoolOrder(1,1)',visible=0,firstId=0,firstSize=0,resting=0)
    check('alreadyClosed','cancelPoolOrder(1,1)','closed')
    check('clear',other,free=50*U-hold,positions=2,visible=1,firstId=3,firstSize=U//10,staged=1)
    end()

    begin('cross')
    create(False)
    check('another','create("alternate",true)',next=3,count=2,aliceCount=2)
    transfer('funded',50*U)
    transfer('segregated',50*U,2)
    check('btc',opening,staged=1,positions=1,visible=1,firstId=1,firstSize=U//10,free=50*U-hold)
    check('eth',other,staged=2,positions=2,visible=2,free=50*U-2*hold)
    cases.append('clock += 3_000_000_000;')
    check('wrongPool','cancelPoolOrder(2,1)','different')
    check('unlock','cancelPoolOrder(1,1)',staged=1,visible=1,firstId=2,free=50*U-hold)
    transfer('drainSecond',-50*U,2)
    end()

    begin('existing')
    create()
    transfer('funded',50*U)
    check('btc',opening,staged=1,positions=1,visible=1,firstId=1,firstSize=U//10,free=50*U-hold)
    cases.append('clock += 3_000_000_000;')
    check('cancel','cancelPoolOrder(1,1)',staged=0,visible=0,firstId=0,firstSize=0,free=50*U)
    # Seed exposure directly rather than driving matching and settlement.
    cases.append('Accounts.addBalance(accounts,poolPrincipalOf(1),"BTC",unit/10);')
    check('nonzero',other,'position',journal=7)
    end()

    begin('capacity')
    create()
    check('another','create("alternate",true)',next=3,count=2,aliceCount=2)
    transfer('funded',50*U)
    transfer('otherFunded',50*U,2)
    cases.append('for (_ in Nat.range(0,31)) { ignore '+opening+' };')
    check('thirtyTwo',opening,staged=32,positions=1,visible=32,firstId=1,firstSize=U//10,free=0)
    check('sharedCap',other.replace('(1,','(2,'),'full')
    cases.append('clock += 3_000_000_000;')
    check('unlock','cancelPoolOrder(1,1)',staged=31,visible=31,firstId=2,free=hold)
    check('reuse',other.replace('(1,','(2,'),staged=32,positions=2)
    end()

    begin('debt')
    create(False)
    transfer('funded',50*U)
    cases.append('ignore BorrowEngine.borrow(loans,marginAccounts,accounts,reservedBalance,ammPrincipal(),poolPrincipalOf(1),usd,100*unit,Time.now(),marginPriceLookup);')
    check('tooLow','withdrawMarginPool(1,25*unit+1)','health',pool=150*U,free=150*U,debt=100*U,journal=8)
    transfer('at125',-25*U)
    check('oneAtom','withdrawMarginPool(1,1)','health')
    transfer('topupNoRepayment',10*U)
    end()

    begin('basket')
    create(False)
    transfer('funded',50*U)
    cases.append('ignore BorrowEngine.borrow(loans,marginAccounts,accounts,reservedBalance,ammPrincipal(),poolPrincipalOf(1),"BTC",unit/10,Time.now(),marginPriceLookup);')
    cases.append('setMark("BTC",100*unit,300_000_000_001);')
    check('staleWithdrawal','withdrawMarginPool(1,unit)','stale',debt=10*U,journal=8)
    check('staleOutsideMarket',other,'stale')
    cases.append('setMark("BTC",100*unit,300_000_000_000);')
    transfer('exactAge',-U)
    end()
    return '\n'.join(cases), '\n'.join(calls), expected, controls()


def controls():
    return [
        ('name-boundary','if (name.size() > MAX_POOL_NAME_LEN)', 'if (name.size() >= MAX_POOL_NAME_LEN)',
         'names.create','result','length'),
        ('name-rule','switch (MarginPools.nameRefusal(name))','switch (MarginPools.nameRefusal("Pool"))',
         'names.equals','result','ok'),
        ('per-owner-limit','if (owned >= MAX_POOLS_PER_OWNER)','if (owned > MAX_POOLS_PER_OWNER)',
         'registry.sixtyFive','count',65),
        ('id-reuse','Map.clear(marginPools);','Map.clear(marginPools); nextPoolId := 1;',
         'season.detached','next',1),
        ('over-available','if (getAvailable(msg.caller, Types.QUOTE_TOKEN) < amount)',
         'if (Accounts.getBalance(accounts, msg.caller, Types.QUOTE_TOKEN) < amount)',
         'cash.held','pool',19*U+1),
        ('remove-floor','if (amount < Types.MIN_ORDER_ICPUSD and amount < getAvailable',
         'if (false and amount < getAvailable','cash.below','pool',10*U-1),
        ('lose-spend-all','amount < Types.MIN_ORDER_ICPUSD and amount < getAvailable',
         'amount < Types.MIN_ORDER_ICPUSD and amount <= getAvailable','cash.wholeFree','pool',10*U),
        ('omit-transfer','recordPoolTransfer(msg.caller, poolId, amount, #fund);','',
         'repeated.funded','transfers',0),
        ('miss-commit','if (now - d.ts < DEFERRED_COMMIT_NS)','if (false)',
         'topup.committed','free',50*U),
        ('spend-reserved','let poolAvail = getAvailable(poolP, Types.QUOTE_TOKEN);',
         'let poolAvail = Accounts.getBalance(accounts,poolP,Types.QUOTE_TOKEN);',
         'topup.held','pool',50*U-1),
        ('fee-free','let feeUp = Fixed.mulDiv(base, ceilBps, 10_000, true);',
         'let feeUp = 0;','isolated.btc','free',40*U),
        ('stage-guard','if (d.marketId != marketId) { return true }','if (false) { return true }',
         'isolated.second','staged',2),
        ('rest-guard','if (o.marketId != marketId) { return true }','if (false) { return true }',
         'isolated.rested','staged',1),
        ('private-orders','if (not ownsPool(msg.caller, poolId)) { return [] };','',
         'isolated.hidden','visible',1),
        ('wrong-caller','if (not ownsPool(msg.caller, poolId)) { return #err("Not your pool") };\n    cancelPoolOrderInternal',
         'cancelPoolOrderInternal','isolated.foreignCancel','free',50*U),
        ('wrong-pool','if (not Principal.equal(d.owner, poolP))','if (false)',
         'cross.wrongPool','staged',1),
        ('ignore-position','if (otherMarket) {','if (false) {',
         'existing.nonzero','staged',1),
        ('all-isolated','if (poolIsolated(pool))','if (true)',
         'cross.eth','staged',1),
        ('unshared-cap','stagedCountOf(owner) >= STAGED_CAP_PER_OWNER','stagedCountOf(owner) > STAGED_CAP_PER_OWNER',
         'capacity.sharedCap','staged',33),
        ('health-boundary','if (ratio < (Types.INITIAL_HEALTH_RATIO : Int))',
         'if (ratio <= (Types.INITIAL_HEALTH_RATIO : Int))','debt.at125','pool',150*U),
        ('ignore-health','if (ratio < (Types.INITIAL_HEALTH_RATIO : Int))',
         'if (false)','debt.tooLow','pool',125*U-1),
        ('stale-basket','if (not userMarksFresh(poolP))','if (false)',
         'basket.staleWithdrawal','pool',49*U),
        ('stale-entry','switch (userStaleMarkAt(poolP, Time.now()))',
         'switch (userStaleMarkAt(alice, Time.now()))','basket.staleOutsideMarket','staged',1),
    ]
