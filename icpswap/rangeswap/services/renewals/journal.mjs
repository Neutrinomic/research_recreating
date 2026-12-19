// Append-only owner records. Opening a missing file is never a reset.
import {openSync,closeSync,lstatSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {isDeepStrictEqual as same} from 'node:util';

const encode=value=>JSON.stringify(value,(_,v)=>typeof v==='bigint'?{$nat:String(v)}:v);
const decode=s=>JSON.parse(s,(_,v)=>v && typeof v==='object' && Object.hasOwn(v,'$nat')?BigInt(v.$nat):v);
const check=(ok,message)=>{if(!ok) throw Error(message);};

export function ownerJournal(path,scope,create) {
  check(isAbsolute(path),'Use an absolute private journal path');
  if(create) closeSync(openSync(path,'wx',0o600));
  const file=lstatSync(path);
  check(file.isFile() && file.nlink===1 && !(file.mode&0o077),'Use a private regular journal file');
  const db=new DatabaseSync(path,{allowExtension:false});
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;');
    if(create) {
      db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE events(seq INTEGER PRIMARY KEY, entry TEXT NOT NULL) STRICT;
        CREATE TRIGGER immutable_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT,'immutable'); END;
        CREATE TRIGGER immutable_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT,'immutable'); END;
      `);
      db.prepare('INSERT INTO events VALUES(0,?)').run(encode(scope));
      db.exec('COMMIT');
    }
    const selected=db.prepare('SELECT seq,entry FROM events ORDER BY seq');
    function read() {
      const rows=selected.all();
      check(rows[0]?.seq===0 && same(decode(rows[0].entry),scope),'Wrong wallet, network or original creation');
      const last=[null,null],events=[];
      for(let seq=1;seq<rows.length;seq++) {
        const row=rows[seq],event=decode(row.entry);
        const {asset,kind}=event;
        check(row.seq===seq && [0,1].includes(asset),'Broken owner journal');
        const prior=last[asset];
        if(kind==='intent') {
          check(!prior || ['paid','released','declined'].includes(prior.state),'Unresolved renewal');
          check(!prior || prior.state==='declined' || event.plan.id>prior.plan.id,'Reused renewal number');
          last[asset]={plan:event.plan,sentAt:event.at,state:'intent',block:null};
        } else if(kind==='result') {
          check(prior && prior.plan.id===event.id && !['paid','released','declined'].includes(prior.state),
            'Unexpected renewal outcome');
          last[asset]={...prior,state:event.state,block:event.block??null,reason:event.reason};
        } else check(kind==='action' || kind==='reply','Unknown wallet record');
        events.push(event);
      }
      return {events,last,version:events.length};
    }
    const insert=db.prepare('INSERT INTO events(seq,entry) VALUES(?,?)');
    function append(version,event) {
      db.exec('BEGIN IMMEDIATE');
      try {
        check(read().version===version,'Concurrent wallet decision. Inspect the journal.');
        insert.run(version+1,encode(event));
        const result=read();
        db.exec('COMMIT');
        return result;
      } catch(error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    read();
    return {read,append,close:()=>db.close()};
  } catch(error) {db.close();throw error;}
}
