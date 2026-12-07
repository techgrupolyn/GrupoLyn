import React from 'react';
import {afterEach,it,expect,vi} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import BudgetEvidence from '../src/ceo-dashboard/views/BudgetEvidence';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('shows the exact quantity, origin and pending state without presenting an unapproved amendment as included',()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({enabled:false})));
 const budget={project:'Obra sintética',source:'clublyn',footer:'Fuente: presupuesto vigente de Club LYN',link:'https://club-lyn.grupolyn.com/presupuestos/consultar?project_id=00000000-0000-4000-8000-000000000011',result:'pendiente_aprobacion',lines:[{linea_id:'ampliacion:3',descripcion:'Mampara de ducha de prueba',cantidad:1,unidad:'ud',origen:'ampliacion',ampliacion_numero:3,ampliacion_estado:'pendiente'}]};
 render(<BudgetEvidence budget={budget}/>);
 expect(screen.getByText('“Mampara de ducha de prueba”')).toBeInTheDocument();
 expect(screen.getByText('1 ud · Ampliación 3 · Pendiente de aprobación')).toBeInTheDocument();
 expect(screen.getByRole('link',{name:'Ver en Club LYN'}).href).toContain('/presupuestos/consultar?project_id=');
});
