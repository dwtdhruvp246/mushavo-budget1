'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

module.exports = async function checkCashRetries(request, workspace, payment) {
  const date = '2024-02-29';
  for (const [name, currency] of [['Fixture wallet', 'USD'], ['Fixture bank', 'ZAR']]) {
    await request('/rest/v1/accounts', {method:'POST', body:{
      workspace_id:workspace, name, currency, kind:'Bank', opening:0, balance_date:date
    }});
  }
  const accounts = await request('/rest/v1/accounts?select=id,currency&workspace_id=eq.' + workspace);
  const wallet = accounts.find(account => account.currency === 'USD').id;
  const bank = accounts.find(account => account.currency === 'ZAR').id;
  const deposit = {p_request_id:randomUUID(),p_account:wallet,p_kind:'Cash In',p_amount:80,
    p_date:date,p_label:'Fixture deposit',p_payment:null,p_target:null,p_received:null};
  const send = entry => request('/rest/v1/rpc/cash_entry_once', {method:'POST',body:entry});
  const rows = () => request('/rest/v1/movements?select=id,amount,currency,reversal,transfer_id,payment_id&workspace_id=eq.' + workspace);

  await Promise.all([send(deposit), send(deposit)]);
  await send({...deposit,p_amount:'80.00'});
  await assert.rejects(send({...deposit,p_amount:81}), /400 P0001/);
  assert.equal((await rows()).length, 1);

  const transfer = {...deposit,p_request_id:randomUUID(),p_kind:'Transfer',p_amount:10,
    p_label:'Fixture transfer',p_target:bank,p_received:170};
  await Promise.all([send(transfer), send(transfer)]);
  await send(transfer);
  const entries = await rows();
  const legs = entries.filter(row => row.transfer_id);
  assert.equal(entries.length, 3);
  assert.equal(legs.length, 2);
  assert.equal(legs[0].transfer_id, legs[1].transfer_id);
  assert.deepEqual(legs.map(row => [row.currency, Number(row.amount)]).sort(), [['USD',-10],['ZAR',170]]);
  await request('/rest/v1/rpc/reverse_cash', {method:'POST',body:{p_id:legs[0].id,p_reason:'Fixture reversal'}});
  await send(transfer);
  const reversed = await rows();
  assert.equal(reversed.length, 3);
  assert.equal(reversed.filter(row => row.reversal === 'Fixture reversal').length, 2);

  const linked = {...deposit,p_request_id:randomUUID(),p_kind:'Cash Out',p_amount:null,
    p_date:null,p_label:'Fixture payment',p_payment:payment};
  await Promise.all([send(linked), send(linked)]);
  assert.deepEqual((await rows()).filter(row => row.payment_id === payment).map(row => Number(row.amount)), [-12.34]);

  const retry = {...transfer,p_request_id:randomUUID(),p_received:0};
  await assert.rejects(send(retry), /400 P0001/);
  await send({...retry,p_received:170});
  assert.equal((await rows()).length, 6);
  console.log('Simultaneous and repeated cash entries, atomic cross-currency transfer, linked cash out and reversal passed.');
  return deposit;
};
