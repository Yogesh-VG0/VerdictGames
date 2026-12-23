import {catalogueIssues} from './lib/catalogue-integrity.mjs';
import fs from 'node:fs';
const pages=process.argv.slice(2).map(name=>JSON.parse(fs.readFileSync(name,'utf8')));
const games=pages.flatMap(row=>row.data);
if(!games.length || games.length!==Number(pages[0].count.split('/')[1]) ||
 games.some((game,i)=>i && games[i-1].id>=game.id)) throw Error('Incomplete snapshot');
const at=pages.at(-1).at;
const issues=catalogueIssues(games,at);
console.log(JSON.stringify({at,count:games.length,counts:Object.fromEntries(Object.entries(issues).map(([k,v])=>[k,v.length])),issues}));
