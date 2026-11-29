import fs from 'node:fs/promises';
import {startServer} from './server.mjs';
import {VERSION} from './shared.mjs';
const file=process.argv[2];if(!file)throw new Error('Usage: node src/server-main.mjs server-config.json');
const config=JSON.parse((await fs.readFile(file,'utf8')).replace(/^\uFEFF/,''));
const app=await startServer(config);
console.log(JSON.stringify({status:'listening',port:app.server.address().port,bind:config.bind??'127.0.0.1',version:VERSION}));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,async()=>{await app.close();process.exit(0);});
