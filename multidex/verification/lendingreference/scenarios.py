"""Small explicit balance sheets for the pinned Motoko fixture. Unit = 10^8 atoms."""
UNIT = 10**8
SCALE = 10**24
COLUMNS = ('aCash aBase bCash bBase vCash vBase tCash tBase insurance arrears held lent reserve nav '
           'supply basis aLp bLp aLock bLock totalLock scale aCap bCap borrower '
           'aCashHold aBaseHold aLpHold vCashHold vBaseHold pending recent latest waits arms events grossLoss impairedPools').split()


def scenarios():
    u = UNIT
    groups, expected, controls = {}, {}, []
    state = {}

    def begin(name, start, **fields):
        nonlocal group
        group = name
        groups[group] = [start]
        state.clear()
        state.update(dict.fromkeys(COLUMNS, 0))
        state.update(scale=SCALE, outcome='-')
        state.update(fields)

    def act(code):
        groups[group].append(code)

    def step(test, call, result, **delta):
        act(f'show("{test}",{call});')
        state.update(delta)
        h = state['vCash'] + 100*state['vBase']
        n = max(0, h + state['lent'] - state['reserve'] - state['arrears'])
        s = state['aLp'] + state['bLp']
        state.update(held=h, nav=n, supply=s, result=result)
        free = s - state['totalLock']
        for who in ('a','b'):
            unlocked = state[who+'Lp'] - state[who+'Lock']
            state[who+'Cap'] = (unlocked if n == 0 else
                                min(unlocked, unlocked*h*s//(free*n)) if free else 0)
        if min(state[k] for k in COLUMNS) < 0:
            raise ValueError(f'negative expected amount at {group}.{test}')
        expected[group+'.'+test] = state.copy()

    def control(name, old, new, test, field, wrong):
        controls.append((name, old, new, group+'.'+test, field, wrong))

    group = None
    begin('cash','credit(alice,0,1000*unit); credit(bo,0,100*unit);',aCash=1000*u,bCash=100*u)
    step('empty','mint(alice,0,0)','empty')
    step('minimum','mint(alice,0,1000*unit-1)','first')
    step('first','mint(alice,0,1000*unit)','mint',aCash=0,vCash=1000*u,aLp=1000*u,basis=1000*u,events=1)
    step('next','mint(bo,0,100*unit)','mint',bCash=0,vCash=1100*u,bLp=90*u,basis=1100*u,events=2)
    control('first-minimum','depositValueUsd < LP_MIN_FIRST_DEPOSIT_USD','depositValueUsd < 1',
            'minimum','aCash',1)
    control('discount','VaultMath.feeMultiplier(wMid, Fixed.fromFloat(vaultTargetWeight(token)))',
            'Fixed.SCALE','next','bLp',100*u)
    control('gross-basis','vaultCostBasis += depositValueUsd','vaultCostBasis += effectiveValue',
            'next','basis',1090*u)

    begin('offset','credit(alice,0,1000*unit); credit(bo,0,10*unit);',aCash=1000*u,bCash=10*u)
    step('first','mint(alice,0,1000*unit)','mint',aCash=0,vCash=1000*u,aLp=1000*u,basis=1000*u,events=1)
    residue = 1000*u - 999*u*996//1000
    step('partial','burn(alice,999*unit)','burn',aCash=1000*u-residue,vCash=residue,aLp=u,basis=u,events=2)
    issued = 9*u*(u+u)//(residue+u)
    step('second','mint(bo,0,10*unit)','mint',bCash=0,bLp=issued,vCash=residue+10*u,basis=11*u,events=3)
    if (residue+10*u)*u >= residue*(issued+u):
        raise ValueError('example no longer distinguishes the virtual offset')
    paid = (residue+10*u)*issued*996//((u+issued)*1000)
    step('secondExit','burn(bo,getVaultLp(bo))','burn',bLp=0,bCash=paid,
         vCash=residue+10*u-paid,basis=11*u*u//(u+issued),events=4)
    control('without-offset','VaultMath.mintAmount(effectiveValue, vaultLPSupply, vaultBefore.totalQuoteValue)',
            'if (vaultLPSupply == 0) effectiveValue else effectiveValue * vaultLPSupply / vaultBefore.totalQuoteValue',
            'second','bLp',9*u*u//residue)

    # Repeat the same four economic decisions through the public staged path.
    begin('stagedOffset','credit(alice,0,1000*unit); credit(bo,0,10*unit);',aCash=1000*u,bCash=10*u)
    act('assert staged(depositLp(btc,0,1000*unit)) == "stage1"; clock += second; stampReleaseRef(btc,clock,clock);')
    step('first','tick()','tick',aCash=0,vCash=1000*u,aLp=1000*u,basis=1000*u,events=1,
         recent=1,latest=1,arms=1,outcome='mint'+str(1000*u))
    act('assert staged(withdrawLp(999*unit)) == "stage2"; clock += second;')
    step('partial','tick()','tick',aCash=1000*u-residue,vCash=residue,aLp=u,basis=u,events=2,
         recent=2,latest=2,outcome='burn0/'+str(1000*u-residue))
    act('msg := {caller=bo}; assert staged(depositLp(btc,0,10*unit)) == "stage3"; '
        'clock += second; stampReleaseRef(btc,clock,clock);')
    step('second','tick()','tick',bCash=0,bLp=issued,vCash=residue+10*u,basis=11*u,events=3,
         recent=1,latest=3,outcome='mint'+str(issued))
    act('assert staged(withdrawLp(getVaultLp(bo))) == "stage4"; clock += second;')
    step('secondExit','tick()','tick',bLp=0,bCash=paid,vCash=residue+10*u-paid,basis=11*u*u//(u+issued),
         events=4,recent=2,latest=4,outcome='burn0/'+str(paid))

    begin('basket','credit(alice,5*unit,500*unit);',aBase=5*u,aCash=500*u)
    step('first','mint(alice,5*unit,500*unit)','mint',aBase=0,aCash=0,vBase=5*u,vCash=500*u,
         aLp=1000*u,basis=1000*u,events=1)
    step('zero','burn(alice,1)','zeroBasket')
    act('addReserved(vault,"BTC",unit);')
    step('reservedBase','burn(alice,1000*unit)','vaultHeld',vBaseHold=u)
    act('assert subReserved(vault,"BTC",unit); addReserved(vault,usd,10*unit);')
    step('reservedCash','burn(alice,1000*unit)','vaultHeld',vBaseHold=0,vCashHold=10*u)
    act('assert subReserved(vault,usd,10*unit);')
    step('last','burn(alice,1000*unit)','burn',vCashHold=0,aLp=0,basis=0,vCash=0,vBase=0,
         aBase=498*u//100,aCash=498*u,tBase=2*u//100,tCash=2*u,events=2)
    control('protect-base','basket.btc    > availOf("BTC",              btcHeld)',
            'false','reservedBase','result','burn')
    control('protect-quote','basket.icpusd > availOf(Types.QUOTE_TOKEN,  icpusdHeld)',
            'false','reservedCash','result','burn')
    control('exit-fee','LP_EXIT_FEE_BPS : Nat = 40','LP_EXIT_FEE_BPS : Nat = 0','last','aCash',500*u)
    control('final-sweep','if (vaultLPSupply == 0) { sweepZeroSupplyVaultToTreasury() };\n\n    // Permanent history',
            '// Permanent history','last','tCash',0)

    begin('restart','credit(alice,0,1000*unit); credit(vault,unit,5*unit); addReserved(vault,"BTC",unit); '
          'insuranceShareSupply := unit; insuranceOwedUsd := 3*unit;',aCash=1000*u,vBase=u,vBaseHold=u,vCash=5*u,arrears=3*u)
    step('initial','"snapshot"','snapshot')
    step('sweep','mint(alice,0,1000*unit)','weight',tCash=2*u,arrears=0,insurance=3*u,vCash=0)
    act('assert subReserved(vault,"BTC",unit);')
    step('genesis','mint(alice,0,1000*unit)','mint',vBaseHold=0,tBase=u,vBase=0,
         aCash=0,vCash=1000*u,aLp=1000*u,basis=1000*u,events=1)
    control('settle-arrears','    settleInsuranceArrears();','    ();','sweep','insurance',0)

    begin('wallet','credit(alice,unit,10*unit); addReserved(alice,"BTC",1); addReserved(alice,usd,1); '
          'seed(0,1000*unit,0,1000*unit);',aBase=u,aCash=10*u,aCashHold=1,aBaseHold=1,
          bLp=1000*u,vCash=1000*u,basis=1000*u)
    step('cash','mint(alice,0,10*unit)','cashHeld')
    step('base','mint(alice,unit,0)','baseHeld')
    step('floor','mint(alice,0,9*unit)','minimum')
    # One contributed asset uses all free units despite the unrelated base balance.
    step('all','mint(alice,0,10*unit-1)','mint',aCash=1,vCash=1010*u-1,aLp=9*u-1,basis=1010*u-1,events=1)
    control('cash-hold','let q = getAvailable(depositor, Types.QUOTE_TOKEN);',
            'let q = Accounts.getBalance(accounts,depositor,Types.QUOTE_TOKEN);','cash','result','mint')
    control('base-hold','let b = getAvailable(depositor, pool.baseToken);',
            'let b = Accounts.getBalance(accounts,depositor,pool.baseToken);','base','result','mint')

    begin('concentration','seed(0,1100*unit,0,1100*unit); credit(alice,6*unit,0);',
          bLp=1100*u,basis=1100*u,vCash=1100*u,aBase=6*u)
    step('above','mint(alice,5*unit+1,0)','weight')
    # Exactly 500 / 1600 = 5/16. Midpoint weight is 250 / 1350.
    gap = (250*u//1350 - u//8)*8
    square = (gap*gap+u-1)//u
    fee = (square+9)//10
    step('equal','mint(alice,5*unit,0)','mint',aBase=u,vBase=5*u,aLp=500*(u-fee),basis=1600*u,events=1)
    control('equal-weight','wPost > cap and wPost > curW','wPost >= cap and wPost > curW','equal','result','weight')

    begin('dust','credit(alice,1,1); seed(0,unit,0,1000*unit);',
          aBase=1,aCash=1,bLp=u,basis=u,vCash=1000*u)
    step('zeroShares','mint(alice,1,1)','zeroMint')
    control('two-leg-unwind','        Accounts.addBalance(accounts, depositor, Types.QUOTE_TOKEN, quoteAmount);',
            '        ();','zeroShares','aCash',0)

    # Construct a zero-NAV balance sheet directly. This checks ordering only.
    begin('zeroNav','credit(alice,unit,10*unit); seed(0,1000*unit,0,1000*unit); '
          'insuranceShareSupply := unit; insuranceOwedUsd := 1000*unit;',
          aBase=u,aCash=10*u,bLp=1000*u,basis=1000*u,vCash=1000*u,arrears=1000*u)
    step('burn','burn(bo,unit)','zeroBasket')
    step('start','staged(depositLp(btc,unit,10*unit))','stage1',aCashHold=10*u,aBaseHold=u,pending=1,waits=1,arms=1)
    act('clock += second; stampReleaseRef(btc,clock,clock);')
    step('refusal','tick()','tick',pending=0,recent=1,latest=1,waits=0,aCashHold=0,aBaseHold=0,
         outcome='zeroNav',aCash=0,aBase=0,vBase=u,vCash=1010*u)

    # The real loan book moves physical wallet cash out of the vault.
    for paid in (True,False):
        begin('payment' if paid else 'loss',
              'seed(100*unit,900*unit,0,1000*unit); credit(borrower,0,500*unit);',
              aLp=100*u,bLp=900*u,basis=1000*u,vCash=1000*u,borrower=500*u)
        step('cap','loan(500*unit+1)','borrowCap')
        step('loan','loan(200*unit)','lent',borrower=700*u,vCash=800*u,lent=200*u)
        step('secondCap','loan(200*unit+1)','borrowCap')
        step('tooMuch','burn(alice,80*unit+1)','illiquid')
        step('all','burn(alice,80*unit)','burn',aCash=7968*u//100,vCash=72032*u//100,
             aLp=20*u,basis=920*u,aLock=20*u,totalLock=20*u,events=1)
        step('again','burn(alice,1)','illiquid')
        if paid:
            h, s, n, k, r = 82032*u//100, 920*u, 92032*u//100, 20*u, 100*u
            scale = SCALE*s*(h-r)*r//(h*s*2*r-k*r*n)
            step('partial','shrink(100*unit,true)','paid',vCash=h,lent=100*u,borrower=600*u,
                 aLock=(scale*k+SCALE-1)//SCALE,totalLock=scale*k//SCALE,scale=scale)
            step('full','shrink(100*unit,true)','paid',vCash=n,lent=0,borrower=500*u,
                 aLock=0,totalLock=0,scale=SCALE)
            step('exit','burn(alice,20*unit)','burn',aLp=0,aCash=7968*u//100+n*20*996//(920*1000),
                 vCash=n-n*20*996//(920*1000),basis=900*u,events=2)
            control('double-count-cash','sum;\n  };\n  let VAULT_LOCK_TOKENS',
                    'sum * 2;\n  };\n  let VAULT_LOCK_TOKENS','loan','lent',400*u)
            control('cap-bypass','if (not VaultLock.withinCap(', 'if (false and not VaultLock.withinCap(',
                    'tooMuch','result','burn')
            control('write-lock','vaultLockWrite(owner, VaultLock.lockAfterExit', 'vaultLockWrite(owner, 0 * VaultLock.lockAfterExit',
                    'all','aLock',0)
            control('snapshot','    vaultLockSnapshotNow();','    ();','partial','aLock',20*u)
        else:
            step('partial','shrink(100*unit,false)','loss',lent=100*u)
            step('againAfterLoss','burn(alice,unit)','illiquid')
            step('total','shrink(100*unit,false)','loss',lent=0,aLock=0,totalLock=0)
            scale = SCALE*920*(72032-10000)*100//(72032*920*200-20*100*82032)
            control('uncovered-loss','SafeMath.subOrZero(vaultLockRepaidUsd(), writtenOffUsd)',
                    'vaultLockRepaidUsd()','partial','scale',scale)

    begin('marks','seed(0,1000*unit,unit,900*unit); credit(alice,0,100*unit); credit(borrower,0,500*unit);',
          bLp=1000*u,vBase=u,vCash=900*u,basis=1000*u,aCash=100*u,borrower=500*u)
    act('mark("BTC",100*unit,60*second+1);')
    step('stale','mint(alice,0,100*unit)','stale')
    act('Map.add(pendingPriceJumps,Text.compare,"BTC",{proposedPrice=200*unit; firstSeenNs=clock});')
    step('pended','mint(alice,0,100*unit)','pended')
    act('Map.remove(pendingPriceJumps,Text.compare,"BTC");')
    step('noLoans','burn(bo,100*unit)','burn',bLp=900*u,basis=900*u,bBase=996*u//10000,
         vBase=u-996*u//10000,bCash=8964*u//100,vCash=900*u-8964*u//100,events=1)
    step('loan','loan(100*unit)','lent',borrower=600*u,vCash=800*u-8964*u//100,lent=100*u)
    step('withLoan','burn(bo,100*unit)','stale')
    act('mark("BTC",100*unit,60*second);')
    step('fresh','mint(alice,0,100*unit)','weight')
    control('stale-boundary','now - p.refPriceUpdatedNs > LP_DEPOSIT_MAX_REF_AGE_NS',
            'now - p.refPriceUpdatedNs >= LP_DEPOSIT_MAX_REF_AGE_NS','fresh','result','stale')
    control('stale-exit','if (vv.totalQuoteValue == holdingsUsd) { return null };',
            'if (true) { return null };','withLoan','result','burn')

    begin('stage','credit(alice,5*unit,500*unit);',aBase=5*u,aCash=500*u)
    step('start','staged(depositLp(btc,5*unit,500*unit))','stage1',aCashHold=500*u,aBaseHold=5*u,
         pending=1,waits=1,arms=1)
    step('repeat','staged(depositLp(btc,1,1))','duplicate')
    step('tooEarly','cancel(1)','wait')
    act('clock += 3*second; stampReleaseRef(btc,start,clock);')
    step('oldDispatch','tick()','tick')
    act('Map.add(_fetchInFlight,Text.compare,btc,clock);')
    step('guard','cancel(1)','flight')
    act('Map.remove(_fetchInFlight,Text.compare,btc); stampReleaseRef(btc,clock,clock); '
        'Map.add(pendingPriceJumps,Text.compare,"BTC",{proposedPrice=300*unit; firstSeenNs=clock});')
    step('pending','tick()','tick',waits=0)
    act('Map.remove(pendingPriceJumps,Text.compare,"BTC");')
    step('mint','tick()','tick',pending=0,recent=1,latest=1,aCashHold=0,aBaseHold=0,aCash=0,aBase=0,
         vBase=5*u,vCash=500*u,aLp=1000*u,basis=1000*u,events=1,outcome='mint'+str(1000*u))
    step('again','tick()','tick')
    act('credit(alice,0,10*unit);')
    step('otherMarket','staged(depositLp(eth,0,10*unit))','stage2',pending=1,aCash=10*u,
         aCashHold=10*u,waits=2,arms=2)
    step('withdraw','staged(withdrawLp(1000*unit))','stage3',pending=2,aLpHold=1000*u,waits=3)
    step('held','burn(alice,unit)','lpHeld')
    step('duplicate','staged(withdrawLp(1))','duplicate')
    act('clock += second; stampReleaseRef(eth,clock,clock);')
    step('heldMark','tick()','tick',waits=2)
    act('clock += 2*second; msg := {caller=bo};')
    step('foreign','cancel(2)','foreign',pending=0,waits=0,recent=0,latest=0,outcome='-')
    act('msg := {caller=alice};')
    step('cancel','cancel(2)','cancel',pending=1,waits=1,recent=2,latest=2,aCashHold=0,outcome='cancelled')
    act('stampReleaseRef(btc,clock,clock);')
    step('exit','tick()','tick',pending=0,waits=0,recent=3,latest=3,aLpHold=0,aLp=0,basis=0,vBase=0,vCash=0,
         aBase=498*u//100,aCash=508*u,tCash=2*u,tBase=2*u//100,events=2,outcome='burn498000000/49800000000')
    control('reservation','if (baseAmount > 0) { addReserved(msg.caller, pool.baseToken, baseAmount) };',
            '();','start','aBaseHold',0)
    control('dispatch','releaseRefOf(m).dispatchNs <= r.ts','releaseRefOf(m).dispatchNs < r.ts',
            'oldDispatch','pending',0)
    control('inflight','if (fetchInFlightSince(m, r.ts, now))','if (false)','guard','result','cancel')
    control('price-pend','if (stagedLpPended(r, vv) == null)','if (true)','pending','events',1)
    control('cancel-owner','if (not Principal.equal(r.owner, msg.caller))','if (false)',
            'foreign','aCashHold',0)
    control('lp-reservation','if (reservedLp > 0 and have < reservedLp + lpAmount)',
            'if (false)','held','result','burn')

    begin('expiry','credit(alice,0,1000*unit); sealing := true;',aCash=1000*u)
    step('sealed','staged(depositLp(btc,0,1000*unit))','sealed')
    act('sealing := false;')
    step('new','staged(depositLp(btc,0,1000*unit))','stage1',pending=1,waits=1,arms=1,aCashHold=1000*u)
    act('Map.clear(_geptorDeadline); clock += 15*second-1;')
    step('early','tick()','tick',arms=0)
    act('clock += 1;')
    step('rearm','tick()','tick',arms=1)
    act('clock := start+300*second; stampReleaseRef(btc,clock,clock);')
    step('freshAtExpiry','tick()','tick',pending=0,waits=0,recent=1,latest=1,outcome='expired',aCashHold=0)
    control('rearm','now - t < STAGED_LP_REARM_NS','now - t <= STAGED_LP_REARM_NS','rearm','arms',0)
    control('expiry','if (now >= r.expiresAt) {\n        let ttlSec','if (now > r.expiresAt) {\n        let ttlSec',
            'freshAtExpiry','outcome','mint'+str(1000*u))
    begin('history','seed(1000*unit,0,0,1000*unit); sealing := true;',
          aLp=1000*u,vCash=1000*u,basis=1000*u)
    act('var i = 1; while (i <= 10) { let r = staged(withdrawLp(unit)); '
        'assert r == "stage"#Nat.toText(i); clock += 3*second; assert cancel(i) == "cancel"; i += 1 };')
    step('latest','"snapshot"','snapshot',latest=10,outcome='cancelled',recent=8)
    act('let recent = getMyStagedLpRequests().recent; var j = 0; while (j < recent.size()) { '
        'assert recent[j].id == 10-j; j += 1 };')
    control('history-count','LP_OUTCOMES_KEEP   : Nat = 8','LP_OUTCOMES_KEEP   : Nat = 7',
            'latest','recent',7)

    # In a second pass the first account is emptied. The impaired loan
    # then becomes the 5,000th nonempty entry in the same 5,001-row map.
    begin('scan', """
      seed(100*unit,900*unit,0,1000*unit);
      credit(borrower,0,1);
      var i = 2;
      while (i <= 5001) {
        let p = poolPrincipalOf(i);
        Map.add(marginPools,Nat.compare,i,{id=i;owner=p;mode=#isolated;name="limit";createdAt=clock});
        ignore MarginEngine.open(marginAccounts,p,clock);
        credit(p,0,if (i == 5001) 500*unit else 1);
        i += 1
      };
      let last = poolPrincipalOf(5001);
      switch (BorrowEngine.borrow(loans,marginAccounts,accounts,reservedBalance,vault,last,usd,200*unit,clock,marginPriceLookup)) {
        case (#ok(_)) {}; case (#err(_)) Debug.todo()
      };
      // Synthetic loss, no liquidation claim. The account now has debt and no collateral.
      assert Accounts.subtractBalance(accounts,last,usd,700*unit);
      credit(insurancePrincipal(),0,30*unit);
      refreshVaultImpairment(false);
      """,aLp=100*u,bLp=900*u,basis=1000*u,vCash=800*u,lent=200*u,borrower=1,insurance=30*u)
    step('outside','"snapshot"','snapshot')
    act('assert Accounts.subtractBalance(accounts,borrower,usd,1); refreshVaultImpairment(false);')
    step('inside','"snapshot"','snapshot',reserve=170*u,borrower=0,grossLoss=200*u,impairedPools=1)
    control('one-more-pool','scanned >= HEAT_MAX_POOLS','scanned > HEAT_MAX_POOLS','outside','reserve',170*u)
    return finish(groups,expected,controls)


def finish(groups, expected, controls):
    body = '\n'.join(f'if (groupName == "{g}") {{\n'+'\n'.join(lines)+'\n};' for g,lines in groups.items())
    calls = '\n'.join(f'suite("{g}");' for g in groups)
    return body,calls,expected,controls
