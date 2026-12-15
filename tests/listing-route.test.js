const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const security = require('../lib/security');
const routeFile = path.resolve(__dirname, '../routes/marketplace.js');

function loadSellRoute() {
  const handlers = [], calls = [];
  const router = {};
  for (const method of ['get','post','use']) router[method] = (...args) => handlers.push([method,...args]);
  const multer = () => ({single: () => (_req,_res,next) => next()});
  multer.diskStorage = () => ({});
  const db = {query: async (sql, params) => {
    calls.push({sql, params});
    assert.match(sql, /INSERT INTO listings/);
    assert.equal(typeof params[2], 'string', 'description must never be NULL');
    return [{affectedRows: 1, insertId: 99}];
  }};
  const context = {module:{exports:{}}, __dirname:path.dirname(routeFile), process,
    console:{error(){}}, require(name) {
      if (name === 'express') return {Router:()=>router};
      if (name === 'multer') return multer;
      if (name === 'fs') return {mkdirSync(){}};
      if (name === '../config/db') return db;
      if (name === '../lib/security') return security;
      return require(name);
    }};
  vm.runInNewContext(fs.readFileSync(routeFile,'utf8'),context,{filename:routeFile});
  return {handler:handlers.find(([method,route])=>method==='post'&&route==='/sell').at(-1), calls};
}

for (const [tier, fee, expiry] of [
  ['none',0,"NULL)"],
  ['quick_boost',15,'DATE_ADD(NOW(), INTERVAL 12 HOUR)'],
  ['subject_pin',30,'DATE_ADD(NOW(), INTERVAL 3 DAY)']
]) {
  test(`${tier}: blank, omitted, whitespace and filled descriptions are saved as strings`, async () => {
    for (const description of [undefined, '', '   ', '  Barely used  ']) {
      const {handler,calls} = loadSellRoute();
      const result = {};
      const body = {name:'Calculus',price:'220',item_condition:'Like New',category:'Textbooks',boost_type:tier};
      if (description !== undefined) body.description = description;
      await handler({currentUser:{id:7},body}, {
        redirect(url){result.redirect=url;},
        status(n){result.status=n;return this;},
        send(message){result.message=message;},
        render(view){result.view=view;}
      });
      assert.equal(result.redirect,'/browse',JSON.stringify(result));
      assert.equal(calls.length,1);
      assert.equal(calls[0].params[2],(description||'').trim());
      assert.equal(calls[0].params[7],tier);
      assert.equal(calls[0].params[8],fee);
      assert.ok(calls[0].sql.includes(expiry));
    }
  });
}
