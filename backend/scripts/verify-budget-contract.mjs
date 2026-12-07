// Shared producer/consumer contract check. No service credentials or network required.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import {validateBudget,validateProjects} from '../contracts/presupuestos-v1/contract.ts';
const root=new URL('../contracts/presupuestos-v1/',import.meta.url);
const manifest=JSON.parse(await readFile(new URL('manifest.json',root),'utf8'));
for(const [file,sha] of Object.entries(manifest.files)){
 const actual=createHash('sha256').update(await readFile(new URL(file,root))).digest('hex');
 if(actual!==sha)throw Error('budget-contract-manifest-mismatch:'+file);
}
const schema=JSON.parse(await readFile(new URL('schema.json',root),'utf8'));
const examples=JSON.parse(await readFile(new URL('examples.json',root),'utf8'));
const check=addFormats(new Ajv({allErrors:true})).compile(schema);
function valid(value){if(!check(value))throw Error('json-schema');if(value.proyectos)validateProjects(value);else validateBudget(value);}
for(const example of examples)valid(example.value);
const sample=examples.find(x=>x.value.estado==='ok').value;
const invalid=[{...sample,precio:0},{...sample,lineas:sample.lineas.map((l,i)=>i?l:{...l,cantidad:NaN})},{...sample,lineas:sample.lineas.map((l,i)=>i?l:{...l,ampliacion_estado:'inventado'})}];
for(const value of invalid){let refused=false;try{valid(value);}catch{refused=true;}if(!refused)throw Error('budget-contract-negative-case');}
console.log(JSON.stringify({contract:'presupuestos-v1',examples:examples.length,negativeCases:invalid.length,manifest:true,ok:true}));

