const {readdirSync}=require('node:fs');
const {spawnSync}=require('node:child_process');
for(const name of readdirSync(__dirname).filter(n=>n.endsWith('.cjs')&&!['run.cjs','grid-helpers.cjs','scroll-profile.cjs'].includes(n))){
 const result=spawnSync(process.execPath,[require('node:path').join(__dirname,name)],{stdio:'inherit',cwd:require('node:path').join(__dirname,'..')});
 if(result.status!==0)process.exit(result.status??1);
}
