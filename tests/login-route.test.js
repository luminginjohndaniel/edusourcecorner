const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const security = require('../lib/security');
const routeFile = path.resolve(__dirname, '../routes/marketplace.js');

function loadRoutes(user) {
  const calls = [], handlers = [], writes = [];
  const router = {};
  for(const method of ['get','post','use']) router[method] = (...args) => handlers.push([method,...args]);
  const multer = () => ({single: () => (_req,_res,next) => next()});
  multer.diskStorage = () => ({});
  const db = {query:async (sql, params) => {
    calls.push({sql,params});
    if(/^SELECT \* FROM users WHERE LOWER/.test(sql)) return [[user].filter(Boolean)];
    writes.push(sql); throw new Error('Unexpected database write');
  }};
  const context = { module:{exports:{}}, __dirname:path.dirname(routeFile), process,
    console:{error(){}}, require(name){
      if(name==='express') return {Router:()=>router};
      if(name==='multer') return multer;
      if(name==='fs') return {mkdirSync(){}};
      if(name==='../config/db') return db;
      if(name==='../lib/security') return security;
      return require(name);
    }};
  vm.runInNewContext(fs.readFileSync(routeFile,'utf8'),context,{filename:routeFile});
  return {handlers,calls,writes};
}
async function login(user, password) {
  const {handlers,calls,writes}=loadRoutes(user);
  const handler=handlers.find(([method,route])=>method==='post' && route==='/login').at(-1);
  const result={};
  const res={status(n){result.status=n;return this;},render(view,data){result.view=view;result.data=data;return this;},setSessionUser(id){result.sessionId=id;},redirect(url){result.redirect=url;}};
  await handler({body:{identifier:'testuser',password}},res);
  return {result,calls,writes};
}
test('actual login route rejects missing hashes without writing to database',async()=>{
  const {result,writes}=await login({id:42001,password_hash:null},'any-password');
  assert.equal(result.status,401); assert.equal(result.sessionId,undefined); assert.equal(writes.length,0);
});
test('actual login route authenticates only correct password',async()=>{
  const user={id:42001,password_hash:security.hashPassword('correct-password')};
  const ok=await login(user,'correct-password');
  assert.equal(ok.result.sessionId,42001);assert.equal(ok.result.redirect,'/me');
  const wrong=await login(user,'wrong');assert.equal(wrong.result.status,401);assert.equal(wrong.result.sessionId,undefined);
  const unknown=await login(null,'wrong');assert.equal(unknown.result.data.errorMessage,wrong.result.data.errorMessage);
});
test('admin middleware is registered before every admin GET and POST',()=>{
  const {handlers}=loadRoutes(null);
  const index=handlers.findIndex(([method,route,fn])=>method==='use' && route==='/admin' && fn===security.requireAdmin);
  assert.ok(index>=0);
  const adminRoutes=handlers.map(([method,route],i)=>({method,route,i})).filter(x=>typeof x.route==='string' && x.route.startsWith('/admin') && ['get','post'].includes(x.method));
  assert.ok(adminRoutes.length>=7);
  assert.ok(adminRoutes.every(r=>r.i>index));
});
