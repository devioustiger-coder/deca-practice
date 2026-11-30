// Cloud records use the same exam and attempt IDs as the local practice sheet.
(() => {
 const config=window.decaCloudConfig||{};
 const cacheKey=id=>'deca-cache-'+id;
 let client,user,busy=false,timer,ready=false,conflictToken='',generation=0;
 const status=(label,detail='')=>{
  $('cloudStatus').textContent=(user?.email||'Guest')+' · '+label;
  $('cloudDetail').textContent=detail;
  $('cloudOpen').textContent=user?user.email+' · '+label:'Account / Sync';
 };
 function same(a,b){
  if(a===b)return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&same(a[k],b[k]));
 }
 function merge(base,local,remote,choice){
  const records={},conflicts=[];
  for(const key of new Set([...Object.keys(base),...Object.keys(local),...Object.keys(remote)])){
   let value=remote[key];
   if(!same(local[key],base[key])){
    if(!same(remote[key],base[key])&&!same(local[key],remote[key])){
     conflicts.push(key);
     if(choice==='device')value=local[key];
    }else value=local[key];
   }
   if(value!==undefined)records[key]=value;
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
   data['attempt/'+id]={...sheet,attemptId:id};
   if(sheet.examId&&snapshot.pdf)data['pdf/'+sheet.examId]??=snapshot.pdf;
  }
  for(const row of history)data['score/'+row.id]=row;
  data.active=state.attemptId;
  data['attempt/'+state.attemptId]={...state};
  if(state.examId&&!data['pdf/'+state.examId])data['pdf/'+state.examId]=pdfExam||await get(state.examId);
  return data;
 }
 async function stage(id,data){
  const scope='deca-user-'+id+'-'+crypto.randomUUID()+'-',names={},archive={},scores=[];
  for(const [key,value] of Object.entries(data)){
   const [kind,ref]=key.split('/');
   if(kind==='name')names[ref]=value;
   if(kind==='pdf')await examStore(ref,value,scope);
   if(kind==='score')scores.push(value);
   if(kind==='attempt'&&ref!==data.active&&(value.graded||value.answers.some(Boolean))){
    const sheetId=value.sheetId||ref,snapshotId='snapshot-'+sheetId;
    await examStore(snapshotId,{sheet:value,pdf:data['pdf/'+value.examId]||null},scope);
    archive[sheetId]={sheetId,attemptId:ref,title:value.title,savedAt:value.savedAt||Date.now(),count:value.answers.filter(Boolean).length,snapshotId};
   }
  }
  const sheet=data['attempt/'+data.active];if(!sheet)throw Error('Could not load the active attempt.');
  scores.sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
  for(const [key,value] of [[STORAGE,sheet],[HISTORY,scores],[archiveKey,archive],['deca-saved-names',names]])
   localStorage.setItem(scope+key,JSON.stringify(value));
  await examStore('cloud-base',data,scope);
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
 function schedule(delay=1500){
  if(!ready||!user||accountOwner!==user.id)return;
  status(navigator.onLine?'Queued':'Offline / Queued');
  clearTimeout(timer);timer=setTimeout(()=>sync(),delay);
 }
 async function sync(choice){
  if(!user||busy||accountOwner!==user.id)return;
  if(!navigator.onLine){status('Offline / Queued');return;}
  const id=user.id,start=changeCount,token=generation;
  const current=()=>generation===token&&localStorage.getItem('deca-cloud-owner')===id&&localStorage.getItem(cacheKey(id))===workspace;
  if(!current()){status('Reopen this tab','Another tab changed the account workspace. This tab’s local copy is retained.');return;}
  busy=true;
  try{
   status('Syncing');await migration;
   const base=await examStore('cloud-base')||{},local=await capture(),row=await remote(id);
   if(!current()||start!==changeCount){schedule();return;}
   const other=row?.records||{};
   const tokenNow=JSON.stringify([row?.revision||0,start]);
   const decision=conflictToken===tokenNow?choice:null;
   const {records,conflicts}=merge(base,local,other,decision);
   if(conflicts.length&&!decision){
    conflictToken=tokenNow;$('syncConflict').hidden=false;
    status('Changes need review','Both devices changed '+conflicts.length+' matching records. Choose which version of those records to keep. Other changes merge automatically.');return;
   }
   $('syncConflict').hidden=true;
   if(!same(other,records))await publish(id,row,records);
   if(!current()||start!==changeCount){schedule();return;}
   if(!same(local,records)){
    if(document.querySelector('dialog[open]:not(#cloudDialog)')){
     status('Cloud changes ready','Your saved changes will load after you close the current dialog.');return;
    }
    const scope=await stage(id,records);
    if(!current()||start!==changeCount){schedule();return;}
    localStorage.setItem(cacheKey(id),scope);location.reload();return;
   }
   await examStore('cloud-base',records);
   if(start!==changeCount)schedule();else status('Synced');
  }catch(error){status('Offline / Queued',error.message||'Cloud unavailable. Your local work is saved.');
   clearTimeout(timer);timer=setTimeout(()=>sync(),30000);
  }finally{busy=false;}
 }
 async function enter(session){
  user=session?.user||null;
  $('cloudForm').hidden=!!user;$('cloudActions').hidden=!user;
  if(!user){status(accountOwner?'Sign in to resume sync':'Saved on this device');return;}
  if(accountOwner===user.id){ready=true;await sync();return;}
  const id=user.id,prior=localStorage.getItem(cacheKey(id));
  let scope=prior;
  if(!scope){
   const row=await remote(id);await migration;
   const start=changeCount;
   // First account use starts from guest work. Existing accounts pull their own data.
   const seed=row?.records||(!accountOwner?await capture():null);
   const blank=fresh(),data=seed||{active:blank.attemptId,['attempt/'+blank.attemptId]:blank};
   scope=await stage(id,data);
   if(!row)await examStore('cloud-base',{},scope);
   if(start!==changeCount)throw Error('Practice changed during sign-in. Select Sync Now to retry.');
  }
  localStorage.setItem(cacheKey(id),scope);localStorage.setItem('deca-cloud-owner',id);location.reload();
 }
 function guarded(fn){return async()=>{try{await fn();}catch(e){status('Sync unavailable',e.message||'Please try again.');}};}
 $('cloudOpen').onclick=()=>$('cloudDialog').showModal();
 $('syncNow').onclick=guarded(()=>accountOwner===user?.id?sync():enter({user}));
 $('useDevice').onclick=()=>sync('device');$('useCloud').onclick=()=>sync('cloud');
 $('cloudLogout').onclick=guarded(async()=>{
  generation++;clearTimeout(timer);ready=false;
  const {error}=await client.auth.signOut({scope:'local'});if(error)throw error;
  localStorage.removeItem('deca-cloud-owner');location.reload();
 });
 $('cloudForm').onsubmit=async event=>{
  event.preventDefault();
  if(!client){status('Saved on this device',config.url?'Sign-in is loading. Try again when online.':'Email accounts are awaiting cloud setup.');return;}
  const signup=event.submitter?.value==='signup';
  await guarded(async()=>{
   const credentials={email:$('cloudEmail').value.trim(),password:$('cloudPassword').value};
   const {data,error}=signup?await client.auth.signUp({...credentials,options:{emailRedirectTo:location.origin+location.pathname}}):await client.auth.signInWithPassword(credentials);
   if(error)throw error;$('cloudPassword').value='';
   if(data.session)await enter(data.session);else status('Check your email','Follow the confirmation link, then sign in.');
  })();
 };
 window.queueDecaSync=schedule;
 window.addEventListener('online',guarded(()=>user&&accountOwner!==user.id?enter({user}):schedule(0)));window.addEventListener('offline',()=>schedule());
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)schedule(0);});
 setInterval(()=>{if(!document.hidden&&ready)sync();},60000);
 if(!config.url||!config.publishableKey){status('Saved on this device','Email accounts are awaiting cloud setup.');return;}
 const sdk=document.createElement('script');sdk.src='https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js';
 sdk.onload=guarded(async()=>{
  client=window.supabase.createClient(config.url,config.publishableKey,{auth:{storageKey:'deca-practice-auth'}});
  client.auth.onAuthStateChange((event,session)=>{if(event==='SIGNED_OUT'&&user){generation++;ready=false;user=null;clearTimeout(timer);localStorage.removeItem('deca-cloud-owner');location.reload();}});
  const {data,error}=await client.auth.getSession();if(error)throw error;await enter(data.session);
 });
 sdk.onerror=()=>{status('Offline / Queued','Account service unavailable. Local practice is available.');sdk.remove();window.addEventListener('online',()=>document.head.append(sdk),{once:true});};
 document.head.append(sdk);
})();
