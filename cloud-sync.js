// Cloud records use the same exam and attempt IDs as the local practice sheet.
(() => {
 const config=window.decaCloudConfig||{};
 const cacheKey=id=>'deca-cache-'+id;
 let client,user,busy=false,timer,ready=false,conflictToken='',generation=0;
 const status=(label,detail='')=>{
  $('accountEmail').textContent=user?.email||'';
  $('accountStatus').hidden=!label;
  $('accountStatus').textContent=label==='Offline / Queued'?'Offline · Local':label;
  $('cloudDetail').textContent=detail;
  $('cloudOpen').title=detail||label;
  $('cloudOpen').classList.toggle('sync-attention',label==='Sync delayed'||label==='Offline / Queued'||!!detail);
  $('cloudOpen').textContent=user?.email||'Account / Sync';
 };
 function same(a,b){
  if(a===b)return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&same(a[k],b[k]));
 }
 function mergeAttempt(base,device,cloud){
  const result={},preferDevice=(device.updatedAt||0)>(cloud.updatedAt||0);
  const pick=(before,left,right)=>same(left,before)?right:same(right,before)?left:preferDevice?left:right;
  const timerFields=['duration','remaining','deadline','running','started'];
  const timerState=sheet=>timerFields.map(key=>sheet?.[key]);
  const timer=pick(timerState(base),timerState(device),timerState(cloud));
  timerFields.forEach((key,i)=>{if(timer[i]!==undefined)result[key]=timer[i];});
  for(const key of new Set([...Object.keys(device),...Object.keys(cloud)])){
   if(timerFields.includes(key))continue;
   let value;
   if(['answers','stars','guesses','reviewed'].includes(key)&&Array.isArray(device[key])&&Array.isArray(cloud[key])){
    value=device[key].map((item,i)=>pick(base?.[key]?.[i]??(key==='answers'?null:false),item,cloud[key][i]));
   }else value=pick(base?.[key],device[key],cloud[key]);
   if(value!==undefined)result[key]=value;
  }
  return result;
 }
 function merge(base,local,remote,choice){
  const records={},conflicts=[];
  for(const key of new Set([...Object.keys(base),...Object.keys(local),...Object.keys(remote)])){
   const old=base[key],device=local[key],cloud=remote[key];
   let value=cloud;
   if(old!==undefined&&(device===undefined||cloud===undefined))continue;
   if(!same(device,old)){
    if(same(cloud,old)||same(device,cloud))value=device;
    else if(key.startsWith('attempt/')&&device&&cloud)value=mergeAttempt(old,device,cloud);
    else if(key==='active'){
     const current=remote['attempt/'+cloud],candidate=local['attempt/'+device];
     if(candidate&&(old!==undefined||candidate.answers.some(Boolean))&&(candidate.updatedAt||0)>(current?.updatedAt||0))value=device;
    }else{
     conflicts.push(key);
     if(choice==='device')value=device;
    }
   }
   if(value!==undefined)records[key]=value;
  }
  for(const [key,value] of Object.entries(records)){
   if((key.startsWith('score/')||key.startsWith('attempt/'))&&value.examId&&base['name/'+value.examId]&&!records['name/'+value.examId])delete records[key];
  }
  if(!records['attempt/'+records.active]){
   const candidates=Object.entries(records).filter(([key])=>key.startsWith('attempt/'));
   candidates.sort((a,b)=>(b[1].updatedAt||0)-(a[1].updatedAt||0));
   if(candidates.length)records.active=candidates[0][1].attemptId;
  }
  return {records,conflicts};
 }
 async function capture(){
  const data={},names=savedNames(),archive=archivedSheets();
  const get=async id=>{const record=await readExam(id);if(!record)throw Error('A saved exam is unavailable on this device.');return record;};
  for(const [id,name] of Object.entries(names)){
   data['name/'+id]=name;data['pdf/'+id]=await get(id);
  }
  for(const item of Object.values(archive)){
   const snapshot=item.snapshotId?await get(item.snapshotId):{sheet:item,pdf:null};
   const sheet=snapshot.sheet;
   const id=sheet.attemptId||item.sheetId;
   if(id===state.attemptId||item.sheetId===state.sheetId)continue;
   data['attempt/'+id]={...sheet,title:names[sheet.examId]?.title??sheet.title,attemptId:id};
   if(sheet.examId&&snapshot.pdf)data['pdf/'+sheet.examId]??=snapshot.pdf;
  }
  const analysisReport=JSON.parse(localStorage.getItem(workspace+'deca-pattern-report')||'null');
  if(accountOwner&&localStorage.getItem('deca-tutorial-'+accountOwner)==='true')data['study/has_completed_tutorial']=true;
  if(analysisReport)data['study/report']=analysisReport;
  for(const [id,card] of Object.entries(JSON.parse(localStorage.getItem(workspace+'deca-flashcards')||'{}')))data['flashcard/'+id]=card;
  for(const row of history)data['score/'+row.id]=row;
  data.active=state.attemptId;
  data['attempt/'+state.attemptId]=structuredClone(state);
  if(state.examId&&!data['pdf/'+state.examId])data['pdf/'+state.examId]=pdfExam||await get(state.examId);
  return JSON.parse(JSON.stringify(data));
 }
 async function stage(id,data){
  if(data['study/has_completed_tutorial']===true)localStorage.setItem('deca-tutorial-'+id,'true');
  const scope='deca-user-'+id+'-'+crypto.randomUUID()+'-',names={},archive={},scores=[],flashcards={};
  for(const [key,value] of Object.entries(data)){
   const [kind,ref]=key.split('/');
   if(kind==='flashcard')flashcards[ref]=value;
   if(kind==='name')names[ref]=value;
   if(kind==='pdf')await storeRecord(ref,value,scope);
   if(kind==='score')scores.push(value);
   if(kind==='attempt'&&ref!==data.active){
    const sheetId=value.sheetId||ref,snapshotId='snapshot-'+sheetId;
    await storeRecord(snapshotId,{sheet:value,pdf:data['pdf/'+value.examId]||null},scope);
    archive[sheetId]={sheetId,examId:value.examId,attemptId:ref,title:value.title,savedAt:value.savedAt||Date.now(),count:value.answers.filter(Boolean).length,snapshotId};
   }
  }
  const sheet=data['attempt/'+data.active];if(!sheet)throw Error('Could not load the active attempt.');
  scores.sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
  for(const [key,value] of [['deca-pattern-report',data['study/report']||null],['deca-flashcards',flashcards],[STORAGE,sheet],[HISTORY,scores],[archiveKey,archive],['deca-saved-names',names]])
   localStorage.setItem(scope+key,JSON.stringify(value));
  await storeRecord('cloud-base',data,scope);
  return scope;
 }
 async function remote(id){
  const {data,error}=await client.from('deca_practice').select('records,revision').eq('owner',id).maybeSingle();
  if(error)throw error;return data;
 }
 async function publish(id,row,records){
  const table=client.from('deca_practice');
  const query=row?table.update({records,revision:row.revision+1}).eq('owner',id).eq('revision',row.revision):
   table.insert({owner:id,records,revision:1});
  const {data,error}=await query.select('revision').maybeSingle();
  if(error&&error.code!=='23505')throw error;
  if(!data)throw Error('Another device just saved. Retrying.');
 }
 let retryDelay=1000,inFlight=null;
 function sync(choice){
  if(inFlight)return inFlight;
  inFlight=syncOnce(choice).finally(()=>{inFlight=null;});
  return inFlight;
 }
 function schedule(delay=450){
  if(!user||accountOwner!==user.id)return;
  if(!navigator.onLine){status('Offline / Queued');return;}
  if(ready){clearTimeout(timer);timer=setTimeout(()=>sync(),delay);}
 }
 async function syncOnce(choice){
  if(!ready||!user||busy||accountOwner!==user.id)return;
  if(!navigator.onLine){status('Offline / Queued');return;}
  const id=user.id,start=changeCount,token=generation;
  const current=()=>generation===token&&localStorage.getItem('deca-cloud-owner')===id&&localStorage.getItem(cacheKey(id))===workspace;
  if(!current()){status('Reopen this tab','Another tab changed the account workspace. This tab’s local copy is retained.');return;}
  busy=true;
  try{
   await migration;
   const fallbackBase=localStorage.getItem(workspace+'deca-exam-cloud-base');
   const base=(fallbackBase?JSON.parse(fallbackBase):await examStore('cloud-base'))||{},local=await capture(),row=await remote(id);
   if(!current()||start!==changeCount){schedule();return;}
   const other=row?.records||{};
   const tokenNow=JSON.stringify([row?.revision||0,start]);
   const decision=conflictToken===tokenNow?choice:null;
   const {records,conflicts}=merge(base,local,other,decision);
   if(conflicts.length&&!decision){
    conflictToken=tokenNow;$('syncConflict').hidden=false;
    status('','Both devices changed '+conflicts.length+' matching records. Choose which version of those records to keep. Other changes merge automatically.');return;
   }
   $('syncConflict').hidden=true;
   if(!same(other,records))await publish(id,row,records);
   if(!current())return;
   if(start!==changeCount){
    // Replay edits made during publication against the local snapshot just sent.
    await storeRecord('cloud-base',local);schedule(0);return;
   }
   if(!same(local,records)){
    if(document.querySelector('dialog[open]:not(#cloudDialog)')){
     status('Cloud changes ready','Your saved changes will load after you close the current dialog.');return;
    }
    const scope=await stage(id,records);
    if(!current()||start!==changeCount){schedule();return;}
    localStorage.setItem(cacheKey(id),scope);location.reload();return;
   }
   await storeRecord('cloud-base',records);
   retryDelay=1000;if(start!==changeCount)schedule();else status('');
  }catch(error){status(navigator.onLine?'Sync delayed':'Offline / Queued',error.message||'Cloud unavailable. Your local work is saved.');
   clearTimeout(timer);timer=setTimeout(()=>sync(),retryDelay);retryDelay=Math.min(60000,retryDelay*2);
  }finally{busy=false;}
 }
 async function enter(session){
  user=session?.user||null;
  $('cloudActions').hidden=!user;
  if(!user){displayWorkspace(false);return;}
  if(accountOwner===user.id){ready=true;await sync();return;}
  const id=user.id,prior=localStorage.getItem(cacheKey(id));
  let scope=prior;
  if(!scope){
   const row=await remote(id);await migration;
   const start=changeCount;
   const blank=fresh(),data=row?.records||{active:blank.attemptId,['attempt/'+blank.attemptId]:blank};
   scope=await stage(id,data);
   if(!row)await storeRecord('cloud-base',{},scope);
   if(start!==changeCount)throw Error('Practice changed during sign-in. Select Sync Now to retry.');
  }
  localStorage.setItem(cacheKey(id),scope);localStorage.setItem('deca-cloud-owner',id);location.reload();
 }
 function guarded(fn){return async()=>{try{await fn();}catch(e){status('Sync unavailable',e.message||'Please try again.');}};}
 $('cloudOpen').onclick=()=>{
  $('cloudDialog').showModal();
  if(!$('adminOpen').hidden)loadAdminCode();
 };
 $('syncNow').onclick=guarded(()=>accountOwner===user?.id?sync():enter({user}));
 $('useDevice').onclick=()=>sync('device');$('useCloud').onclick=()=>sync('cloud');
 const authKey='deca-practice-auth',proofKey='deca-verified-user';
 let mode='login';
 function showMode(next,message=''){
  mode=next;
  $('codeHelp').hidden=next==='login';
  const verify=next==='verify',signup=next==='signup';
  $('gateTabs').hidden=verify;$('gateLogout').hidden=!user;
  $('tabLogin').setAttribute('aria-pressed',String(!signup));$('tabSignup').setAttribute('aria-pressed',String(signup));
  for(const key of ['email','password']){
   $(key+'Label').hidden=verify;
   $(key==='email'?'cloudEmail':'cloudPassword').disabled=verify;
  }
  $('cloudPassword').autocomplete=signup?'new-password':'current-password';
  $('cloudPassword').minLength=signup?6:1;
  $('codeLabel').hidden=next==='login';$('gateCode').required=next!=='login';
  $('gateSubmit').textContent=verify?'Verify Access Code':signup?'Create Account':'Sign In';
  $('gateMessage').textContent=message;
 }
 function displayWorkspace(open){
  $('gate').hidden=open;$('examWorkspace').hidden=!open;$('examWorkspace').inert=!open;
  if(!open){
   ready=false;clearTimeout(timer);$('adminCode').value='';$('adminForm').hidden=true;
   document.querySelectorAll('dialog[open]').forEach(dialog=>dialog.close());
  }
 }
 function offlineAccess(){
  let session;try{session=JSON.parse(localStorage.getItem(authKey));}catch{return false;}
  if(!(session?.expires_at>Date.now()/1000)||!session.refresh_token||!accountOwner||session.user?.id!==accountOwner||localStorage.getItem(proofKey)!==accountOwner)return false;
  user=session.user;ready=false;displayWorkspace(true);$('cloudActions').hidden=false;
  $('adminOpen').hidden=true;status('Offline / Queued');return true;
 }
 async function allowed(){
  const id=user?.id;
  const {data,error,status:httpStatus}=await client.rpc('deca_access');
  if(id!==user?.id||!id)return false;
  if(error&&httpStatus===0&&offlineAccess())return false;
  if(error)throw error;
  if(!data){
   generation++;localStorage.removeItem(proofKey);displayWorkspace(false);
   const expiry=await client.rpc('deca_code_expired');
   if(id!==user?.id)return false;
   showMode('verify',expiry.data?'This access code has expired after 3 hours. Ask the admin for a new one.':'The access code has changed. Enter the new code to continue.');return false;
  }
  localStorage.setItem(proofKey,id);return true;
 }
 async function openSession(session){
  user=session?.user||null;
  if(!user){displayWorkspace(false);showMode('login');return;}
  if(!navigator.onLine&&offlineAccess())return;
  if(!await allowed())return;
  await enter(session);
  if(accountOwner===user?.id&&ready){
   displayWorkspace(true);$('adminOpen').hidden=user.email?.toLowerCase()!=='xiaohu423@outlook.com';
  }
 }
 async function logout(){
  if(ready&&navigator.onLine){clearTimeout(timer);await sync();if(ready)await sync();}
  generation++;clearTimeout(timer);ready=false;const previous=user;user=null;displayWorkspace(false);
  localStorage.removeItem(proofKey);localStorage.removeItem('deca-cloud-owner');
  try{if(client&&navigator.onLine&&previous)await client.auth.signOut({scope:'local'});}
  finally{localStorage.removeItem(authKey);location.reload();}
 }
 $('cloudLogout').onclick=$('topLogout').onclick=$('gateLogout').onclick=logout;
 $('tabLogin').onclick=()=>showMode('login');$('tabSignup').onclick=()=>showMode('signup');
 let expires=0,clockOffset=0,managing=false,countdown;
 function tickCode(){
  const minutes=Math.max(0,Math.ceil((expires-Date.now()-clockOffset)/60000));
  $('codeLifetime').textContent=minutes?'Expires in '+Math.floor(minutes/60)+'h '+minutes%60+'m':'Expired';
  $('codeLifetime').classList.toggle('expired',!minutes);
  $('copyCode').disabled=!minutes;
 }
 async function manageCode(action){
  if(managing)return;
  managing=true;
  try{
   const {data,error}=await client.rpc('deca_admin_manage',{action,custom_code:action==='custom'?$('customCode').value:null});
   if(error)throw error;
   if(!$('cloudDialog').open||$('adminOpen').hidden)return;
   expires=Date.parse(data.expires_at);clockOffset=Date.parse(data.server_time)-Date.now();
   $('adminCode').value=data.code;$('customCode').value='';$('adminForm').hidden=false;
   $('codeLifetime').title='Expires '+new Date(expires).toLocaleString();
   tickCode();clearInterval(countdown);countdown=setInterval(tickCode,1000);
   $('adminFeedback').textContent=action==='read'?'':'New access code ready';$('copyCode').textContent='Copy';
  }finally{managing=false;}
 }
 async function loadAdminCode(){
  $('adminFeedback').textContent='Loading access code…';
  try{await manageCode('read');}catch(e){$('adminFeedback').textContent=e.message||'Could not load the code. Reopen the panel to retry.';}
 }
 $('generateCode').onclick=guarded(()=>manageCode('generate'));
 $('adminForm').onsubmit=event=>{event.preventDefault();guarded(()=>manageCode('custom'))();};
 $('copyCode').onclick=guarded(async()=>{await navigator.clipboard.writeText($('adminCode').value);$('copyCode').textContent='Copied!';});
 $('copyAdminEmail').onclick=async()=>{try{await navigator.clipboard.writeText('xiaohu423@outlook.com');$('copyAdminEmail').textContent='Email copied';}catch{$('copyAdminEmail').textContent='xiaohu423@outlook.com';}};
 $('cloudDialog').addEventListener('close',()=>{clearInterval(countdown);$('codeLifetime').textContent='';$('adminFeedback').textContent='';$('adminForm').querySelector('details').open=false;$('adminForm').hidden=true;$('adminCode').value='';$('customCode').value='';});
 $('cloudForm').onsubmit=async event=>{
  event.preventDefault();const button=$('gateSubmit');if(button.disabled)return;
  button.disabled=true;$('gateMessage').textContent='';
  try{
   if(!client)throw Error('Connect to the internet to sign in.');
   if(mode==='verify'){
    const {data,error}=await client.rpc('deca_verify',{candidate:$('gateCode').value});if(error)throw error;
    if(!data)throw Error('That access code is incorrect.');
    $('gateCode').value='';await openSession({user});return;
   }
   const email=$('cloudEmail').value.trim(),password=$('cloudPassword').value;
   let result;
   if(mode==='signup'){
    const {data,error}=await client.rpc('deca_signup_ticket',{address:email,candidate:$('gateCode').value});
    if(error)throw error;if(!data)throw Error('That access code is incorrect.');
    result=await client.auth.signUp({email,password,options:{emailRedirectTo:window.location.origin + window.location.pathname,data:{deca_ticket:data}}});
   }else result=await client.auth.signInWithPassword({email,password});
   if(result.error)throw result.error;$('cloudPassword').value='';$('gateCode').value='';
   if(result.data.session)await openSession(result.data.session);else showMode('login','Check your inbox and spam folder for the confirmation email. Open the link, then return here to sign in if prompted.');
  }catch(error){$('gateMessage').textContent=error.message||'Could not complete sign-in. Please try again.';}
  finally{button.disabled=false;}
 };
 window.queueDecaSync=schedule;
 async function resume(){
  if(!client)return;
  try{
   const {data,error}=await client.auth.getSession();if(error)throw error;
   await openSession(data.session);
  }catch(e){
   if(!navigator.onLine&&offlineAccess())return;
   $('gateMessage').textContent=e.message||'Could not verify your account.';status('Sync unavailable',e.message);
  }
 }
 window.addEventListener('online',resume);
 window.addEventListener('offline',()=>{if(!$('examWorkspace').hidden)status('Offline / Queued');});
 window.addEventListener('storage',event=>{
  if((event.key===authKey&&!event.newValue)||(event.key===proofKey&&!event.newValue)){
   displayWorkspace(false);resume();
  }
 });
 function flush(){clearTimeout(timer);if(ready&&navigator.onLine)void sync();}
 window.addEventListener('pagehide',flush);
 document.addEventListener('visibilitychange',()=>{if(document.hidden)flush();else if(user&&navigator.onLine)resume();});
 setInterval(()=>{if(!document.hidden&&user&&navigator.onLine)resume();},30000);
 if(!navigator.onLine)offlineAccess();
 const sdk=document.createElement('script');sdk.src='https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js';
 sdk.onload=async()=>{
  client=window.supabase.createClient(config.url,config.publishableKey,{auth:{storageKey:authKey,persistSession:true,detectSessionInUrl:false}});
  client.auth.onAuthStateChange((event,session)=>{
   if(event==='SIGNED_OUT'&&user){user=null;localStorage.removeItem(proofKey);localStorage.removeItem('deca-cloud-owner');displayWorkspace(false);location.reload();}
   if(event==='SIGNED_IN'&&user&&user.id!==session?.user.id){displayWorkspace(false);setTimeout(resume,0);}
  });
  const url=new URL(window.location.href);
  const hash=new URLSearchParams(url.hash.slice(1));
  const authError=hash.get('error_description')||url.searchParams.get('error_description')||hash.get('error')||url.searchParams.get('error');
  const code=url.searchParams.get('code');
  if(authError||code||hash.has('access_token')){
   const clean=()=>{
    for(const key of ['code','error','error_code','error_description'])url.searchParams.delete(key);
    if(hash.has('access_token')||hash.has('error')||hash.has('error_description'))url.hash='';
    window.history.replaceState(window.history.state,'',url.pathname+url.search+url.hash);
   };
   try{
    if(authError)throw Error(authError);
    const result=code?await client.auth.exchangeCodeForSession(code):
     await client.auth.setSession({access_token:hash.get('access_token'),refresh_token:hash.get('refresh_token')||''});
    if(result.error||!result.data?.session)throw result.error||Error('The link did not return a session.');
    clean();await openSession(result.data.session);
   }catch(error){
    clean();showMode('login',(error.message||'Could not open this link.')+' Try signing in with your email and password. For a code link, use the browser where you signed up.');
   }
   return;
  }
  if(navigator.onLine||!offlineAccess())await resume();
 };
 sdk.onerror=()=>{offlineAccess();$('gateMessage').textContent='Account service unavailable. Reconnect and try again.';sdk.remove();const retry=()=>{if(!sdk.isConnected)document.head.append(sdk);};window.addEventListener('online',retry,{once:true});if(navigator.onLine)setTimeout(retry,30000);};
 document.head.append(sdk);
})();
