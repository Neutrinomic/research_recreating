// Display exactly the strict support and inclusive participation rules in
// council/ballot.rs. Never round a percentage to decide whether it passes.
const DAY=86_400n;
export const utc=seconds=>new Date(Number(seconds)*1000).toISOString();
const critical=proposal=>proposal.action.tag!=='Motion';

export function thresholds(p) {
  const important=critical(p);
  const cast=p.yes+p.no;
  const share=important?67n:50n;
  const quorum=important?20n:3n;
  return [
    [100n*p.yes>share*cast,'more than '+share+'% of votes cast'],
    [100n*p.yes>=quorum*p.total,'at least '+quorum+'% of eligible voting power'],
    ...(important?[[p.supporters>=2n,'two distinct Yes owners and two distinct signers (lower count '+p.supporters+')']]:[]),
  ];
}

export function timeline(p,now) {
  if(p.status==='Building') return 'Preparing ballots '+p.cursor+' / '+p.high+'. Use publish '+p.id+' to continue.';
  if(p.status==='Open') return now<p.deadline
    ? 'Voting until '+utc(p.deadline)+'. A change in the lead or in whether the proposal passes can extend voting.'
    : 'Voting ended. Use close '+p.id+' to record the result.';
  if(p.status==='Adopted' && critical(p)) {
    const start=p.decided+DAY, end=p.decided+8n*DAY;
    if(now<start) return 'Execution opens '+utc(start)+' and closes '+utc(end)+'.';
    if(now>=end) return 'Execution window closed. Check any existing operation for a receipt.';
    return 'Execution window open until '+utc(end)+'. Use execute '+p.id+' to start or check the operation.';
  }
  return '';
}

export function ballotNote(p,b,now=0n,rewardEnd=0n) {
  if(p.status==='Building' || p.status==='Cancelled') return 'No published ballots.';
  if(!b) return 'No eligible voting power for this neuron when the roll was frozen.';
  if(b.vote) return (b.vote===1?'Yes':'No')+(b.copied?' copied from neuron '+b.follow:' recorded')+'. This ballot is final.';
  if(p.status!=='Open' || now>=p.deadline) {
    if(rewardEnd>now) return 'Uncast. Voting can still earn rewards. The decision is final.';
    return 'Uncast when voting closed.';
  }
  if(!critical(p)&&b.follow) return 'Uncast. A direct vote by neuron '+b.follow+' can fill this ballot first.';
  return 'Uncast.';
}
