// Incremental contract mirrors: preserve legacy clauses until each is migrated.
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {parseContract} from '../src/base/seed-contract.mjs';
import {scopedSurface} from '../src/modules/agent-door/conformance/subset.mjs';
const mode=process.argv[2];
if(!['write','check'].includes(mode))throw Error('Use node scripts/contract-docs.mjs write or check');
const migrated=['SECURE-001','MOBILE-001','ENGAGE-001','INTEGRATE-008','RESOLVE-001','PAY-002','SMS-001','SIGN-001','MAIL-001','READY-001','AI-003','RESCUE-001','AI-001','INTEGRATE-005','TIME-001','MIGRATE-001','MIGRATE-002','FOLLOWUP-001','PORTAL-003','MAIL-003','LEDGER-002','ONBOARD-001','NOTICE-002'];
let contract=readFileSync('CONTRACT.md','utf8');
const table=contract.split('\n').filter(line=>line.startsWith('| `')).map(line=>['',...line.trim().slice(1,-1).split(/(?<!\\)\|/).map(cell=>cell.trim())]).map(row=>{row[1]=row[1].replace(/`/g,'');return row;});
const count=rows=>['done','partial','missing'].map(status=>rows.filter(row=>row[4]===status).length).concat(rows.length);
const sets={'Published':table.filter(row=>row[3]==='published'),'Target and push further':table.filter(row=>row[3]!=='published'),'All':table};
for(const [label,rows] of Object.entries(sets))contract=contract.replace(new RegExp(`^\\| ${label} \\|.*$`,'m'),`| ${label} | ${count(rows).join(' | ')} |`);
const parsed=parseContract(contract);
let acceptance=readFileSync('ACCEPTANCE.md','utf8');
acceptance=acceptance.replace(/^Summary:.*$/m,`Summary: ${parsed.counts.done} done, ${parsed.counts.partial} partial, ${parsed.counts.missing} missing; ${parsed.counts.total} total.`);
let claims='# Generated contract claims\n\nThese clauses use the native contract mirror. Other clauses remain in the legacy acceptance register. CONTRACT.md is the source.\n';
for(const id of migrated) {
 const clause=parsed.clauses.find(clause=>clause.id===id),row=table.find(row=>row[1]===id);
 if(!clause||!row)throw Error(`Missing clause ${id}`);
 const primaryEvidence=clause.text.split('**Acceptance evidence:**')[1];
 const acceptanceText=id === 'FOLLOWUP-001' ? primaryEvidence?.trim() : primaryEvidence?.split('**Inherited BASE-001:**')[0].trim();
 if(!acceptanceText)throw Error(`Missing acceptance evidence for ${id}`);
 // End at the next numbered clause; do not touch any legacy clause's prose.
 const start=new RegExp(`^\\d+\\. \\*\\*${id} — .*`,'m').exec(acceptance);
 if(!start)throw Error(`Missing acceptance section ${id}`);
 const rest=acceptance.slice(start.index+start[0].length),next=/^\d+\. \*\*/m.exec(rest);
 const end=next?start.index+start[0].length+next.index:acceptance.length;
 const number=start[0].match(/^\d+/)[0];
 const baseGate=id === 'FOLLOWUP-001' ? '' : ' New capabilities, record kinds and doors supply BASE-001 activation evidence before shipping.';
 const generated=`${number}. **${id} — ${clause.title}.** Status: **${clause.status}**. ${acceptanceText}${baseGate}\n   Current evidence: ${row[5]}\n   Remaining: ${row[6]}\n\n`;
 let projected=generated;
 if(['MOBILE-001','ENGAGE-001','RESOLVE-001','PAY-002','SMS-001','SIGN-001','MAIL-001','READY-001','AI-003','RESCUE-001','AI-001','INTEGRATE-005','TIME-001','MIGRATE-001','MIGRATE-002','PORTAL-003','MAIL-003'].includes(id)) {
  // Keep the inherited obligations and existing browser proof while mirroring
  // the reviewed subset's current status, evidence and remaining work.
  projected=acceptance.slice(start.index,end)
   .replace(/Status: \*\*\w+\*\*/, `Status: **${clause.status}**`)
   .replace(/^   Generated status evidence:.*\n/gm,'')
   .replace(id === 'TIME-001' ? /^   Current evidence:.*\n/gm : /$^/,'')
   .replace(/^   Remaining:.*\n/gm,'').trimEnd()
   +`\n   Generated status evidence: ${row[5]}\n   Remaining:${row[6] ? ' ' + row[6] : ''}\n\n`;
 }
 if(id==='ENGAGE-001')projected=projected.replaceAll('letter/certificate','letter and certificate').replaceAll('scope/documents','scope and documents').replaceAll('reply/sync','reply or sync');
 acceptance=acceptance.slice(0,start.index)+projected+acceptance.slice(end);
 claims+=`\n## ${id} — ${clause.title}\n\nStatus: **${clause.status}**.\n\nEvidence: ${row[5]}\n\nGap:${row[6] ? ' ' + row[6] : ''}\n`;
}
// Shared door clauses form an additive generated appendix; legacy prose stays intact.
const marker='<!-- generated-agent-door-clauses -->';
acceptance=acceptance.split(marker)[0].trimEnd()+'\n\n'+marker+'\n';
for(const row of table.filter(row=>row[1].startsWith('BASE-AGENT-'))) {
 const clause=parsed.clauses.find(clause=>clause.id===row[1]);
 const text=`\n### ${clause.id} — ${clause.title}\n\nStatus: **${clause.status}**.\n\n${clause.text}\n\nEvidence: ${row[5]}\n\nGap: ${row[6]}\n`;
 acceptance+=text;claims+=text;
}
const surface=scopedSurface(JSON.parse(readFileSync('agent-surface.json','utf8')));
const agentRows=surface.tools.map(tool=>`| \`${tool.name}\` | \`${tool.scope}\` | ${tool.readOnly?'Read':'Prepare'} | ${tool.classes.join(', ')} | ${tool.clauses.join(', ')} |`);
const agents=[
 '# Blotter MCP tools',
 '',
 '<!-- Generated from agent-surface.json by scripts/contract-docs.mjs. -->',
 '',
 'Connect to `/mcp` on the Blotter installation using its authorized bearer credential.',
 'The authenticated `tools/list` reflects the active company policy. The practice coordinator',
 'reads scoped work and prepares drafts for the appropriate person to decide.',
 '',
 '| Tool | Scope | Operation | Classes | Contract clauses |',
 '| --- | --- | --- | --- | --- |',
 ...agentRows,
 '',
 'See [Agent access](agent-access.md) for grants and approvals and open `/docs/agents`',
 'on the installation for the current tool schemas.',
 '',
].join('\n');
for(const [path,text] of [['CONTRACT.md',contract],['ACCEPTANCE.md',acceptance],['docs/CLAIMS.md',claims],['docs/agents.md',agents]]) {
 if(mode==='write')writeFileSync(path,text);
 else if(!existsSync(path)||readFileSync(path,'utf8')!==text)throw Error(`Stale contract mirror: ${path}; run node scripts/contract-docs.mjs write`);
}
console.log(`contract-docs ${mode}: ${migrated.join(', ')}; ${parsed.counts.done} done, ${parsed.counts.partial} partial, ${parsed.counts.missing} missing`);
