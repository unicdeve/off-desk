import fs from 'fs'
const DARK=process.env.THEME==='dark',Y=DARK?924:0
const C=DARK?{bg:'#000000',card:'#1C1C1E',ink:'#F5F5F7',onInk:'#111113',bub:'#2C2C2E',onBub:'#F5F5F7',muted:'#98989E',line:'#333336',fill:'#2C2C2E',amber:'#F5B942',amberBg:'#3A2D0B',blue:'#6AA9FF',blueBg:'#102A4E',green:'#4CCC70',greenBg:'#10331B',red:'#FF7B75',redBg:'#3D1414',accent:'#4CCC70'}
:{bg:'#F4F4F6',card:'#FFFFFF',ink:'#111113',onInk:'#FFFFFF',bub:'#111113',onBub:'#FFFFFF',muted:'#6E6E75',line:'#E6E6EA',fill:'#F0F0F3',amber:'#9A5B00',amberBg:'#FFF1D6',blue:'#0A5CC2',blueBg:'#E4EEFF',green:'#1A7F37',greenBg:'#DDF3E3',red:'#C62828',redBg:'#FDE8E8',accent:'#2F6B4F'}
const F=(name,props={},children=[])=>({type:'frame',name,props:{fill:'none',...props},children})
const T=(text,o={})=>({type:'text',text,props:{fontSize:15,fontWeight:400,fill:C.ink,textAutoResize:o.sizingH==='fill'?'height':'widthAndHeight',...o}})
const V=(path,o={})=>({type:'vector',name:o.name||'icon',path,props:{fill:'none',stroke:o.stroke||C.ink,strokeWeight:o.w||2,strokeCap:'round',strokeJoin:'round'},width:o.size||22,height:o.size||22})
const v=(p={})=>({layout:'vertical',...p}), h=(p={})=>({layout:'horizontal',crossAlign:'center',...p})
const fill=(p={})=>({sizingH:'fill',...p})
const icons={menu:'M3 7h18M3 12h18M3 17h12',close:'M6 6l12 12M18 6L6 18',more:'M5 12h.01M12 12h.01M19 12h.01',send:'M12 19V5M5 12l7-7 7 7',chev:'M9 6l6 6-6 6',plus:'M12 5v14M5 12h14',check:'M5 12l5 5 9-10',bell:'M6 16V11a6 6 0 0112 0v5l1.5 2h-15zM10 21h4'}
const ic=(k,o)=>k==='more'?F('more',h({gap:3}),[0,1,2].map(()=>F('d',{width:4,height:4,cornerRadius:2,fill:C.ink}))):V(icons[k],o)
const chip=(label,fg,bg)=>F('chip',h({fill:bg,cornerRadius:99,padding:[4,10,4,10],gap:6}),[F('dot',{fill:fg,width:6,height:6,cornerRadius:3}),T(label,{fontSize:12,fontWeight:600,fill:fg})])
const btn=(label,kind='primary',extra={})=>{const m={primary:[C.ink,C.onInk],soft:[C.fill,C.ink],danger:[C.redBg,C.red],ok:[C.accent,C.onInk]}[kind]
 return F('btn '+label,h({fill:m[0],cornerRadius:14,height:48,padding:[0,18,0,18],mainAlign:'center',gap:8,...extra}),[T(label,{fontSize:15,fontWeight:600,fill:m[1]})])}
const statusBar=()=>F('status bar',h({sizingH:'fill',height:47,padding:[14,28,0,28],mainAlign:'spaceBetween'}),[T('9:41',{fontSize:15,fontWeight:600}),T('5G  ▮▮▮',{fontSize:12,fontWeight:600})])
const header=(title,sub,left='menu',badge)=>F('header',h({sizingH:'fill',padding:[4,8,8,8],gap:0}),[
 F('menu',v({width:44,height:44,mainAlign:'center',crossAlign:'center'}),[ic(left)]),
 F('title',v({sizingH:'fill',crossAlign:'center',gap:1}),[T(title,{fontSize:16,fontWeight:600,textAlign:'center',sizingH:'fill'}),...(sub?[T(sub,{fontSize:12,fill:C.muted,textAlign:'center',sizingH:'fill'})]:[])]),
 F('more',v({width:44,height:44,mainAlign:'center',crossAlign:'center'}),[ic('more')])])
const phone=(name,x,children,bg=C.bg)=>({type:'frame',x,y:Y,width:390,height:844,name,props:{fill:bg,layout:'vertical',clip:true},children})
const secLabel=(t)=>T(t,{fontSize:12,fontWeight:600,fill:C.muted,letterSpacing:'6%',textCase:'upper',sizingH:'fill'})
const waitCard=(kind,title,meta)=>{const m={needs:['Needs approval',C.amber,C.amberBg],q:['Question',C.blue,C.blueBg],done:['Finished',C.green,C.greenBg]}[kind]
 return F('wait card',v({sizingH:'fill',fill:C.card,cornerRadius:20,padding:14,gap:8}),[
  F('top',h({sizingH:'fill',gap:8}),[chip(m[0],m[1],m[2]),T(meta,{fontSize:12,fill:C.muted,sizingH:'fill'}),ic('chev',{size:16,stroke:C.muted})]),
  T(title,{fontSize:16,fontWeight:600,sizingH:'fill',lineHeight:'130%'})])}
const home=()=>phone('1 · Home',0,[statusBar(),
 F('header',h({sizingH:'fill',padding:[4,8,8,8]}),[F('menu',v({width:44,height:44,mainAlign:'center',crossAlign:'center'}),[ic('menu')]),
  T('off-desk',{fontSize:17,fontWeight:700,sizingH:'fill',textAlign:'center'}),
  F('away',h({fill:C.greenBg,cornerRadius:99,padding:[6,10,6,10],gap:6}),[F('d',{fill:C.green,width:8,height:8,cornerRadius:4}),T('Away',{fontSize:12,fontWeight:600,fill:C.green})])]),
 F('body',v({sizingH:'fill',sizingV:'fill',padding:[8,16,16,16],gap:20}),[
  F('hello',v({sizingH:'fill',gap:4,padding:[20,4,4,4]}),[T('What should Claude work on?',{fontSize:26,fontWeight:700,letterSpacing:'-2%',sizingH:'fill',lineHeight:'115%'}),T('Runs on your Mac. You’ll get a ping when it needs you.',{fontSize:15,fill:C.muted,sizingH:'fill'})]),
  F('task',v({sizingH:'fill',fill:C.card,cornerRadius:24,padding:14,gap:12,effects:[{type:'dropShadow',color:'#0000000F',offset:[0,4],radius:20,spread:0}]}),[
   T('Describe a task…',{fontSize:17,fill:'#A0A0A8',sizingH:'fill',height:72,textAutoResize:'none'}),
   F('chips',h({sizingH:'fill',gap:8}),[
    F('proj',h({fill:C.fill,cornerRadius:99,padding:[8,12,8,12],gap:6}),[T('📁',{fontSize:13,textAutoResize:'widthAndHeight'}),T('off-desk-control',{fontSize:13,fontWeight:500,textAutoResize:'widthAndHeight'})]),
    F('perm',h({fill:C.fill,cornerRadius:99,padding:[8,12,8,12],gap:6}),[T('🛡',{fontSize:13,textAutoResize:'widthAndHeight'}),T('Ask me first',{fontSize:13,fontWeight:500,textAutoResize:'widthAndHeight'})]),
    F('sp',{sizingH:'fill',height:1}),
    F('go',v({width:44,height:44,cornerRadius:22,fill:C.ink,mainAlign:'center',crossAlign:'center'}),[ic('send',{stroke:C.onInk})])])]),
  F('waiting',v({sizingH:'fill',gap:10}),[secLabel('Needs you · 2'),
   waitCard('needs','Edit src/server.ts','off-desk-control · 2m'),waitCard('q','Which auth approach should I use?','api-gateway · 14m'),
   secLabel('Recent'),waitCard('done','Added session archiving','off-desk-control · 1h')])])])
const bubble=(t)=>F('user',v({sizingH:'fill',crossAlign:'max'}),[F('b',v({fill:C.bub,cornerRadius:[20,20,6,20],padding:[10,14,10,14]}),[T(t,{fill:C.onBub,width:250,textAutoResize:'height'})])])
const composer=(ph='Reply to Claude…',ctx=true)=>F('composer',v({sizingH:'fill',fill:C.card,padding:[10,14,30,14],gap:10,cornerRadius:[24,24,0,0],effects:[{type:'dropShadow',color:'#0000000D',offset:[0,-4],radius:16,spread:0}]}),[
 ...(ctx?[F('ctx',h({sizingH:'fill',gap:10}),[T('Context 62%',{fontSize:12,fill:C.muted,textAutoResize:'widthAndHeight'}),F('bar',{sizingH:'fill',height:5,cornerRadius:3,fill:C.fill,layout:'horizontal'},[F('f',{fill:C.accent,width:120,height:5,cornerRadius:3})]),T('Compact',{fontSize:12,fontWeight:600,fill:C.muted,textAutoResize:'widthAndHeight'})])]:[]),
 F('reply',h({sizingH:'fill',gap:8}),[F('in',h({sizingH:'fill',fill:C.fill,cornerRadius:24,height:48,padding:[0,16,0,16]}),[T(ph,{fontSize:16,fill:'#A0A0A8',textAutoResize:'widthAndHeight'})]),
  F('send',v({width:48,height:48,cornerRadius:24,fill:C.ink,opacity:.35,mainAlign:'center',crossAlign:'center'}),[ic('send',{stroke:C.onInk})])])])
const diff=()=>F('diff',v({sizingH:'fill',fill:C.fill,cornerRadius:14,gap:0,clip:true}),[
 F('path',h({sizingH:'fill',padding:[10,12,8,12]}),[T('src/server.ts',{fontSize:12,fill:C.muted,fontFamily:'Menlo',sizingH:'fill'})]),
 ...[['del','−  const token = req.query.t',C.redBg,C.red],['add','+  const token = req.headers.auth',C.greenBg,C.green],['add','+  if (!verify(token)) return 401',C.greenBg,C.green]].map(r=>F(r[0],h({sizingH:'fill',fill:r[2],padding:[6,12,6,12]}),[T(r[1],{fontSize:12,fill:r[3],fontFamily:'Menlo',sizingH:'fill'})]))])
const sessionPerm=()=>phone('2 · Permission request',430,[statusBar(),header('Fix auth middleware','off-desk-control'),
 F('msgs',v({sizingH:'fill',sizingV:'fill',padding:[8,16,16,16],gap:16}),[
  bubble('Tokens leak through query strings. Move to the Authorization header.'),
  T('I found the token read in `server.ts`. I’ll switch it to the header and reject unverified requests.',{sizingH:'fill',lineHeight:'145%'}),
  F('perm',v({sizingH:'fill',fill:C.card,cornerRadius:22,padding:16,gap:12,effects:[{type:'dropShadow',color:'#0000000F',offset:[0,4],radius:20,spread:0}]}),[
   F('top',h({sizingH:'fill',gap:8}),[chip('Needs approval',C.amber,C.amberBg),T('Edit · 2m ago',{fontSize:12,fill:C.muted,sizingH:'fill'})]),
   T('Edit src/server.ts',{fontSize:18,fontWeight:700,sizingH:'fill'}),diff(),
   F('actions',h({sizingH:'fill',gap:8}),[btn('Deny','soft',{sizingH:'fill'}),btn('Allow','primary',{sizingH:'fill'})]),
   T('Always allow edits in this session',{fontSize:13,fontWeight:500,fill:C.muted,textAlign:'center',sizingH:'fill'})])]),
 composer()])
const opt=(t,s,sel)=>F('opt',v({sizingH:'fill',fill:sel?C.blueBg:C.fill,cornerRadius:14,padding:[12,14,12,14],gap:2,stroke:sel?C.blue:'none',strokeWeight:2,strokeAlign:'inside'}),[T(t,{fontSize:15,fontWeight:600,sizingH:'fill'}),T(s,{fontSize:13,fill:C.muted,sizingH:'fill'})])
const sessionQ=()=>phone('3 · Question',860,[statusBar(),header('API auth','api-gateway'),
 F('msgs',v({sizingH:'fill',sizingV:'fill',padding:[8,16,16,16],gap:16}),[
  bubble('Add auth to the gateway.'),
  F('q',v({sizingH:'fill',fill:C.card,cornerRadius:22,padding:16,gap:10,effects:[{type:'dropShadow',color:'#0000000F',offset:[0,4],radius:20,spread:0}]}),[
   F('top',h({sizingH:'fill',gap:8}),[chip('Question',C.blue,C.blueBg),T('14m ago',{fontSize:12,fill:C.muted,sizingH:'fill'})]),
   T('Which auth approach should I use?',{fontSize:18,fontWeight:700,sizingH:'fill',lineHeight:'125%'}),
   opt('JWT','Stateless, verified on every request',true),opt('Session cookies','Server-side store, easy revoke',false),opt('API keys','Simple, for service-to-service',false),
   btn('Send answer','primary',{sizingH:'fill'})])]),
 composer('Or reply in your own words…',false)])
const sess=(t,s,st,act)=>F('s',h({sizingH:'fill',fill:act?C.fill:'none',cornerRadius:14,padding:[10,10,10,10],gap:12}),[F('dot',{width:9,height:9,cornerRadius:5,fill:st}),F('t',v({sizingH:'fill',gap:1}),[T(t,{fontSize:15,fontWeight:500,sizingH:'fill'}),T(s,{fontSize:12,fill:C.muted,sizingH:'fill'})])])
const drawer=()=>{const p=home();p.name='4 · Sessions drawer';p.x=1290;p.children.push(
 {type:'frame',name:'scrim',x:0,y:0,width:390,height:844,props:{fill:DARK?'#000000B3':'#00000080',absolute:true}},
 {type:'frame',name:'drawer',x:0,y:0,width:312,height:844,props:{fill:C.card,absolute:true,layout:'vertical',padding:[56,12,24,12],gap:6},children:[
  F('brand',h({sizingH:'fill',padding:[0,6,10,6]}),[T('off-desk',{fontSize:22,fontWeight:700,sizingH:'fill'}),ic('close')]),
  btn('+  New task','primary',{sizingH:'fill'}),
  F('sp',{height:8,sizingH:'fill'}),
  T('NEEDS YOU',{fontSize:12,fontWeight:600,fill:C.muted,letterSpacing:'6%',sizingH:'fill'}),
  sess('Fix auth middleware','Approval · off-desk-control','#F0A020',true),sess('API auth','Question · api-gateway','#F0A020'),
  F('sp',{height:6,sizingH:'fill'}),
  T('WORKING',{fontSize:12,fontWeight:600,fill:C.muted,letterSpacing:'6%',sizingH:'fill'}),sess('Refactor sidebar','Running · web',C.blue),
  F('sp',{height:6,sizingH:'fill'}),
  T('FINISHED',{fontSize:12,fontWeight:600,fill:C.muted,letterSpacing:'6%',sizingH:'fill'}),sess('Session archiving','1h · off-desk-control','#30B455'),sess('Mobile redesign','3h · off-desk-control','#30B455'),
  F('grow',{sizingH:'fill',sizingV:'fill'}),
  F('foot',h({sizingH:'fill',padding:[12,6,0,6],gap:10}),[F('t',v({sizingH:'fill',gap:1}),[T('Away mode on',{fontSize:15,fontWeight:600,sizingH:'fill'}),T('Push to this phone',{fontSize:12,fill:C.muted,sizingH:'fill'})]),
   F('sw',h({width:51,height:31,cornerRadius:16,fill:'#30B455',padding:2,mainAlign:'max'}),[F('k',{width:27,height:27,cornerRadius:14,fill:'#fff'})])])]})
 return p}
const pair=()=>phone('5 · Pairing',1720,[statusBar(),
 F('body',v({sizingH:'fill',sizingV:'fill',padding:[100,28,0,28],gap:14,crossAlign:'center'}),[
  F('logo',v({width:84,height:84,cornerRadius:22,fill:C.ink,mainAlign:'center',crossAlign:'center'}),[ic('bell',{stroke:C.onInk,size:36})]),
  T('Pair with your Mac',{fontSize:26,fontWeight:700,textAlign:'center',sizingH:'fill',letterSpacing:'-2%'}),
  T('Run  off-desk pair  on your Mac, then enter the code. On iPhone, add this page to your Home Screen first.',{fontSize:15,fill:C.muted,textAlign:'center',sizingH:'fill',lineHeight:'145%'}),
  F('code',h({sizingH:'fill',fill:C.card,cornerRadius:16,height:64,mainAlign:'center'}),[T('4821 0937',{fontSize:28,fontWeight:600,letterSpacing:'12%',textAutoResize:'widthAndHeight'})]),
  btn('Pair','primary',{sizingH:'fill',height:52})])])
const cmds=[home(),sessionPerm(),sessionQ(),drawer(),pair()].map(f=>({command:'node.create',params:f}))
fs.writeFileSync(DARK?'dark.json':'light.json',JSON.stringify(cmds))
