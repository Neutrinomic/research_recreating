// A journal is local to one controller, one network and one original
// creation. Each row contains an encrypted exact single-item ACK request.
// SQLite sees transaction IDs, order and length, never the clear payload.
import {DatabaseSync} from 'node:sqlite';
import {openSync,closeSync,lstatSync,realpathSync} from 'node:fs';
import {dirname,isAbsolute} from 'node:path';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';

const need=(ok,message)=>{if(!ok) throw Error(message)};
function privateFile(path,create) {
  need(isAbsolute(path) && realpathSync(dirname(path))===dirname(path),'Use a canonical absolute journal directory');
  const secure=s=>s.uid===process.getuid() && !(s.mode&0o077);
  const dir=lstatSync(dirname(path));
  need(dir.isDirectory() && secure(dir),'Use a private journal directory');
  if(create) closeSync(openSync(path,'wx',0o600));
  const file=lstatSync(path);
  need(file.isFile() && file.nlink===1 && secure(file),'Use a private regular journal file');
}

export function openJournal({path,create,key,scope}) {
  need(key instanceof Uint8Array && key.byteLength===32,'Provide the 32-byte archive key');
  const secret=Buffer.from(key);
  const domain='rangeswap/transactions/v1/'+JSON.stringify(scope)+'/';
  function seal(id,bytes) {
    const nonce=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',secret,nonce);
    cipher.setAAD(Buffer.from(domain+id));
    return Buffer.concat([nonce,cipher.update(bytes),cipher.final(),cipher.getAuthTag()]);
  }
  function unseal(id,input) {
    try {
      need(input.byteLength>28,'Missing record');
      const d=createDecipheriv('aes-256-gcm',secret,input.subarray(0,12));
      d.setAAD(Buffer.from(domain+id));
      d.setAuthTag(input.subarray(-16));
      return Buffer.concat([d.update(input.subarray(12,-16)),d.final()]);
    } catch {throw Error('Archive authentication failed. Verify the journal, original identity and key.')}
  }
  privateFile(path,create);
  const db=new DatabaseSync(path,{allowExtension:false});
  function close(){secret.fill(0); db.close();}
  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result=fn();
      db.exec('COMMIT');
      return result;
    } catch(error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;');
    need(db.prepare('PRAGMA journal_mode=DELETE').get().journal_mode==='delete','Missing durable SQLite journal');
    if(create) atomic(()=>{
      db.exec('CREATE TABLE checkpoint(id INTEGER PRIMARY KEY CHECK(id=1), data BLOB NOT NULL) STRICT;'+
        'CREATE TABLE records(sequence INTEGER PRIMARY KEY, tx INTEGER NOT NULL UNIQUE, data BLOB NOT NULL) STRICT;'+
        "CREATE TRIGGER immutable_update BEFORE UPDATE ON records BEGIN SELECT RAISE(ABORT,'immutable'); END;"+
        "CREATE TRIGGER immutable_delete BEFORE DELETE ON records BEGIN SELECT RAISE(ABORT,'immutable'); END;");
      db.prepare('INSERT INTO checkpoint VALUES(1,?)').run(seal('cursor',Buffer.alloc(8)));
    });
    const statement=sql=>db.prepare(sql);
    const latest=statement('SELECT data FROM checkpoint WHERE id=1');
    const advance=statement('UPDATE checkpoint SET data=? WHERE id=1');
    const insert=statement('INSERT INTO records VALUES (?,?,?)');
    const fetch=statement('SELECT * FROM records WHERE sequence=?');
    const search=statement('SELECT * FROM records WHERE tx=?');
    const tail=statement('SELECT coalesce(max(sequence),0) AS n FROM records');
    const status=()=>{
      const b=unseal('cursor',latest.get()?.data);
      need(b.length===8,'Invalid checkpoint length');
      const saved=b.readUInt32BE(),confirmed=b.readUInt32BE(4);
      need(confirmed<=saved && saved-confirmed<=100 && tail.get().n===saved,'Inconsistent archive checkpoint');
      return {saved,confirmed};
    };
    const inspect=(query,id)=>{
      const row=query.get(id);
      if(!row) return null;
      const {sequence,tx}=row;
      return {sequence,tx,bytes:unseal(sequence+'/'+tx,row.data)};
    };
    const bySequence=id=>inspect(fetch,id);
    const byTransaction=id=>inspect(search,id);
    function saveCursor(saved,confirmed) {
      const b=Buffer.alloc(8);
      b.writeUInt32BE(saved);
      b.writeUInt32BE(confirmed,4);
      need(advance.run(seal('cursor',b)).changes===1,'Archive checkpoint missing');
    }
    function current(base) {
      const {saved,confirmed}=status();
      need(base.saved===saved && base.confirmed===confirmed,'Archive changed. Read the next page again.');
    }

    // One writer transaction includes every new entry, conflict checks
    // and the saved cursor. Never hold the writer lock over a remote call.
    function store(base,items) {
      return atomic(()=>{
        current(base);
        let seq=base.confirmed;
        for(const {sequence,tx,bytes} of items) {
          need(sequence===++seq,'Nonconsecutive archive page');
          if(sequence<=base.saved) {
            const old=bySequence(sequence);
            need(old && old.tx===tx && old.bytes.equals(bytes),'Conflicting saved record');
          } else {
            need(!search.get(tx),'Duplicate transaction identity');
            insert.run(sequence,tx,seal(sequence+'/'+tx,bytes));
          }
        }
        need(seq>=base.saved && seq-base.confirmed<=100,'Incomplete archive retry');
        if(seq>base.saved) saveCursor(seq,base.confirmed);
        return status();
      });
    }
    function confirm(base) {
      return atomic(()=>{
        current(base);
        need(base.saved>base.confirmed,'No acknowledgment outstanding');
        saveCursor(base.saved,base.saved);
        return status();
      });
    }
    atomic(()=>{
      const {saved,confirmed}=status();
      need(statement('SELECT count(*) AS n FROM records').get().n===saved,'Incomplete saved archive');
      if(confirmed) need(bySequence(confirmed),'Missing confirmed boundary');
      for(let i=confirmed+1;i<=saved;i++) need(bySequence(i),'Missing saved record');
    });
    return {close,status,bySequence,byTransaction,store,confirm};
  } catch(error){close();throw error;}
}
