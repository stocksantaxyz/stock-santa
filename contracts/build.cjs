// Compiles the two contracts: node build.cjs  (writes <Name>.json, .metadata.json, .standard-input.json)
const fs=require('fs'),path=require('path');const at=(f)=>path.join(__dirname,f);const solc=require(process.env.SOLC||'solc');
const settings={optimizer:{enabled:true,runs:200},evmVersion:'cancun',outputSelection:{'*':{'*':['abi','evm.bytecode.object','evm.deployedBytecode.object','metadata']}}};
for(const [n,extra] of [['SantaCoal',{}],['SantaSack',{viaIR:true}]]){
const inp={language:'Solidity',sources:{[n+'.sol']:{content:fs.readFileSync(at(n+'.sol'),'utf8')}},settings:{...settings,...extra}};
const o=JSON.parse(solc.compile(JSON.stringify(inp)));for(const e of o.errors||[])console.log(e.formattedMessage.slice(0,400));
const c=o.contracts[n+'.sol'][n];fs.writeFileSync(at(n+'.standard-input.json'),JSON.stringify(inp));fs.writeFileSync(at(n+'.metadata.json'),c.metadata);
fs.writeFileSync(at(n+'.json'),JSON.stringify({abi:c.abi,bytecode:'0x'+c.evm.bytecode.object,deployed:'0x'+c.evm.deployedBytecode.object}));console.log(n,c.evm.deployedBytecode.object.length/2,'bytes');}
