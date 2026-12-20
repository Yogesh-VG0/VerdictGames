import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {publicationTransitionEventSchema} from './publication-transition-journal.mjs';
import {permitsHandoff, visibilityPermitsServing} from '../database/withdrawal-ledger.mjs';

test('only the live deployment proof enables overlap and withdrawal closes both immediately', async t=>{
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  const pair={previous:'a'.repeat(64),next:'b'.repeat(64),pages:500000};
  const candidate={from:1000,until:4000,predecessorPages:pair.pages,
    active:{generation:pair.previous,workerVersion:'w1'},
    successor:{generation:pair.next,workerVersion:'w2',epoch:4}};
  const db={prepare:text=>({bind:(...args)=>({first:()=>sql.prepare(text).get(...args)})})};
  sql.exec(publicationTransitionEventSchema+';'+`
    CREATE TABLE visibility_epoch(slot INTEGER PRIMARY KEY,active_generation TEXT,epoch INTEGER);
    CREATE TABLE visibility_certificate(generation TEXT PRIMARY KEY,manifest_sha256 TEXT,epoch INTEGER);
    CREATE TABLE visibility_command(source_revision INTEGER);
    CREATE TABLE source_mutation_barrier(outcome TEXT);
    CREATE TABLE hosted_publication_candidate(slot INTEGER PRIMARY KEY,body TEXT,candidate_sha256 TEXT);
    CREATE TABLE hosted_publication_transition(predecessor TEXT PRIMARY KEY,target TEXT,candidate_sha256 TEXT,claim_utc TEXT,accepted_utc TEXT);
    INSERT INTO hosted_publication_transition VALUES('w1','w2','id','time',NULL);
    INSERT INTO hosted_publication_transition_event VALUES('w1','time','w2','id','promotion-intent','time',NULL);
    INSERT INTO hosted_publication_transition_event VALUES('w1','time','w2','id','activation-intent','time',NULL);
  `);
  sql.prepare('INSERT INTO visibility_epoch VALUES(1,?,4)').run(pair.previous);
  sql.prepare('INSERT INTO visibility_certificate VALUES(?,?,4)').run(pair.previous,pair.previous);
  sql.prepare('INSERT INTO hosted_publication_candidate VALUES(1,?,?)').run(JSON.stringify(candidate),'id');
  const check=(now=2000)=>permitsHandoff(db,pair.next,pair,now);
  const incumbent=()=>visibilityPermitsServing(db,pair.previous,pair.previous);
  assert.equal(await incumbent(),true);
  assert.equal(await check(),false);
  sql.prepare("UPDATE hosted_publication_transition_event SET proof=? WHERE event='promotion-intent'").run(JSON.stringify({gatewayApproval:'c'.repeat(64)}));
  assert.equal(await check(),true);
  assert.equal(await check(999),false);
  assert.equal(await check(4000),false);
  assert.equal(await incumbent(),true);
  for(const change of ["UPDATE hosted_publication_transition SET accepted_utc='done'",
    "UPDATE hosted_publication_candidate SET candidate_sha256='other'",
    "UPDATE visibility_certificate SET manifest_sha256='suspended'",
    "DELETE FROM hosted_publication_transition_event WHERE event='activation-intent'",
    "INSERT INTO hosted_publication_transition_event VALUES('w1','time','w2','id','rollback-intent','time',NULL)",
    "INSERT INTO source_mutation_barrier VALUES(NULL)", "INSERT INTO visibility_command VALUES(NULL)"]){
    sql.exec('BEGIN;'+change);
    assert.equal(await check(),false,change);
    sql.exec('ROLLBACK');
  }
  sql.exec('UPDATE visibility_epoch SET epoch=5');
  assert.equal(await incumbent(),false);
  assert.equal(await check(),false);
});
