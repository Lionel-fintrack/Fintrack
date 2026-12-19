// --- File d'attente d'opérations idempotentes (table optionnelle fintrack_operations) ---
const OPS_QUEUE_KEY=KEY+"_ops_queue";
const OPS_QUEUE_MAX=200;
let opsTableAvailable=true,opsFlushing=false;
function opsLoadQueue(){
  try{const a=JSON.parse(LS(OPS_QUEUE_KEY)||"[]");return Array.isArray(a)?a:[]}catch(e){return[]}
}
function opsSaveQueue(q){
  try{LS(OPS_QUEUE_KEY,JSON.stringify(q.slice(-OPS_QUEUE_MAX)))}catch(e){}
}
function opsEnqueueSnapshot(entityType="snapshot",opType="upsert",entityId="state"){
  if(suppressCloud)return;
  const q=opsLoadQueue();
  const id=(typeof crypto!=="undefined"&&crypto.randomUUID)?crypto.randomUUID():("op-"+Date.now()+"-"+Math.random().toString(36).slice(2,9));
  const at=new Date().toISOString();
  q.push({
    client_op_id:id,
    entity_type:entityType,
    op_type:opType,
    entity_id:String(entityId),
    payload:{entries_count:Array.isArray(S.entries)?S.entries.length:0,save_seq:saveSeq},
    client_created_at:at
  });
  opsSaveQueue(q);
}
async function opsFlushQueue(){
  if(!opsTableAvailable||opsFlushing||!cloudUser||!sbClient||navigator.onLine===false)return;
  const st=entState();if(!st.canWrite||holdOn())return;
  const q=opsLoadQueue();if(!q.length)return;
  opsFlushing=true;
  try{
    const batch=q.slice(0,25).map(op=>({
      user_id:cloudUser.id,
      client_op_id:op.client_op_id,
      entity_type:op.entity_type,
      op_type:op.op_type,
      entity_id:op.entity_id,
      payload:op.payload||{},
      client_created_at:op.client_created_at
    }));
    const {error}=await sbClient.from("fintrack_operations").insert(batch);
    if(error){
      const msg=String(error.message||"");
      if(error.code==="42P01"||error.code==="PGRST205"||/does not exist|could not find the table/i.test(msg)){
        opsTableAvailable=false;return;
      }
      if(error.code!=="23505")throw error;
    }
    const sent=new Set(batch.map(x=>x.client_op_id));
    opsSaveQueue(opsLoadQueue().filter(x=>!sent.has(x.client_op_id)));
  }catch(e){console.warn("FinTrack ops queue flush",e)}
  finally{opsFlushing=false}
}

// --- Sauvegarde cloud Supabase : stockage local conservé en priorité ---
const SUPABASE_URL="https://cimzdqtwtdzbjqnddtlj.supabase.co";
const SUPABASE_PUBLISHABLE_KEY="sb_publishable_3ml9dcpSYp7P_nwOfGLa8A_wiKeIz_I";
const APP_URL=(/^https?:$/.test(location.protocol)?(location.origin+location.pathname):"https://lionel-fintrack.github.io/FinTrack/");
const PROJ_REF=SUPABASE_URL.replace(/^https?:\/\//,"").split(".")[0];

function cloudStatus(message,show=true){
  const el=document.getElementById("cloudStatus"),tx=document.getElementById("cloudStatusText");
  if(!el||!tx)return;
  tx.textContent=message||"";
  const important=!!show&&/erreur|impossible|indisponible|hors connexion|échec|conflit/i.test(String(message||""));
  tx.style.display=important?"":"none";
  el.style.display=(cloudUser||important)?"flex":"none";
}
function setCloudRestoreLoading(show){const el=document.getElementById("cloudRestoreOverlay");if(el)el.style.display=show?"flex":"none";}
async function ensureSupabaseLibrary(){if(window.supabase&&window.supabase.createClient)return;const srcs=["supabase-2.45.4.min.js","https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js","https://unpkg.com/@supabase/supabase-js@2.45.4/dist/umd/supabase.js"];let last=null;for(const src of srcs){try{await new Promise((resolve,reject)=>{const sc=document.createElement("script");sc.src=src;sc.onload=()=>window.supabase&&window.supabase.createClient?resolve():reject(new Error("Bibliothèque Supabase invalide"));sc.onerror=()=>reject(new Error("Chargement impossible : "+src));document.head.appendChild(sc)});return}catch(e){last=e}}throw last||new Error("Bibliothèque Supabase introuvable")}
function authMessage(message){const el=document.getElementById("authMsg");if(el)el.textContent=message||"";}
function showAuth(show){const el=document.getElementById("authGate");if(el)el.style.display=show?"flex":"none";}
function queueCloudSync(){if(suppressCloud||!cloudUser||!cloudReady||!sbClient)return;{const st=entState();if(!st.canWrite){if(st.state==="expired")entHold();return}if(holdOn())return}if(cloudTimer)clearTimeout(cloudTimer);cloudTimer=setTimeout(()=>syncCloudNow(),1300);}
const LS=(k,v)=>{try{if(v===undefined)return localStorage.getItem(k);if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}catch(e){}return null};
const sameT=(x,y)=>!!x&&!!y&&new Date(x).getTime()===new Date(y).getTime();
const hasLocal=()=>{
  // Toute donnée métier compte : ne pas limiter la détection à quelques modules.
  const arrays=[S.entries,S.notes,S.fx,S.ct,S.dt,S.rb,S.vr,S.fi,S.rm,S.vehicle];
  if(arrays.some(x=>Array.isArray(x)&&x.length>0))return true;
  const objects=[S.acc,S.bm,S.km,S.dp];
  if(objects.some(x=>x&&typeof x==="object"&&Object.keys(x).length>0))return true;
  if(S.sf&&(Number(S.sf.base)||((S.sf.dep||[]).length>0)))return true;
  if(S.ep&&[S.ep.hist,S.ep.rt,S.ep.dep,S.ep.ext].some(x=>Array.isArray(x)&&x.length>0))return true;
  // Ignorer les valeurs ajoutées automatiquement par norm() sur une installation vierge.
  const defaults={goal:25000,period:"day",ga:25000,gm:"day",wd:6};
  if(S.settings&&Object.entries(S.settings).some(([k,v])=>!(Object.prototype.hasOwnProperty.call(defaults,k)&&defaults[k]===v)))return true;
  return false;
};
let cloudDirty=false,cloudStartedFor=null,cloudStarting=false;
function takeCloud(p,ts){
  // Toujours garder une copie locale avant tout remplacement venant du cloud.
  try{
    if(hasLocal()){
      const incoming=JSON.stringify(p),current=JSON.stringify(S);
      if(incoming!==current){
        const backup=JSON.stringify({saved_at:new Date().toISOString(),reason:"Sauvegarde locale avant restauration cloud",data:S});
        LS(KEY+"_precloud_backup",backup);
        if(LS(KEY+"_precloud_backup")!==backup)throw new Error("La copie de sécurité locale n’a pas pu être enregistrée.");
      }
    }
  }catch(e){console.error("FinTrack local backup",e);throw new Error("Impossible de sécuriser les données locales avant la restauration cloud.");}
  suppressCloud=true;
  try{S=Object.assign({},S,p);norm();LS(KEY,JSON.stringify(S));LS(KEY+"_dirty","0");LS(KEY+"_synced",ts)}
  finally{suppressCloud=false}
  try{applyTheme()}catch(e){}
  render();
  try{fintrackAlarmReconcile()}catch(e){}
}
async function syncCloudNow(){
  if(!cloudUser||!cloudReady||!sbClient||cloudConflict)return;
  if(cloudBusy){cloudDirty=true;return}
  cloudBusy=true;const seq=saveSeq;
  try{
    if(!(await entSyncGate()))return;
    const {data:remote,error:readError}=await sbClient.from("fintrack_data").select("payload,updated_at").eq("user_id",cloudUser.id).maybeSingle();
    if(readError)throw readError;
    const baseline=LS(KEY+"_synced");
    if(remote){
      if(!remote.payload||!Array.isArray(remote.payload.entries)){
        LS(KEY+"_cloud_conflict",JSON.stringify({at:new Date().toISOString(),reason:"Format cloud non reconnu"}));
        throw new Error("Sauvegarde cloud non reconnue : écriture bloquée pour protéger les données.");
      }
      if(!baseline||!sameT(baseline,remote.updated_at)){
        const stamp=new Date().toISOString();
        const cloudBackup=JSON.stringify({saved_at:stamp,reason:"Version cloud avant conflit de synchronisation",updated_at:remote.updated_at,data:remote.payload});
        const localBackup=JSON.stringify({saved_at:stamp,reason:"Version locale en conflit de synchronisation",data:S});
        LS(KEY+"_cloud_conflict_backup",cloudBackup);LS(KEY+"_local_conflict_backup",localBackup);
        LS(KEY+"_cloud_conflict",JSON.stringify({at:stamp,remote_updated_at:remote.updated_at,local_updated_at:baseline||null}));
        throw new Error("Conflit détecté : la sauvegarde en ligne a changé. Aucune donnée n’a été écrasée. Les deux versions ont été sauvegardées.");
      }
      const backup=JSON.stringify({saved_at:new Date().toISOString(),reason:"Sauvegarde cloud avant mise à jour",updated_at:remote.updated_at,data:remote.payload});
      LS(KEY+"_cloud_prewrite_backup",backup);
      const ts=new Date().toISOString();
      const {data:updated,error}=await sbClient.from("fintrack_data").update({payload:JSON.parse(JSON.stringify(S)),updated_at:ts}).eq("user_id",cloudUser.id).eq("updated_at",remote.updated_at).select("updated_at").maybeSingle();
      if(error)throw error;
      if(!updated){await entRefresh();{const st=entState();if(!st.canWrite){if(st.state==="expired")entHold();return}}throw new Error("La sauvegarde cloud a changé pendant l’enregistrement. Réessaie après vérification.");}
      LS(KEY+"_synced",updated.updated_at||ts);
    }else{
      if(baseline)throw new Error("La sauvegarde cloud attendue est introuvable. Écriture bloquée pour éviter une perte de données.");
      const ts=new Date().toISOString();
      const {error}=await sbClient.from("fintrack_data").insert({user_id:cloudUser.id,payload:JSON.parse(JSON.stringify(S)),updated_at:ts});
      if(error)throw error;
      LS(KEY+"_synced",ts);
    }
    LS(KEY+"_cloud_conflict",null);if(seq===saveSeq)LS(KEY+"_dirty","0");
    opsFlushQueue();
    cloudStatus("",false);
  }catch(err){
    console.error("FinTrack sync",err);
    if(err&&(err.code==="42501"||/row-level security/i.test(String(err.message||"")))){await entRefresh();if(entState().state==="expired")entHold();cloudStatus("Synchronisation impossible : droits d’écriture non valides — données conservées sur cet appareil");return}
    cloudStatus(navigator.onLine===false?"Hors connexion — données conservées sur cet appareil":String(err.message||"").includes("Conflit")?"Conflit de sauvegarde — synchronisation suspendue, données protégées":"Erreur Supabase — données locales conservées");
    if(String(err&&err.message||"").includes("Conflit détecté")&&navigator.onLine!==false)setTimeout(resolveCloudConflict,0);
  }finally{
    cloudBusy=false;if(cloudDirty){cloudDirty=false;queueCloudSync();}
  }
}
async function resolveCloudConflict(){
  if(!cloudUser||!sbClient||cloudConflict)return;
  if(document.hidden){cloudStatus("Conflit de sauvegarde — à résoudre à la réouverture, données protégées");return}
  cloudConflict=true;
  try{
    const {data,error}=await sbClient.from("fintrack_data").select("payload,updated_at").eq("user_id",cloudUser.id).maybeSingle();
    if(error)throw error;
    const cp=data&&data.payload&&typeof data.payload==="object"&&Array.isArray(data.payload.entries)?data.payload:null;
    if(!cp)return;
    const stamp=new Date().toISOString(),cb=JSON.stringify({saved_at:stamp,reason:"Version cloud avant résolution de conflit",updated_at:data.updated_at,data:cp});
    LS(KEY+"_cloud_conflict_backup",cb);
    if(LS(KEY+"_cloud_conflict_backup")!==cb)throw new Error("Impossible de sauvegarder la version cloud : résolution annulée.");
    LS(KEY+"_local_conflict_backup",JSON.stringify({saved_at:stamp,reason:"Version locale avant résolution de conflit",data:S}));
    const keepLocal=await ftModalConfirm({title:"Conflit de synchronisation",message:"Ce compte a été modifié depuis un autre appareil.\n\nChoisis quelle version conserver. Une copie de sécurité de l’autre version est automatiquement gardée.",okLabel:"Garder cet appareil",cancelLabel:"Récupérer en ligne"});
    if(keepLocal){LS(KEY+"_synced",data.updated_at);LS(KEY+"_dirty","1");queueCloudSync()}
    else{LS(KEY+"_precloud_backup",JSON.stringify({saved_at:stamp,reason:"Données locales avant résolution de conflit",data:S}));takeCloud(cp,data.updated_at)}
  }catch(e){console.error("FinTrack conflict",e);cloudStatus("Erreur Supabase — données locales conservées")}
  finally{cloudConflict=false}
}
async function startCloudSession(session){
const fintrackBootCheck=!fintrackBootDone;fintrackBootDone=true;
if(!session||!session.user){setCloudRestoreLoading(false);cloudUser=null;cloudReady=false;cloudStartedFor=null;showAuth(true);cloudStatus("",false);return;}
if(cloudStartedFor===session.user.id&&cloudReady){cloudUser=session.user;return;}
if(cloudStarting)return;cloudStarting=true;
cloudUser=session.user;
if(fintrackBootCheck&&Date.now()-fintrackLastActivity>=FINTRACK_IDLE_LIMIT){
  try{const {error:soErr}=await sbClient.auth.signOut({scope:"local"});if(soErr)throw soErr}catch(e){console.warn("FinTrack expired cached session",e);fintrackClearLocalAuthToken()}
  LS(FINTRACK_IDLE_KEY,null);fintrackLastActivity=Date.now();fintrackLastPersist=0;
  cloudStarting=false;cloudUser=null;cloudReady=false;cloudStartedFor=null;showAuth(true);setCloudRestoreLoading(false);cloudStatus("",false);authMessage("Votre session a expiré après 15 minutes d’inactivité. Reconnectez-vous.");return;
}
fintrackMarkActivity();showAuth(false);setCloudRestoreLoading(true);cloudStatus("Vérification des sauvegardes…");
try{
const owner=LS(KEY+"_owner"),projChanged=LS(KEY+"_project")!==PROJ_REF;
if(owner&&owner!==cloudUser.id&&!projChanged){
  const archive={saved_at:new Date().toISOString(),owner,data:S};
  LS(KEY+"_prev_backup_"+owner,JSON.stringify(archive));
  LS(KEY+"_prev_backup",JSON.stringify(archive));
  suppressCloud=true;S={entries:[],settings:{goal:25000,period:"day"}};norm();LS(KEY,JSON.stringify(S));LS(KEY+"_dirty",null);LS(KEY+"_synced",null);suppressCloud=false;
  try{applyTheme()}catch(e){}render();
}else if((!owner||projChanged)&&HAD_LOCAL_DATA&&hasLocal()){
  const useLocal=await ftModalConfirm({title:"Données locales trouvées",message:owner?"Des données locales de FinTrack (version précédente) ont été trouvées sur ce téléphone.\n\nLes associer à ce compte ? Elles restent consultables ; leur envoi vers le serveur n’aura lieu qu’après activation de l’essai gratuit ou d’un abonnement.":"Des données locales sans compte associé ont été trouvées sur ce téléphone.\n\nLes associer à ce compte ?",okLabel:"Associer à ce compte",cancelLabel:"Conserver à part"});
  if(!useLocal){const archive={saved_at:new Date().toISOString(),reason:"Données locales non attribuées conservées avant connexion",data:S};LS(KEY+"_unassigned_backup",JSON.stringify(archive));suppressCloud=true;S={entries:[],settings:{goal:25000,period:"day"}};norm();LS(KEY,JSON.stringify(S));LS(KEY+"_dirty",null);LS(KEY+"_synced",null);suppressCloud=false;try{applyTheme()}catch(e){}render();}
}
if(projChanged){LS(KEY+"_synced",null);if(hasLocal())LS(KEY+"_dirty","1");LS(KEY+"_project",PROJ_REF)}
LS(KEY+"_owner",cloudUser.id);
await entRefresh();
const {data,error}=await sbClient.from("fintrack_data").select("payload,updated_at").eq("user_id",cloudUser.id).maybeSingle();
if(error)throw error;
const cp=data&&data.payload&&typeof data.payload==="object"&&Array.isArray(data.payload.entries)?data.payload:null;
if(cp){
const last=LS(KEY+"_synced"),changed=!sameT(last,data.updated_at),dirty=LS(KEY+"_dirty")==="1"||!last;
if(!hasLocal()||!dirty){if(changed||!hasLocal())takeCloud(cp,data.updated_at);}
else if(changed){
if(await ftModalConfirm({title:"Sauvegarde en ligne différente",message:"La sauvegarde en ligne a été modifiée depuis un autre appareil.\n\nQuelle version veux-tu utiliser ? Une copie de sécurité de l’autre version est conservée.",okLabel:"Utiliser en ligne",cancelLabel:"Garder cet appareil"})){
  LS(KEY+"_precloud_backup",JSON.stringify({saved_at:new Date().toISOString(),reason:"Données locales avant résolution de conflit",data:S}));takeCloud(cp,data.updated_at);
}else{
  const cloudBackup=JSON.stringify({saved_at:new Date().toISOString(),reason:"Version cloud avant remplacement explicitement choisi",updated_at:data.updated_at,data:cp});
  LS(KEY+"_cloud_conflict_backup",cloudBackup);
  if(LS(KEY+"_cloud_conflict_backup")!==cloudBackup)throw new Error("Impossible de sauvegarder la version cloud : résolution annulée.");
  LS(KEY+"_local_conflict_backup",JSON.stringify({saved_at:new Date().toISOString(),reason:"Version locale choisie pour résolution du conflit",data:S}));
  LS(KEY+"_synced",data.updated_at);
}
}
}
cloudReady=true;cloudStartedFor=cloudUser.id;
if(LS(KEY+"_dirty")==="1"||!cp||!LS(KEY+"_synced"))await syncCloudNow();else cloudStatus("",false);
primeFinTrackAlertBaseline();loadNotifs();
}catch(err){console.error("FinTrack cloud load",err);cloudReady=false;cloudStatus(navigator.onLine===false?"Hors connexion — données conservées sur cet appareil":"Erreur de connexion à Supabase — données locales conservées");}
finally{cloudStarting=false;setCloudRestoreLoading(false);}
}
const hasCachedSession=()=>{try{for(let i=0;i<localStorage.length;i++){if(/^sb-.*-auth-token$/.test(localStorage.key(i)))return true}}catch(e){}return false};
function frErr(m,d){m=String(m||"");const t=[[/invalid login/i,"E-mail ou mot de passe incorrect."],[/not confirmed/i,"Confirme d’abord ton adresse e-mail (vérifie ta boîte de réception)."],[/already registered|already been registered/i,"Un compte existe déjà avec cet e-mail. Connecte-toi."],[/rate limit|too many/i,"Trop de tentatives. Réessaie dans quelques minutes."],[/password/i,"Mot de passe invalide (6 caractères minimum)."],[/network|fetch/i,"Connexion impossible. Vérifie ton réseau."]];for(const x of t)if(x[0].test(m))return x[1];return d}
function showReset(){setAuthSignupMode(false);showAuth(true);["authForm","authSignup","authBack","authForgot","authSignupFields"].forEach(i=>{const e=document.getElementById(i);if(e)e.style.display="none"});const r=document.getElementById("authReset");if(r)r.style.display="block"}
async function initCloud(){try{if(!window.supabase||!window.supabase.createClient)await ensureSupabaseLibrary();sbClient=window.supabase.createClient(SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});const {data,error}=await sbClient.auth.getSession();if(error)throw error;await startCloudSession(data.session);sbClient.auth.onAuthStateChange((event,session)=>{if(event==="SIGNED_OUT"){cloudUser=null;cloudReady=false;cloudStartedFor=null;showAuth(true);cloudStatus("",false);}else if(event==="SIGNED_IN"){setTimeout(()=>startCloudSession(session),0);}else if(event==="TOKEN_REFRESHED"&&session){cloudUser=session.user;}else if(event==="USER_UPDATED"&&session){cloudUser=session.user;}else if(event==="PASSWORD_RECOVERY"){setTimeout(showReset,0);}});}catch(err){console.error("FinTrack auth init",err);if(hasCachedSession()&&Date.now()-fintrackLastActivity>=FINTRACK_IDLE_LIMIT){fintrackClearLocalAuthToken();LS(FINTRACK_IDLE_KEY,null);fintrackLastActivity=Date.now();fintrackLastPersist=0;authMessage("Votre session a expiré après 15 minutes d’inactivité. Reconnectez-vous.");showAuth(true);cloudStatus("",false);}else if(hasCachedSession()){cloudStatus(navigator.onLine===false?"Hors connexion — données locales conservées":"Session enregistrée, mais vérification Supabase impossible");}else{authMessage("Connexion impossible pour le moment. Vérifie ta connexion Internet.");showAuth(true);}}}
async function retryFinTrackCloud(){
  if(navigator.onLine===false)return;
  try{
    if(!sbClient){await initCloud();return;}
    const {data,error}=await sbClient.auth.getSession();
    if(error)throw error;
    if(data&&data.session){
      if(cloudUser)await entRefresh();
      if(!cloudReady||cloudStartedFor!==data.session.user.id)await startCloudSession(data.session);
      else if(LS(KEY+"_dirty")==="1")await syncCloudNow();
    }
  }catch(e){console.warn("FinTrack reconnect retry",e);cloudStatus("Connexion au serveur indisponible — données locales conservées");}
}
document.getElementById("authForgot")?.addEventListener("click",async()=>{authMessage("");const email=document.getElementById("authEmail").value.trim();if(!email){authMessage("Saisis d’abord ton e-mail ci-dessus.");return;}try{const {error}=await sbClient.auth.resetPasswordForEmail(email,{redirectTo:location.origin+location.pathname});if(error)throw error;authMessage("Si un compte existe avec cet e-mail, un lien de réinitialisation vient d’être envoyé.");}catch(err){authMessage(frErr(err.message,"Envoi impossible pour le moment."));}});
document.getElementById("authNewSave")?.addEventListener("click",async()=>{const p=document.getElementById("authNewPwd").value;if(p.length<6){authMessage("6 caractères minimum.");return;}try{const {error}=await sbClient.auth.updateUser({password:p});if(error)throw error;authMessage("Mot de passe modifié ✓");setTimeout(()=>location.replace(location.pathname),1200);}catch(err){authMessage(frErr(err.message,"Modification impossible."));}});
let authSignupMode=false,authSubmitBusy=false;
function setAuthSignupMode(enabled){
  authSignupMode=!!enabled;authMessage("");
  const fields=document.getElementById("authSignupFields"),submit=document.getElementById("authLogin"),signup=document.getElementById("authSignup"),back=document.getElementById("authBack"),forgot=document.getElementById("authForgot"),pwd=document.getElementById("authPassword"),title=document.querySelector("#authCard h2"),intro=document.querySelector("#authCard>p");
  if(fields)fields.style.display=authSignupMode?"block":"none";
  if(submit){submit.style.display="block";submit.textContent=authSignupMode?"Créer mon compte":"Se connecter";}
  if(signup)signup.style.display=authSignupMode?"none":"block";
  if(back)back.style.display=authSignupMode?"block":"none";
  if(forgot)forgot.style.display=authSignupMode?"none":"block";
  if(pwd)pwd.autocomplete=authSignupMode?"new-password":"current-password";
  const fullName=document.getElementById("authFullName"),phone=document.getElementById("authPhone");
  if(fullName)fullName.required=authSignupMode;
  if(phone)phone.required=authSignupMode;
  if(title)title.textContent=authSignupMode?"Créer votre compte FinTrack":"Connexion à FinTrack";
  if(intro)intro.textContent=authSignupMode?"Renseignez vos coordonnées. Le compte sera créé avec votre adresse e-mail et votre mot de passe.":"Connecte-toi pour sauvegarder tes données et les retrouver sur un autre téléphone.";
}
document.getElementById("authSignup")?.addEventListener("click",()=>setAuthSignupMode(true));
document.getElementById("authBack")?.addEventListener("click",()=>setAuthSignupMode(false));
document.getElementById("authForm")?.addEventListener("submit",async ev=>{
  ev.preventDefault();
  if(authSubmitBusy)return;
  authMessage("");
  const email=document.getElementById("authEmail").value.trim(),password=document.getElementById("authPassword").value,btn=document.getElementById("authLogin");
  if(!sbClient){authMessage("Le service de connexion n’est pas encore disponible. Vérifie ta connexion Internet et réessaie.");return;}
  authSubmitBusy=true;btn.disabled=true;
  try{
    if(authSignupMode){
      const fullName=document.getElementById("authFullName").value.trim(),phone=document.getElementById("authPhone").value.trim();
      if(fullName.length<2)throw new Error("Saisis tes noms et prénoms.");
      if(!/^[+0-9() .-]{7,22}$/.test(phone)||phone.replace(/\D/g,"").length<7)throw new Error("Saisis un numéro de téléphone valide.");
      if(!email||!document.getElementById("authEmail").checkValidity())throw new Error("Saisis une adresse e-mail valide.");
      if(password.length<6)throw new Error("Le mot de passe doit contenir au moins 6 caractères.");
      btn.textContent="Création…";
      const {data,error}=await sbClient.auth.signUp({email,password,options:{emailRedirectTo:APP_URL,data:{full_name:fullName,phone}}});
      if(error)throw error;
      if(data&&data.session)authMessage("Compte créé avec succès. Bienvenue sur FinTrack.");
      else authMessage("Compte créé. Vérifie ta boîte e-mail pour confirmer ton inscription, puis connecte-toi avec ton e-mail et ton mot de passe.");
    }else{
      btn.textContent="Connexion…";
      const {error}=await sbClient.auth.signInWithPassword({email,password});
      if(error)throw error;
    }
  }catch(err){authMessage(frErr(err.message,authSignupMode?"Création du compte impossible.":"Connexion impossible."));}
  finally{authSubmitBusy=false;btn.disabled=false;btn.textContent=authSignupMode?"Créer mon compte":"Se connecter";}
});
async function ftPerformManualLogout(){
  const yes=document.getElementById("ftExitYes");if(yes){yes.disabled=true;yes.textContent="Déconnexion…";}
  try{
    if(cloudTimer){clearTimeout(cloudTimer);cloudTimer=null}
    if(cloudReady&&LS(KEY+"_dirty")==="1")await Promise.race([syncCloudNow(),new Promise(resolve=>setTimeout(resolve,4000))]);
    try{const {error}=await sbClient.auth.signOut({scope:"local"});if(error)throw error;}
    catch(e){console.error("FinTrack manual signOut",e);fintrackClearLocalAuthToken();}
    ftHideExitDialog();fintrackFinishLocalLogout();
  }finally{if(yes){yes.disabled=false;yes.textContent="Se déconnecter";}}
}
document.getElementById("cloudLogout")?.addEventListener("click",()=>ftShowLogoutDialog());
const NK=KEY+"_notif";
let notifs=[],notifNew=[],notifPanelOpen=false;
const notifReadIds=()=>{try{const a=JSON.parse(LS(NK+"_read")||"[]");return Array.isArray(a)?a:[]}catch(e){return[]}};
const notifDismissed=()=>{try{const a=JSON.parse(LS(NK+"_dismissed")||"[]");return Array.isArray(a)?a:[]}catch(e){return[]}};
function getFinTrackAlerts(){
  if(!cloudUser)return [];
  const today=ymd(new Date()),now=new Date(),out=[],dayDiff=d=>Math.round((pd(d)-pd(today))/864e5);
  const add=(id,type,title,body,action,priority=2)=>out.push({id:String(id),type,title,body,action,priority});
  (S.dt||[]).filter(d=>!d.paid&&d.due).forEach(d=>{
    const n=dayDiff(d.due);
    if(n<0)add("debt-"+d.id+"-overdue-"+d.due,"debt","Dette en retard",d.name+" — échéance dépassée de "+(-n)+" jour(s).","debt",0);
    else if(n===0)add("debt-"+d.id+"-today-"+d.due,"debt","Dette à régler aujourd’hui",d.name+" — "+fmt(d.amt)+".","debt",0);
    else if(n<=3)add("debt-"+d.id+"-soon-"+d.due,"debt","Échéance proche",d.name+" — dans "+n+" jour(s), "+fmt(d.amt)+".","debt",1);
  });
  (S.rm||[]).filter(r=>!r.done&&r.d).forEach(r=>{
    const n=dayDiff(r.d),when=r.h?" à "+r.h:"";
    if(n<0)add("reminder-"+r.id,"reminder","Rappel en retard",(r.t||"Rappel")+when+" — prévu le "+dlab(r.d)+".","reminder",0);
    else if(n===0)add("reminder-"+r.id,"reminder",r.ty==="rdv"?"Rendez-vous aujourd’hui":"Rappel aujourd’hui",(r.t||"Rappel")+when,"reminder",0);
    else if(n<=3)add("reminder-"+r.id,"reminder",r.ty==="rdv"?"Rendez-vous à venir":"Rappel à venir",(r.t||"Rappel")+" — dans "+n+" jour(s)"+when,"reminder",1);
  });
  (S.fx||[]).filter(f=>f.k==="m").forEach(f=>{
    const due=nxt(f),n=Math.round((due-pd(today))/864e5);
    if(n>=0&&n<=2)add("fixed-"+f.id+"-"+ymd(due),"deadline","Paiement à prévoir",f.name+" — "+(n===0?"aujourd’hui":n===1?"demain":"dans 2 jours")+".","history",1);
  });
  const kmToday=(S.km||{})[today];
  if(now.getHours()>=5&&now.getHours()<=11&&(!kmToday||!kmToday.s)){
    add("mileage-"+today,"mileage","Avant de commencer ta journée","Pense à relever le kilométrage de départ de ton véhicule.","km",1);
  }
  Object.keys(S.km||{}).forEach(d=>{
    const k=S.km[d]||{};
    if(k.s&&k.e&&k.e<k.s)add("km-order-"+d,"anomaly","Kilométrage incohérent","Le kilométrage de fin est inférieur au kilométrage de départ ("+dlab(d)+").","km",0);
    if(k.s&&k.e&&k.e-k.s>800)add("km-distance-"+d,"anomaly","Distance inhabituelle","Plus de 800 km enregistrés sur la journée du "+dlab(d)+". Vérifie le relevé.","km",1);
  });
  const seen=new Set();
  (S.entries||[]).forEach(e=>{
    const amount=e.t==="y"?ygain(e):e.t==="h"?(e.pc||0):e.amt||0;
    if(!e.date||amount<=0)return;
    const key=[e.date,e.t,e.cat||e.pf||"",amount].join("|");
    if(seen.has(key))add("duplicate-"+key,"anomaly","Opérations possiblement en double","Deux opérations semblables sont enregistrées le "+dlab(e.date)+". Vérifie l’historique.","history",1);
    seen.add(key);
  });
  const dismissed=new Set(notifDismissed());
  return out.filter(x=>!dismissed.has(x.id)).sort((a,b)=>a.priority-b.priority||a.id.localeCompare(b.id));
}
function notifBadge(){
  const read=new Set(notifReadIds()),count=notifs.filter(x=>!read.has(x.id)).length,d=document.getElementById("notifDot");
  if(d){d.hidden=!count;d.textContent=count>9?"9+":String(count)}
}
function notifRender(){
  let p=document.getElementById("notifPanel");
  if(!p){p=document.createElement("div");p.id="notifPanel";document.body.appendChild(p)}
  const read=new Set(notifReadIds());
  const list=notifs.length?notifs.map(n=>'<article class="ft-notif '+(read.has(n.id)?"":"unread")+'"><div class="ft-notif-head"><span class="ft-notif-type '+esc(n.type)+'">'+esc(n.title)+'</span><small>'+(n.type==="mileage"?"Aujourd’hui":n.type==="reminder"?"Rappel":n.type==="debt"?"Dette":n.type==="deadline"?"Échéance":"Vérification")+'</small></div><p>'+esc(n.body)+'</p><div class="ft-notif-actions"><button type="button" data-a="notifgo" data-v="'+esc(n.action)+'" data-id="'+esc(n.id)+'">Ouvrir</button><button type="button" data-a="notifdismiss" data-id="'+esc(n.id)+'">Ignorer</button></div></article>').join(""):'<div class="ft-notif-empty"><span>✓</span><b>Tout est à jour</b><p>Aucune notification pour le moment.</p></div>';
  p.innerHTML='<div class="ft-notif-backdrop" data-a="notifclose"></div><section class="ft-notif-panel" role="dialog" aria-label="Centre de notifications"><header><div><h2>Notifications</h2><p>'+notifs.length+' élément(s) à suivre</p></div><button type="button" data-a="notifclose" aria-label="Fermer">×</button></header><div class="ft-notif-list">'+list+'</div><footer><button type="button" data-a="notifreadall">Tout marquer comme lu</button><button type="button" data-a="notifclose">Fermer</button></footer></section>';
  p.hidden=false;notifPanelOpen=true;
}
function notifClose(){const p=document.getElementById("notifPanel");if(p)p.hidden=true;notifPanelOpen=false}
function notifOpen(){notifs=getFinTrackAlerts();notifRender();notifBadge()}
function loadNotifs(){notifs=getFinTrackAlerts();notifBadge();if(notifPanelOpen)notifRender()}
function primeFinTrackAlertBaseline(){
  notifs=getFinTrackAlerts();
  const ids=notifs.map(x=>x.id);
  if(LS(NK+"_seen")===null)LS(NK+"_seen",JSON.stringify(ids));
  notifBadge();
}
async function sendFinTrackSystemNotification(n){
  if(!("Notification" in window)||Notification.permission!=="granted")return;
  const silent=!!S.settings.notifSilent,vibrate=S.settings.notifVibrate!==false;
  const options={body:n.body,tag:"fintrack-"+n.id,icon:"icon-192.png",silent,vibrate:(!silent&&vibrate)?[180,90,180]:[],data:{url:"./"}};
  try{
    if("serviceWorker" in navigator){
      const reg=await navigator.serviceWorker.ready;
      await reg.showNotification(n.title,options);
    }else new Notification(n.title,options);
  }catch(e){try{new Notification(n.title,options)}catch(err){}}
}
function scanFinTrackAlerts(){
  if(!cloudUser){notifs=[];notifBadge();return;}
  const current=getFinTrackAlerts(),ids=current.map(x=>x.id);
  let previous=[];try{previous=JSON.parse(LS(NK+"_seen")||"[]");if(!Array.isArray(previous))previous=[]}catch(e){}
  if(LS(NK+"_seen")!==null){
    current.forEach(n=>{if(!previous.includes(n.id)&&n.type!=="reminder")sendFinTrackSystemNotification(n)});
  }
  LS(NK+"_seen",JSON.stringify(ids.slice(-300)));
  notifs=current;notifBadge();if(notifPanelOpen)notifRender();
}
document.getElementById("notifBtn")?.addEventListener("click",notifOpen);
bindNoteSearch();
document.addEventListener("keydown",ev=>{if(ev.key==="Escape")notifClose()});
document.addEventListener("visibilitychange",()=>{if(!document.hidden){loadNotifs();checkDueFinTrackReminders();retryFinTrackCloud()}});
window.addEventListener("focus",()=>{retryFinTrackCloud();checkDueFinTrackReminders();scanFinTrackAlerts()});
setInterval(loadNotifs,60000);
notifBadge();
window.addEventListener("online",()=>{fintrackCheckInactivity();retryFinTrackCloud();loadNotifs()});
window.addEventListener("offline",()=>{cloudStatus("Hors connexion — données conservées sur cet appareil")});
setInterval(()=>{
  if(navigator.onLine!==false){if(cloudReady&&LS(KEY+"_dirty")==="1")syncCloudNow();else if(!cloudReady)retryFinTrackCloud();}
  checkDueFinTrackReminders();scanFinTrackAlerts();
},45000);


