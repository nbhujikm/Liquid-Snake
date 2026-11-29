// Run: node prototype/tests/adaptive-nav.test.js
const fs=require('node:fs'),path=require('node:path');
const {loadScenario}=require('./scenario-source.cjs');
const source=loadScenario('ui/adaptive-navigation.js');
const {runWithCore}=require('./core-loader.cjs');
(async()=>{
console.log(await runWithCore(source+'\n'+"\nconst assert=(v,s)=>{if(!v)throw Error(s)};\nlet feed=false,search=false,writes=0;\nconst a=createAdaptiveNavigation(()=>feed,v=>{feed=v;writes++}),b=createAdaptiveNavigation(()=>search,v=>{search=v;writes++});\na.update(7,true);assert(!feed,'threshold');\na.update(14,true);assert(feed&&!search,'independent scroll state');\na.update(9,true);assert(feed,'short reverse');\na.update(2,true);assert(!feed,'reverse expands');\nb.update(20,true);assert(search&&!feed,'second list independent');\nb.update(0,false);assert(search,'inactive retains');\nb.update(0,true);assert(!search,'top restores');\na.update(20,true);a.reset(0);assert(!feed,'reset');\nassert(writes===6,'only meaningful state writes');\nreturn 'shared adaptive controller with independent list state passed';"));
})().catch(error=>{console.error(error);process.exitCode=1;});
