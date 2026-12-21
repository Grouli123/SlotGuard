import test from "node:test";
import assert from "node:assert/strict";
import { defaultChoice, visitQuote } from "../src/visitQuote.ts";

const bonus = { kind: "referrer_bonus", percent: 15 };
const b = { status: "confirmed", courseSessions: 1, service: {price:"2000.00"},
  discount: {options:[{kind:"first_visit",percent:10},bonus],referrerBonuses:2} };

test("one bonus for a repeat booking, even before confirmation",()=>{
  for (const status of ["pending_confirmation","confirmed"]) {
    const row={...b,status};
    assert.equal(defaultChoice(row),"referrer_bonus");
    assert.deepEqual(visitQuote(row),{base:2000,percent:15,saving:300,due:1700});
    assert.equal(visitQuote(row,"").due,2000);
    assert.equal(row.discount.referrerBonuses,2);
  }
});
test("no discount for a cancelled or completed visit or a missing option",()=>{
  for (const change of [{status:"cancelled"},{visitedAt:"2026-12-21"},{discount:{options:[],referrerBonuses:1}}])
    assert.equal(defaultChoice({...b,...change}),"");
});
test("no stacking with course or another discount",()=>{
  assert.equal(visitQuote({...b,courseSessions:5,coursePrice:"9000"}).due,9000);
  const c={...b,discount:{...b.discount,courseAvailable:true}};
  assert.equal(visitQuote(c).due,0);
  assert.equal(visitQuote(c,"").due,2000);
  assert.equal(defaultChoice({...b,discount:{options:[bonus,{kind:"referee",percent:15}]}}),"referee");
});
test("round payable total once, never assume a missing price is free",()=>{
  assert.equal(visitQuote({...b,service:{price:"1990"}}).due,1692);
  assert.equal(visitQuote({...b,service:undefined}),null);
});
