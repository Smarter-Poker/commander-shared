import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPersonalHomeHost, homeHostMenuItem, canAccessRoute } from '../src/lib/commander/tierConfig.js';
import { canRoleAccessRoute } from '../src/lib/commander/roleAccess.js';

test('home host navigation never replaces PIN, unknown or commercial workspaces', () => {
  const account = { user_id:'owner' };
  assert.equal(isPersonalHomeHost(account,true,'home_game'),true);
  for (const type of ['club','charity','casino',null]) assert.equal(isPersonalHomeHost(account,true,type),false);
  for (const person of [{},{...account,pin_verified:true},{...account,auth_type:'pin'}])
    assert.equal(isPersonalHomeHost(person,true,'home_game'),false);
  assert.equal(isPersonalHomeHost(account,false,'home_game'),false);
});
test('host menu permits game tools and member import while excluding commercial operations and unmapped routes',()=>{
  for (const path of ['dashboard','tournaments','tables','settings','waitlist/desk','tournament-controls','members','member-import'])
    assert.equal(homeHostMenuItem('/commander/'+path),true,path);
  for (const path of ['dealers','reports','staff','kiosk','unknown','schedule','floor','close-day','cashier','switchover'])
    assert.equal(homeHostMenuItem('/commander/'+path),false,path);
});
test('member-import is open across every plan (home_game, charity, club, enterprise) and gated strictly to manager roles so non-managers receive PIN override',()=>{
  for (const tier of ['home_game','charity','club','enterprise']) {
    assert.equal(canAccessRoute(tier,'/commander/member-import'),true,tier);
    assert.equal(canAccessRoute(tier,'/commander/members'),true,tier);
  }
  for (const mgrRole of ['owner','manager','admin']) {
    assert.equal(canRoleAccessRoute(mgrRole,'/commander/member-import'),true,mgrRole);
  }
  for (const nonMgrRole of ['dualrate','floor','brush','cashier','dealer','security']) {
    assert.equal(canRoleAccessRoute(nonMgrRole,'/commander/member-import'),false,nonMgrRole);
  }
});
