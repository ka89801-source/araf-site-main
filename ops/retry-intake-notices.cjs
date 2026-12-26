'use strict';
// Run from a trusted worker with the existing server credentials.
const {notify}=require('../lib/intake.cjs');
(async()=>{for(let n=0;n<25;n++)if(!await notify())break;})().catch(()=>{console.error('aaraf.notice.worker_unavailable');process.exitCode=1;});
