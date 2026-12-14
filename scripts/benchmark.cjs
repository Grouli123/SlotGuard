// Run from the repository root against an isolated synthetic restore only.
const assert = require("node:assert/strict");
const db = new URL(process.env.DATABASE_URL);
assert(db.hostname === "127.0.0.1" && /^\/shield_test_\d+$/.test(db.pathname) && !db.search);
const { prisma } = require(process.cwd()+"/backend/dist/db.js");
const slots = require(process.cwd()+"/backend/dist/services/slotBooking.js");
const {today} = require(process.cwd()+"/backend/dist/services/schedule.js");
(async()=>{
  const {masterId,serviceId} = await prisma.booking.findFirstOrThrow();
  const run = () => slots.findAvailableStartTimes({masterId,serviceId,date:today()});
  for(let i=0;i<10;i++) await run();
  const cpu = process.cpuUsage(), times=[];
  for(let i=0;i<150;i++){
    const start=performance.now();
    await run();
    times.push(performance.now()-start);
  }
  times.sort((a,b)=>a-b);
  const {user,system}=process.cpuUsage(cpu);
  console.log({p50:times[74],p95:times[142],cpuMs:(user+system)/1000,rssMiB:process.memoryUsage().rss/1048576});
})().catch(()=>{process.exitCode=1}).finally(()=>prisma.$disconnect());
