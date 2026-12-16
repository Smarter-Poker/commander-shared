import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPersonalHomeHost, homeHostMenuItem } from '../src/lib/commander/tierConfig.js';

test('home host navigation never replaces PIN, unknown or commercial workspaces', () => {
  const account = { user_id:'owner' };
  assert.equal(isPersonalHomeHost(account,true,'home_game'),true);
  for (const type of ['club','charity','casino',null]) assert.equal(isPersonalHomeHost(account,true,type),false);
  for (const person of [{},{...account,pin_verified:true},{...account,auth_type:'pin'}])
    assert.equal(isPersonalHomeHost(person,true,'home_game'),false);
  assert.equal(isPersonalHomeHost(account,false,'home_game'),false);
});
test('host menu permits game tools and excludes commercial operations and unmapped routes',()=>{
  for (const path of ['dashboard','tournaments','tables','settings','waitlist/desk','tournament-controls'])
    assert.equal(homeHostMenuItem('/commander/'+path),true);
  for (const path of ['dealers','reports','staff','kiosk','unknown','schedule','floor','close-day','cashier'])
    assert.equal(homeHostMenuItem('/commander/'+path),false);
});
