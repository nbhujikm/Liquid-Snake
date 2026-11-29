// Node.js 18+: node prototype/tests/run.js
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const tests=fs.readdirSync(__dirname).filter(name=>name.endsWith('.test.js')).sort();
let failed=0;
for(const name of tests){
 console.log('\n--- '+name+' ---');
 const result=spawnSync(process.execPath,[path.join(__dirname,name)],{stdio:'inherit'});
 if(result.error||result.status!==0)failed++;
}
console.log('\n'+(tests.length-failed)+'/'+tests.length+' suites passed');
process.exitCode=failed?1:0;
