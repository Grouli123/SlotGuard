// Fixed keys and coarse states only. No provider calls, events, IDs or message bodies.
const {prisma} = require("./dist/db");
async function diagnose() {
  const sources=["api","postgres","max","vk","max-admin","max-hook","shield","inbox","backup","site"];
  const rows=await require("./dist/shield/health").readings();
  const values=sources.map(key=>{
    const value=rows.find(row=>row.source===key)?.state;
    return key+"="+(["ok","unknown","unverified","unconfigured","stale"].includes(value)?value:"issue");
  });
  const incidents=await prisma.shieldIncident.count({where:{openKey:{not:null}}});
  const pending=await prisma.shieldMaxTask.count({where:{state:{in:["queued","running","submitting"]}}});
  console.log("summary "+values.join(" ")+" incidents="+incidents+" pending="+pending);
}
diagnose().catch(()=>{process.exitCode=1}).finally(()=>prisma.$disconnect());
