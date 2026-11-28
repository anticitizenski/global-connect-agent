'use strict';
const fs=require('node:fs');
const {createLiveApiClient}=require('../api');
async function evaluate(api=createLiveApiClient(),log=console.log) {
  const report=await api.evaluate({agent_version:'builder-a5'});
  for(const scenario of report.results||[]) {
    log(`${scenario.scenario_id} ${scenario.lead_id}: ${scenario.pass?'PASS':'FAIL'}`);
    for(const check of scenario.checks||[])log(`  ${check.pass?'PASS':'FAIL'} ${check.name}: ${JSON.stringify(check.actual)}`);
  }
  log(JSON.stringify(report.metrics,null,2));return report;
}
if(require.main===module){if(fs.existsSync('.env'))process.loadEnvFile('.env');evaluate().catch(e=>{console.error(`${e.code||e.name}: ${e.message}`);process.exitCode=1;});}
module.exports={evaluate};
