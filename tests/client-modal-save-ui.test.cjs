const test=require('node:test')
const assert=require('node:assert/strict')
const {createLoader}=require('./helpers/load-typescript.cjs')
const flat=n=>Array.isArray(n)?n.flatMap(flat):n&&typeof n==='object'?[n,...flat(typeof n.type==='function'?n.type(n.props):n.props?.children)]:[]
const text=n=>Array.isArray(n)?n.map(text).join(''):n&&typeof n==='object'?text(n.props?.children):String(n??'')
function harness(initialData={id:'client-a',short_name:'Loja A',payment_due_days:30},servicosLinke=[]){
 const slots=[];let cursor=0,response={success:true,data:{...initialData,id:initialData?.id||'created-id',short_name:'Loja A'}}
 const calls={saved:[],close:0,inputs:[]}
 const React={useState(initial){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return[slots[i],v=>{slots[i]=typeof v==='function'?v(slots[i]):v}]},useEffect(){},useRef(initial){const i=cursor++;return slots[i]??={current:initial}}}
 const jsx=(type,props)=>({type,props:props||{}})
 const load=createLoader({react:React,'react/jsx-runtime':{jsx,jsxs:jsx},'lucide-react':new Proxy({},{get:(_,p)=>p}),
  '@/app/actions/clientes':{saveClienteAction:async data=>{calls.inputs.push(data);return typeof response==='function'?response(data):response}},
  '@/app/actions/client-invitations':{},'./ClientPortalAccessControl':{ClientPortalAccessControl:()=>null},'./ClientServiceHistory':{ClientServiceHistory:()=>null}})
 const Modal=load('app/ops/entidades/clientes/components/ClienteModal.tsx').ClienteModal
 const props={initialData,servicosLinke,onClose(){calls.close++},onSaved(data){calls.saved.push(data)},onDeleted(){}}
 const render=()=>{cursor=0;return flat(Modal(props))}
 const button=label=>render().find(n=>n.type==='button'&&text(n)===label)
 const edit=value=>render().find(n=>n.type==='input'&&n.props.placeholder==='Ex: CACTO ou DETAILER').props.onChange({target:{value}})
 return{calls,render,button,edit,response:value=>{response=value},receive:value=>{props.initialData=value}}
}
test('saving keeps the client modal open and marks it saved until the next edit; Close is explicit',async()=>{
 const h=harness()
 assert.ok(h.button('Fechar'))
 await h.button('Gravar Cliente').props.onClick()
 assert.equal(h.calls.saved.length,1)
 assert.equal(h.button('Guardado').props.disabled,true)
 await new Promise(resolve=>setTimeout(resolve,350))
 assert.equal(h.calls.close,0)
 h.edit('Loja Alterada')
 assert.equal(h.button('Guardado'),undefined)
 assert.equal(h.button('Gravar Cliente').props.disabled,false)
 await h.button('Gravar Cliente').props.onClick()
 assert.equal(h.calls.inputs[1].short_name,'Loja Alterada')
 assert.ok(h.button('Guardado'))
 h.button('Fechar').props.onClick()
 assert.equal(h.calls.close,1)
})
test('failed saves keep the modal editable without showing Guardado',async()=>{
 const h=harness();h.response({success:false,error:'Falha de teste'})
 await h.button('Gravar Cliente').props.onClick()
 assert.equal(h.calls.close,0)
 assert.equal(h.calls.saved.length,0)
 assert.equal(h.button('Guardado'),undefined)
 assert.equal(h.button('Gravar Cliente').props.disabled,false)
 assert.ok(h.render().some(n=>text(n).includes('Falha de teste')))
})
test('edits made during saving are not incorrectly marked as already saved',async()=>{
 const h=harness();let resolve
 h.response(()=>new Promise(done=>{resolve=done}))
 const saving=h.button('Gravar Cliente').props.onClick()
 h.edit('Alterado durante gravação')
 resolve({success:true,data:{id:'client-a',short_name:'Loja A'}})
 await saving
 assert.equal(h.button('Guardado'),undefined)
 assert.ok(h.button('Gravar Cliente'))
 assert.equal(h.calls.close,0)
})

test('client modal separates CTT and Correos fees, shows included services and saves editable pending rates without activation',async()=>{
 const h=harness({id:'client-a',short_name:'Loja A',pricing:{special_services_fees:[{special_service_code:'correos_saturday',special_service_name:'Sábado negociado',fee_type:'fixed',fixed_value:12,is_enabled:true}]}})
 let nodes=h.render()
 nodes.find(n=>n.type==='button'&&text(n).includes('Preços & Serviços')).props.onClick()
 nodes=h.render()
 nodes.find(n=>n.type==='button'&&text(n).includes('Taxas adicionais')).props.onClick()
 nodes=h.render()
 assert.ok(nodes.some(n=>n.type==='button'&&text(n).startsWith('CTT Expresso ·')))
 nodes.find(n=>n.type==='button'&&text(n).startsWith('Correos Express ·')).props.onClick()
 nodes=h.render()
 assert.ok(nodes.some(n=>text(n).includes('incluídos no frete Correos Express')||text(n)==='Correos Express · Incluído no frete'))
 assert.ok(nodes.some(n=>text(n).includes('previsão de franja horária gratuita')))
 assert.ok(nodes.some(n=>text(n)==='Retorno da guia de remessa assinada'))
 assert.ok(nodes.some(n=>text(n)==='Suplemento de origem ou destino Espanha'))
 assert.ok(!nodes.some(n=>text(n)==='CTT · Tipo 20'))
 const row=nodes.find(n=>n.type==='div'&&text(n).startsWith('Franja horária específica')&&n.props.className?.includes('p-4'))
 const rowNodes=flat(row)
 assert.equal(rowNodes.find(n=>n.type==='input'&&n.props.type==='checkbox').props.disabled,true)
 const price=rowNodes.find(n=>n.type==='input'&&n.props.type==='number')
 assert.equal(price.props.disabled,false)
 price.props.onChange({target:{value:'0.55'}})
 await h.button('Gravar Cliente').props.onClick()
 const saved=h.calls.inputs[0].pricing.special_services_fees
 assert.equal(saved.find(f=>f.special_service_code==='correos_delivery_window').fixed_value,.55)
 assert.equal(saved.find(f=>f.special_service_code==='correos_delivery_window').is_enabled,false)
 assert.equal(saved.find(f=>f.special_service_code==='correos_saturday').fixed_value,12)
})

test('custom commercial names distinguish services when associating tables to a client',()=>{
 const table={id:'islas-a',name:'Ilhas',code:'LK-ISLAS-A',pricing_profile:'Aldara Ilhas Aéreo',is_active:true,zones:[{zone_code:'PT-ILHAS',tiers:[{weight_max:1,sell_price:10,enabled:true}]}]}
 const h=harness({id:'client-a',short_name:'Loja A',assigned_linke_service_ids:[table.id]},[table]);let nodes=h.render()
 nodes.find(n=>n.type==='button'&&text(n).includes('Preços & Serviços')).props.onClick();nodes=h.render()
 assert.ok(nodes.some(n=>text(n)==='Aldara Ilhas Aéreo'))
})

test('the client modal saves a separate invoice address and the same-address switch follows pickup edits without destroying fiscal data',async()=>{
 const initial={id:'client-a',short_name:'Loja A',address:'Armazém',postal_code:'4800-019',city:'Guimarães',country_code:'PT',billing_same_as_pickup:false,billing_address:'Fiscal',billing_postal_code:'4000-001',billing_city:'Porto',billing_country_code:'PT'}
 const h=harness(initial);let nodes=h.render()
 nodes.find(n=>n.type==='button'&&text(n).includes('Moradas & Faturação')).props.onClick();nodes=h.render()
 assert.equal(nodes.find(n=>n.props.id==='billing_address').props.value,'Fiscal')
 nodes.find(n=>n.props.id==='billing_address').props.onChange({target:{value:'Nova fiscal'}})
 await h.button('Gravar Cliente').props.onClick()
 assert.equal(h.calls.inputs[0].address,'Armazém');assert.equal(h.calls.inputs[0].billing_address,'Nova fiscal')
 nodes=h.render()
 const toggle=nodes.find(n=>n.type==='label'&&text(n).includes('Usar a morada principal para faturação')).props.children[0]
 toggle.props.onChange({target:{checked:true}});nodes=h.render()
 assert.ok(!nodes.some(n=>n.props.id==='billing_address'))
 const primary=nodes.find(n=>n.type==='input'&&n.props.value==='Armazém')
 primary.props.onChange({target:{value:'Novo armazém'}})
 await h.button('Gravar Cliente').props.onClick()
 assert.equal(h.calls.inputs[1].billing_same_as_pickup,true);assert.equal(h.calls.inputs[1].address,'Novo armazém')
 assert.equal(h.calls.inputs[1].billing_address,'Nova fiscal')
})

test('the client modal edits and reloads the pickup contact separately from the account contact', async () => {
 const client = { id: 'client-a', short_name: 'Loja A', manager_name: 'Titular', mobile_phone: '911111111',
  pickup_contact_name: 'Ana', pickup_mobile_phone: '922222222' }
 const h = harness(client)
 h.response(data => ({ success: true, data }))
 h.button('Moradas & Faturação').props.onClick()
 const input = id => h.render().find(node => node.type === 'input' && node.props.id === id)
 assert.equal(input('pickup_contact_name').props.value, 'Ana')
 assert.equal(input('pickup_mobile_phone').props.value, '922222222')
 input('pickup_contact_name').props.onChange({ target: { value: 'Marta' } })
 input('pickup_mobile_phone').props.onChange({ target: { value: '+351 933333333' } })
 await h.button('Gravar Cliente').props.onClick()
 const saved = h.calls.saved[0]
 assert.equal(saved.manager_name, 'Titular')
 assert.equal(saved.mobile_phone, '911111111')
 h.receive(saved)
 h.render()
 assert.equal(input('pickup_contact_name').props.value, 'Marta')
 assert.equal(input('pickup_mobile_phone').props.value, '+351 933333333')
})

test('the color control can switch from automatic activity colors to a saved manual choice',async()=>{
 const h=harness({id:'client-a',short_name:'Loja A',legacy_service_count:7191,color:'#B45F40',color_mode:'services'})
 const toggle=()=>h.render().find(n=>n.type==='input'&&n.props.type==='checkbox'&&n.props.checked===true)
 assert.ok(toggle())
 h.render().find(n=>n.type==='input'&&n.props.type==='color').props.onChange({target:{value:'#315D82'}})
 assert.equal(h.render().find(n=>n.type==='input'&&n.props.type==='color').props.value,'#315D82')
 await h.button('Gravar Cliente').props.onClick()
 assert.equal(h.calls.inputs[0].color_mode,'manual')
 assert.equal(h.calls.inputs[0].color,'#315D82')
})

test('saving price table in client modal updates client in parent list and re-opening modal shows updated values without full page reload',async()=>{
 const client={id:'client-x',short_name:'Loja X',code:'CL999',is_active:true,pricing:{table_name:'Tabela Antiga'}}
 const table={id:'srv-1',name:'Expresso 24',preferred_carrier_name:'CTT',is_active:true,zones:[{zone_code:'PT-CONT',tiers:[{id:'t1',label:'Até 2kg',weight_max:2,sell_price:3.5,enabled:true}]}]}
 let refreshed=0
 const React={
   useState(initial){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return[slots[i],v=>{slots[i]=typeof v==='function'?v(slots[i]):v}]},
   useEffect(){},
   useMemo:fn=>fn(),
   useCallback:fn=>fn,
   cache:fn=>fn,
   useRef(initial){const i=cursor++;return slots[i]??={current:initial}}
 }
 let cursor=0;const slots=[]
 const jsx=(type,props,key)=>({type,props:props||{},key})
 const load=createLoader({
   react:React,'react/jsx-runtime':{jsx,jsxs:jsx},'lucide-react':new Proxy({},{get:(_,p)=>p}),
   'next/navigation':{useRouter:()=>({refresh(){refreshed++}})},
   'next/headers':{cookies:()=>({get:()=>undefined,getAll:()=>[]})},
   '@supabase/ssr':{},
   '@supabase/supabase-js':{},
   '@/app/actions/clientes':{saveClienteAction:async data=>({success:true,data:{...client,...data}}),toggleClienteStatusAction:async()=>{},deleteClienteAction:async()=>{}},
   '@/app/actions/client-invitations':{},
   './ClientPortalAccessControl':{ClientPortalAccessControl:()=>null},
   './ClientServiceHistory':{ClientServiceHistory:()=>null},
   '@/components/ui/button':{Button:'button'}
 })
 const ClientesClient=load('app/ops/entidades/clientes/components/ClientesClient.tsx').ClientesClient
 // Local state renders keep the same server props until router.refresh resolves.
 const initialClientes=[client],initialServicosLinke=[table]
 const render=()=>{cursor=0;return flat(ClientesClient({initialClientes,initialServicosLinke}))}

 // Open modal for client
 let nodes=render()
 const row=nodes.find(n=>n.type==='tr'&&n.key==='client-x')
 assert.ok(row)
 row.props.onClick()

 // Verify modal opened
 nodes=render()
 const precarioBtn=nodes.find(n=>n.type==='button'&&text(n).includes('Preços & Serviços'))
 assert.ok(precarioBtn)
 precarioBtn.props.onClick()
 nodes=render()

 // Go to general subtab under precario and edit table name
 const geralBtn=nodes.find(n=>n.type==='button'&&text(n).includes('Ajustes gerais'))
 assert.ok(geralBtn)
 geralBtn.props.onClick()
 nodes=render()

 const tableNameInput=nodes.find(n=>n.type==='input'&&n.props.placeholder==='Ex: Tabela Especial Têxtil 2026')
 assert.ok(tableNameInput)
 assert.equal(tableNameInput.props.value,'Tabela Antiga')
 tableNameInput.props.onChange({target:{value:'Tabela Nova 2026'}})

 // Save client
 nodes=render()
 const saveBtn=nodes.find(n=>n.type==='button'&&text(n).includes('Gravar Cliente'))
 assert.ok(saveBtn)
 await saveBtn.props.onClick()
 assert.equal(refreshed,1)

 // Close modal
 nodes=render()
 const closeBtn=nodes.find(n=>n.type==='button'&&text(n)==='Fechar')
 assert.ok(closeBtn)
 closeBtn.props.onClick()

 // Re-open modal from client list without page reload
 nodes=render()
 const reRow=nodes.find(n=>n.type==='tr'&&n.key==='client-x')
 assert.ok(reRow)
 reRow.props.onClick()

 // Modal should now immediately display the updated values
 nodes=render()
 const rePrecario=nodes.find(n=>n.type==='button'&&text(n).includes('Preços & Serviços'))
 assert.ok(rePrecario)
 rePrecario.props.onClick()
 nodes=render()
 const reGeral=nodes.find(n=>n.type==='button'&&text(n).includes('Ajustes gerais'))
 assert.ok(reGeral)
 reGeral.props.onClick()
 nodes=render()
 const reTableNameInput=nodes.find(n=>n.type==='input'&&n.props.placeholder==='Ex: Tabela Especial Têxtil 2026')
 assert.ok(reTableNameInput)
 assert.equal(reTableNameInput.props.value,'Tabela Nova 2026')
})

test('legacy null Back fee does not block saving the customer service table',async()=>{
 const table={id:'table-new',name:'Tabela nova',is_active:true,zones:[{zone_code:'PT-CONT',tiers:[{id:'tier-1',label:'Até 2 kg',weight_max:2,sell_price:4.2,enabled:true}]}]}
 const client={id:'client-a',short_name:'Loja de teste',assigned_linke_service_ids:[table.id],default_linke_table_id:table.id,
  pricing:{service_weight_tiers:{'table-new::PT-CONT':[{id:'client-tier',label:'Até 2 kg',weight_max:2,sell_price:3.9}]},special_services_fees:[{special_service_code:'back',fee_type:'fixed',fixed_value:null,is_enabled:false}]}}
 const h=harness(client,[table])
 h.render() // Settle the initial profile reset before submitting the mounted form.
 await h.button('Gravar Cliente').props.onClick()
 assert.equal(h.calls.inputs.length,1)
 assert.equal(h.calls.inputs[0].pricing.special_services_fees.find(f=>f.special_service_code==='back').fixed_value,0)
 assert.deepEqual(h.calls.inputs[0].pricing.service_weight_tiers,client.pricing.service_weight_tiers)
 assert.deepEqual(h.calls.inputs[0].assigned_linke_service_ids,[table.id])
 assert.ok(h.button('Guardado'))
})

test('invalid supplement is identified in the modal before the server save and keeps the draft editable',async()=>{
 const h=harness({id:'client-a',short_name:'Loja de teste',pricing:{special_services_fees:[{special_service_code:'back',fee_type:'fixed',fixed_value:-1,is_enabled:false}]}})
 await h.button('Gravar Cliente').props.onClick()
 assert.equal(h.calls.inputs.length,0)
 assert.equal(h.calls.saved.length,0)
 assert.ok(h.render().some(n=>text(n).includes('Back')&&text(n).includes('suplementos')))
 assert.equal(h.button('Gravar Cliente').props.disabled,false)
})

test('Guardado survives canonical server data and parent refresh, then clears on a new edit or another client',async()=>{
 const h=harness({id:'client-a',short_name:'Loja A',pricing:{table_name:'Tabela especial'}})
 h.render()
 h.response(data=>({success:true,data:{...data,portal_slug:'loja-a',pricing:JSON.parse(JSON.stringify(data.pricing)),code:'CL123'}}))
 await h.button('Gravar Cliente').props.onClick()
 assert.equal(h.button('Guardado').props.disabled,true)
 h.receive(h.calls.saved[0])
 h.render()
 assert.equal(h.button('Guardado').props.disabled,true)
 // JSON object key order can change when the saved profile comes back from PostgreSQL.
 h.receive(Object.fromEntries(Object.entries(h.calls.saved[0]).reverse()))
 h.render()
 assert.equal(h.button('Guardado').props.disabled,true)
 h.edit('Novo nome')
 assert.equal(h.button('Guardado'),undefined)
 assert.equal(h.button('Gravar Cliente').props.disabled,false)
 await h.button('Gravar Cliente').props.onClick()
 assert.ok(h.button('Guardado'))
 h.receive({id:'client-b',short_name:'Outra loja'})
 h.render()
 assert.equal(h.button('Guardado'),undefined)
})

test('a newly created client keeps Guardado when the parent supplies its saved identifier',async()=>{
 const h=harness(null)
 h.response(data=>({success:true,data:{...data,portal_slug:'nova-loja'}}))
 h.render()
 h.edit('Nova loja')
 await h.button('Gravar Cliente').props.onClick()
 assert.equal(h.calls.saved.length,1)
 h.receive(h.calls.saved[0]);h.render()
 assert.equal(h.button('Guardado').props.disabled,true)
})

test('the client list keeps the new editor mounted after the first save and resets its key when another client opens',()=>{
 let cursor=0;const slots=[]
 const jsx=(type,props,key)=>({type,props:props||{},key})
 function Modal(){}
 const React={useState(initial){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return[slots[i],v=>slots[i]=typeof v==='function'?v(slots[i]):v]},useMemo:fn=>fn(),useEffect(){},useRef:initial=>({current:initial})}
 const load=createLoader({react:React,'react/jsx-runtime':{jsx,jsxs:jsx},'lucide-react':new Proxy({},{get:(_,p)=>p}),
  'next/navigation':{useRouter:()=>({refresh(){}})},'@/components/ui/button':{Button:'button'},
  '@/app/actions/clientes':{},'./ClienteModal':{ClienteModal:Modal},'./ClientAuthModal':{ClientAuthModal:()=>null}})
 const Component=load('app/ops/entidades/clientes/components/ClientesClient.tsx').ClientesClient
 const clients=[{id:'other',short_name:'Outra loja',code:'CL1',is_active:true}],services=[]
 const flatten=n=>Array.isArray(n)?n.flatMap(flatten):n&&typeof n==='object'?[n,...flatten(n.props?.children)]:[]
 const render=()=>{cursor=0;return flatten(Component({initialClientes:clients,initialServicosLinke:services}))}
 let nodes=render()
 nodes.find(n=>n.type==='button'&&text(n).trim()==='Novo').props.onClick()
 let editor=render().find(n=>n.type===Modal)
 const newKey=editor.key
 editor.props.onSaved({id:'created',short_name:'Nova loja',code:'CL2',is_active:true})
 editor=render().find(n=>n.type===Modal)
 assert.equal(editor.key,newKey)
 assert.equal(editor.props.initialData.id,'created')
 editor.props.onClose()
 nodes=render()
 nodes.find(n=>n.type==='tr'&&n.key==='other').props.onClick()
 editor=render().find(n=>n.type===Modal)
 assert.equal(editor.key,'other')
})
