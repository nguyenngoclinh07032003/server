import { randomBytes } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { TestDatabase } from '../testing/database.js';
import { createApp } from '../src/app.js';
import { createAuthService } from '../src/modules/auth/auth.service.js';
import { createUserRepository } from '../src/modules/users/user.repository.js';
import { hashPassword, verifyPassword } from '../src/shared/utils/password.js';
import { createSessionService } from '../src/modules/auth/session.service.js';

const suffix = randomBytes(6).toString('hex');
const input={username:'signup_' + suffix,email:'signup_' + suffix + '@example.test',password:'SamplePass123!',confirm_password:'SamplePass123!',full_name:'Test Customer',phone:'0900000001',address:'Địa chỉ signup fixture, Hà Nội'};
// Khởi chạy API ở cổng ngẫu nhiên để test và luôn đóng server sau khi kết thúc.
// Rate limit có test riêng; dùng sessionService giả để không mở Redis toàn cục làm tiến trình test không thoát.
async function withApi(service, run) {
 const sessionService={allowSignup:async()=>{}};
 const server=createApp({authService:service,sessionService}).listen(0,'127.0.0.1');await once(server,'listening');
 const post=body=>fetch(`http://127.0.0.1:${server.address().port}/api/v1/auth/signup`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 try{await run(post);}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
test('password hash is salted and verifies without trimming the password',async()=>{
 const hash=await hashPassword(' Password123 ');
 assert.equal(await verifyPassword(' Password123 ',hash),true);
 assert.equal(await verifyPassword('Password123',hash),false);
 assert.equal(await verifyPassword('wrong','bad-format'),false);
 assert.notEqual(await hashPassword(' Password123 '),hash);
});
test('signup HTTP + PostgreSQL commit, unique conflict and rollback', {skip:!process.env.PG_TEST_DATABASE_URL},async()=>{
 const db=new TestDatabase({connectionString:process.env.PG_TEST_DATABASE_URL});await db.connect();
 const transaction=async work=>{await db.query('BEGIN');try{const result=await work(db);await db.query('COMMIT');return result;}catch(error){await db.query('ROLLBACK');throw error;}};
 const service=createAuthService({transaction});
 try{
  await withApi(service,async post=>{
   const response=await post({...input,username:' ' + input.username.toUpperCase() + ' ',email:' ' + input.email.toUpperCase() + ' '});
   assert.equal(response.status,201);const body=await response.json();
   assert.equal(body.data.account.username,input.username);assert.equal(body.data.account.role.role_code,'CUSTOMER');
   assert.ok(!JSON.stringify(body).includes('password_hash'));assert.ok(!JSON.stringify(body).includes(input.password));
   const {rows:[account]}=await db.query("SELECT password_hash FROM hrmss.user_account WHERE username=$1",[input.username]);
   assert.equal(await verifyPassword(input.password,account.password_hash),true);
   for(const data of [input,{...input,email:'other_' + suffix + '@example.test'},{...input,username:'other_' + suffix}]){
    const conflict=await post(data);assert.equal(conflict.status,409);assert.equal((await conflict.json()).code,'ACCOUNT_ALREADY_EXISTS');
   }
  });
  const broken=createAuthService({transaction,repository:client=>{
   const repo=createUserRepository(client);
   return {...repo,insertProfile:data=>repo.insertProfile({...data,full_name:'x'.repeat(201)})};
  }});
  await assert.rejects(broken.signup({...input,username:'rollback_' + suffix,email:'rollback_' + suffix + '@example.test'}));
  const {rows:[count]}=await db.query("SELECT count(*) FROM hrmss.user_account WHERE username=$1", ['rollback_' + suffix]);
  assert.equal(count.count,'0');
 }finally{
  await db.query("DELETE FROM hrmss.user_account WHERE username=ANY($1::text[])", [[input.username, 'rollback_' + suffix, 'other_' + suffix]]);await db.end();
 }
});
test('signup and register are rate limited per IP before hashing the password', async () => {
  const attempts = new Map();
  const sessions = { allowSignup: async hash => { attempts.set(hash, (attempts.get(hash) ?? 0) + 1); return attempts.get(hash) <= 10; } };
  const sessionService = createSessionService({ sessions, users: {}, permissions: {} });
  let signups = 0;
  const authService = { signup: async () => { signups++; return { account: { user_id: '1' } }; } };
  const server = createApp({ authService, sessionService }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const post = path => fetch(`http://127.0.0.1:${server.address().port}/api/v1/auth/${path}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  try {
    for (let i = 0; i < 10; i++) assert.equal((await post(i % 2 ? 'register' : 'signup')).status, 201);
    const limited = await post('signup');
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).code, 'SIGNUP_RATE_LIMIT');
    assert.equal((await post('register')).status, 429);
    assert.equal(signups, 10);
    assert.equal(attempts.size, 1);
    assert.ok(![...attempts.keys()][0].includes('127.0.0.1'));
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
