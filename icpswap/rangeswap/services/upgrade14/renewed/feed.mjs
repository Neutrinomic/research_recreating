import assert from 'node:assert/strict';

const limit=32, maxId=(1n<<64n)-1n;
const lane=status=>status.route===7 ? (status.zero_for_one ? 1 : 2) : 0;

// Ordinary IDs may skip numbers. Each renewal direction starts at 1 and
// advances by exactly one, independent of the other two request sequences.
function heads(ordinary,renewals) {
  const high=[0n,0n,0n];
  for(const [rows,renewal] of [[ordinary,false],[renewals,true]]) {
    assert.ok(Array.isArray(rows),'owner activity inventory');
    let prior=0;
    for(const {transaction,operation:{status}} of rows) {
      assert.ok(Number.isInteger(transaction) && transaction>prior && transaction<=0xffffffff,
        'owner activity slot order');
      prior=transaction;
      const {id,route,zero_for_one,settled}=status;
      assert.ok(Number.isInteger(route) && route>=0 && route<=7 &&
        (route===7)===renewal,'owner activity route');
      assert.equal(typeof zero_for_one,'boolean','owner activity direction');
      assert.ok(settled===true || (settled===false && route===5),'owner activity unsettled');
      const i=lane(status);
      assert.ok(typeof id==='bigint' && id<=maxId && (i ? id===high[i]+1n : id>high[i]),
        'owner activity request sequence');
      high[i]=id;
    }
  }
  return high;
}

// Compare both C14 projections against the independent C13 inventory.
// Consume the two lists from the end without mutating either one. Only the
// rows examined count toward the page limit, even on an empty pending page.
export async function ownerFeed(read,identity,ordinary,renewals,same) {
  const high=heads(ordinary,renewals);
  let a=ordinary.length,b=renewals.length,through=[];
  do {
    const batch=[];
    while(batch.length<limit && (a || b)) {
      const left=ordinary[a-1],right=renewals[b-1];
      assert.notEqual(left?.transaction,right?.transaction,'duplicate owner activity slot');
      if(!b || (a && left.transaction>right.transaction)) {
        batch.push(ordinary[--a]);
        high[0]=a ? ordinary[a-1].operation.status.id : 0n;
      } else {
        batch.push(renewals[--b]);
        high[lane(right.operation.status)]--;
      }
    }
    const next=a || b ? [...high] : [];
    for(const pending of [false,true]) {
      const reply=await read('owner_activity',[...through],limit,pending);
      assert.deepEqual(reply?.some?.next,next,'owner activity cursor');
      const rows=pending ? batch.filter(r=>!r.operation.status.settled) : batch;
      same(reply,{some:{...identity,pending_funding:0,examined:batch.length,next,rows}},
        pending ? 'owner activity pending' : 'owner activity');
    }
    through=next;
  } while(a || b);
}
