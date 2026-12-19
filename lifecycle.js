/* ===== Notifications locales des rappels ===== */
async function requestFinTrackNotifications(){
  if(!("Notification" in window)){toast("Les notifications ne sont pas prises en charge par ce navigateur.");return;}
  try{
    const permission=await Notification.requestPermission();
    if(permission==="granted"){toast("Notifications autorisées.");checkDueFinTrackReminders();}
    else toast("Autorisation de notification refusée. Vérifie les réglages Android et Chrome.");
  }catch(e){console.error("Notification permission",e);toast("Impossible d’activer les notifications.");}
}
function checkDueFinTrackReminders(){
  if(!cloudUser||!Array.isArray(S.rm)||!("Notification" in window)||Notification.permission!=="granted")return;
  let sent=[];try{sent=JSON.parse(LS(KEY+"_reminder_notified")||"[]");if(!Array.isArray(sent))sent=[];}catch(e){sent=[];}
  const now=Date.now();let changed=false;
  S.rm.forEach(r=>{
    if(!r||r.done||!r.d||!r.h||sent.includes(String(r.id)))return;
    if(FTAlarm.native()&&r.as==="native"&&fintrackAlarmIds().includes(String(r.id)))return;
    const due=new Date(r.d+"T"+r.h+":00").getTime();
    if(!Number.isFinite(due)||due>now||now-due>24*60*60*1000)return;
    const contact=S.ct.find(c=>String(c.id)===String(r.cid));
    const title=r.ty==="rdv"?"Rendez-vous FinTrack":"Rappel FinTrack";
    const body=(r.t||"Rappel prévu")+(contact?" — "+(contact.name||contact.tel):"");
    const silent=!!S.settings.notifSilent,vibrate=S.settings.notifVibrate!==false;
    const opts={body,tag:"fintrack-reminder-"+r.id,icon:"icon-192.png",silent:silent,vibrate:(!silent&&vibrate)?[180,90,180]:[],data:{url:"./"}};
    if(navigator.serviceWorker&&navigator.serviceWorker.ready){navigator.serviceWorker.ready.then(reg=>reg.showNotification(title,opts)).catch(()=>{try{new Notification(title,opts)}catch(e){}});}
    else{try{new Notification(title,opts)}catch(e){}}
    sent.push(String(r.id));changed=true;
  });
  if(changed)LS(KEY+"_reminder_notified",JSON.stringify(sent.slice(-300)));
}

/* ===== Alarme du téléphone =====
   Android natif (Capacitor + plugin FinTrackAlarm) : vraie alarme système, confirmée par le plugin.
   Navigateur/PWA : seul ACTION_SET_ALARM est possible (24 h max, sans confirmation, sans annulation). */
const fintrackDue=r=>r&&r.d&&r.h?new Date(r.d+"T"+r.h+":00").getTime():NaN; // heure locale de l'appareil
const FTAlarm={
  native(){try{return !!(window.Capacitor&&window.Capacitor.isNativePlatform&&window.Capacitor.isNativePlatform()&&window.Capacitor.Plugins&&window.Capacitor.Plugins.FinTrackAlarm)}catch(e){return false}},
  p(){return window.Capacitor.Plugins.FinTrackAlarm}
};
const FT_ALARM_KEY=KEY+"_alarms_here";
const fintrackAlarmIds=()=>{try{const a=JSON.parse(LS(FT_ALARM_KEY)||"[]");return Array.isArray(a)?a.map(String):[]}catch(e){return[]}};
const fintrackAlarmIdsSet=a=>LS(FT_ALARM_KEY,JSON.stringify([...new Set(a.map(String))].slice(-300)));
async function fintrackAlarmCancel(r){
  if(!r)return;
  const id=String(r.id);
  if(r.as==="native"||fintrackAlarmIds().includes(id)){
    if(FTAlarm.native()){
      try{await FTAlarm.p().cancel({id});fintrackAlarmIdsSet(fintrackAlarmIds().filter(x=>x!==id))}
      catch(e){console.error("alarm cancel",e);toast("L’alarme Android n’a pas pu être annulée.")}
    }
  }else if(r.as==="clock")toast("Supprime aussi l’alarme correspondante dans l’application Horloge.");
}
function fintrackAlarmReconcile(){
  if(!FTAlarm.native())return;
  const live=new Set((S.rm||[]).filter(r=>r&&!r.done&&r.alarm).map(r=>String(r.id)));
  fintrackAlarmIds().filter(id=>!live.has(id)).forEach(id=>{
    FTAlarm.p().cancel({id}).then(()=>fintrackAlarmIdsSet(fintrackAlarmIds().filter(x=>x!==id))).catch(e=>console.error("alarm reconcile",e));
  });
}
async function fintrackAlarmFlow(r){
  const set=patch=>{if(!canWrite())return;const x=S.rm.find(y=>y.id===r.id);if(x){Object.assign(x,patch);save()}};
  const prev=r.as,prevAt=r.ah;
  if(!r.alarm){if(prev||fintrackAlarmIds().includes(String(r.id)))await fintrackAlarmCancel(r);set({as:"",ah:""});return}
  if(!r.h){set({alarm:true,as:"failed",ah:""});toast("Alarme obligatoire : ajoute une heure pour programmer l’alarme.");return}
  const due=fintrackDue(r),now=Date.now(),when=r.d+" "+r.h;
  if(!(due>now)){set({alarm:true,as:"failed",ah:""});toast("L’heure choisie est déjà passée. Modifie l’heure pour programmer l’alarme.");return}
  if(FTAlarm.native()){
    try{
      const pl=FTAlarm.p();
      let c=await pl.check();
      if(!c.notifications){c=await pl.requestPermissions()}
      const res=await pl.schedule({id:String(r.id),epochMs:due,title:(r.ty==="rdv"?"Rendez-vous : ":"Rappel : ")+r.t,body:r.n||""});
      if(!res||res.scheduled!==true)throw new Error((res&&res.error)||"Android a refusé l’alarme");
      fintrackAlarmIdsSet(fintrackAlarmIds().concat(String(r.id)));
      set({as:"native",ah:when});
      toast("Alarme Android programmée ✓ "+when+(res.warning?" — "+res.warning:""));
    }catch(e){
      console.error("alarm schedule",e);
      set({alarm:true,as:"failed",ah:""});
      toast("ATTENTION : l’alarme obligatoire n’a pas pu être programmée : "+(e&&e.message?e.message:"erreur Android")+". Vérifie les autorisations du téléphone.");
    }
    return;
  }
  if(!/Android/i.test(navigator.userAgent)){set({alarm:true,as:"failed",ah:""});toast("L’alarme obligatoire nécessite un appareil Android compatible.");return}
  if(due-now>24*3600*1000){set({alarm:true,as:"failed",ah:""});toast("Depuis le navigateur, l’Horloge ne peut programmer que les prochaines 24 heures. L’alarme obligatoire reste à programmer.");return}
  const d=new Date(due),msg=(r.ty==="rdv"?"Rendez-vous : ":"Rappel : ")+r.t;
  const intent="intent:#Intent;action=android.intent.action.SET_ALARM;S.android.intent.extra.alarm.MESSAGE="+encodeURIComponent(msg)+";i.android.intent.extra.alarm.HOUR="+d.getHours()+";i.android.intent.extra.alarm.MINUTES="+d.getMinutes()+";end";
  set({as:"clock",ah:when});
  if(prev==="clock"&&prevAt&&prevAt!==when)toast("Ancienne alarme Horloge à supprimer manuellement.");
  toast("Horloge ouverte : vérifie que l’alarme est bien créée (FinTrack ne peut pas le confirmer depuis le navigateur).");
  try{window.location.href=intent}catch(e){set({alarm:true,as:"failed",ah:""});toast("Impossible d’ouvrir Horloge. L’alarme obligatoire reste à programmer.")}
}

/* ===== Déconnexion automatique après 15 minutes d'inactivité ===== */
const FINTRACK_IDLE_LIMIT=15*60*1000;
const FINTRACK_IDLE_KEY=KEY+"_last_activity";
let fintrackLastActivity=(()=>{const v=Number(LS(FINTRACK_IDLE_KEY));return Number.isFinite(v)&&v>0?v:Date.now()})();
let fintrackLastPersist=0,fintrackIdleLoggingOut=false,fintrackBootDone=false;
function fintrackMarkActivity(){
  if(!cloudUser||fintrackIdleLoggingOut)return;
  fintrackLastActivity=Date.now();
  if(fintrackLastActivity-fintrackLastPersist>=5000){LS(FINTRACK_IDLE_KEY,String(fintrackLastActivity));fintrackLastPersist=fintrackLastActivity;}
}
function fintrackClearLocalAuthToken(){
  try{const keys=[];for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k&&/^sb-.*-auth-token$/.test(k))keys.push(k)}keys.forEach(k=>localStorage.removeItem(k));}catch(e){console.warn("FinTrack local auth cleanup",e)}
}
function fintrackFinishLocalLogout(){
  cloudUser=null;cloudReady=false;cloudStartedFor=null;cloudStarting=false;
  LS(FINTRACK_IDLE_KEY,null);fintrackLastActivity=Date.now();fintrackLastPersist=0;
  const password=document.getElementById("authPassword");if(password)password.value="";
  showAuth(true);cloudStatus("",false);loadNotifs();notifClose();
}
async function fintrackCheckInactivity(){
  if(!cloudUser||fintrackIdleLoggingOut)return;
  if(Date.now()-fintrackLastActivity<FINTRACK_IDLE_LIMIT)return;
  fintrackIdleLoggingOut=true;
  try{
    if(navigator.onLine!==false&&cloudReady&&LS(KEY+"_dirty")==="1"){
      if(cloudTimer){clearTimeout(cloudTimer);cloudTimer=null}
      await Promise.race([syncCloudNow(),new Promise(resolve=>setTimeout(resolve,4000))]);
    }
  }catch(e){console.warn("FinTrack: sauvegarde avant expiration",e)}
  try{
    if(sbClient&&sbClient.auth){const {error}=await sbClient.auth.signOut({scope:"local"});if(error)throw error;}
    else fintrackClearLocalAuthToken();
  }catch(error){console.error("FinTrack auto logout:",error);fintrackClearLocalAuthToken()}
  fintrackFinishLocalLogout();
  authMessage("Votre session a expiré après 15 minutes d’inactivité. Reconnectez-vous.");
  fintrackIdleLoggingOut=false;
}
["click","keydown","input","change","touchstart","pointerdown","wheel","scroll"].forEach(ev=>{
  document.addEventListener(ev,fintrackMarkActivity,{passive:true,capture:true});
});
setInterval(fintrackCheckInactivity,5000);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)fintrackCheckInactivity()});
window.addEventListener("focus",fintrackCheckInactivity);
window.addEventListener("pageshow",fintrackCheckInactivity);


/* Modales intégrées (confirmation / saisie) + confirmation de sortie */
let ftPendingDialogAction="exit",ftModalResolve=null,ftModalMode="confirm";
function ftTrText(s){const tx=String(s||"");return (typeof LANG!=="undefined"&&LANG==="en"&&typeof TR==="function")?tx.split("\n").map(TR).join("\n"):tx}
function ftModalOpen({title,message,okLabel,cancelLabel,danger,prompt,defaultValue,placeholder}){
  const d=document.getElementById("ftExitConfirm");
  if(!d)return Promise.resolve(prompt?null:false);
  if(ftModalResolve){const prev=ftModalResolve;ftModalResolve=null;prev(ftModalMode==="prompt"?null:false)}
  ftPendingDialogAction="modal";ftModalMode=prompt?"prompt":"confirm";
  document.getElementById("ftExitTitle").textContent=ftTrText(title||"Confirmation");
  document.getElementById("ftExitMessage").textContent=ftTrText(message||"");
  const inp=document.getElementById("ftModalInput");
  if(inp){inp.hidden=!prompt;if(prompt){inp.value=defaultValue!=null?String(defaultValue):"";inp.placeholder=ftTrText(placeholder||"")}}
  const no=document.getElementById("ftExitNo"),yes=document.getElementById("ftExitYes");
  if(no)no.textContent=ftTrText(cancelLabel||"Annuler");
  if(yes){yes.textContent=ftTrText(okLabel||"Confirmer");yes.disabled=false;yes.classList.toggle("danger",!!danger)}
  ftExitDialogOpen=true;d.hidden=false;
  if(prompt&&inp)setTimeout(()=>{inp.focus();inp.select()},10);else no?.focus();
  return new Promise(resolve=>{ftModalResolve=resolve});
}
function ftModalConfirm(opts){return ftModalOpen(Object.assign({},opts,{prompt:false}))}
function ftModalPrompt(opts){return ftModalOpen(Object.assign({},opts,{prompt:true}))}
function ftResolveModal(confirmed){
  const cb=ftModalResolve;ftModalResolve=null;
  const mode=ftModalMode,inp=document.getElementById("ftModalInput");
  const val=inp?inp.value:"";
  ftHideExitDialog();
  if(cb)cb(mode==="prompt"?(confirmed?val:null):!!confirmed);
}
function ftShowExitDialog(){
  const d=document.getElementById("ftExitConfirm");if(!d)return;
  ftPendingDialogAction="exit";ftModalMode="confirm";
  const inp=document.getElementById("ftModalInput");if(inp)inp.hidden=true;
  document.getElementById("ftExitYes")?.classList.remove("danger");
  document.getElementById("ftExitTitle").textContent="Quitter FinTrack ?";
  document.getElementById("ftExitMessage").textContent="Souhaitez-vous quitter l’application ? Votre compte restera connecté. Vous pourrez reprendre votre activité lors de votre prochaine ouverture de FinTrack.";
  document.getElementById("ftExitNo").textContent="Rester";
  document.getElementById("ftExitYes").textContent="Quitter";
  ftExitDialogOpen=true;d.hidden=false;document.getElementById("ftExitNo")?.focus();
}
function ftShowLogoutDialog(){
  const d=document.getElementById("ftExitConfirm");if(!d)return;
  ftPendingDialogAction="logout";ftModalMode="confirm";
  const inp=document.getElementById("ftModalInput");if(inp)inp.hidden=true;
  document.getElementById("ftExitYes")?.classList.remove("danger");
  document.getElementById("ftExitTitle").textContent="Voulez-vous vraiment vous déconnecter ?";
  document.getElementById("ftExitMessage").textContent="Votre session FinTrack sera fermée. Vous devrez vous reconnecter pour accéder à votre compte.";
  document.getElementById("ftExitNo").textContent="Annuler";
  document.getElementById("ftExitYes").textContent="Se déconnecter";
  ftExitDialogOpen=true;d.hidden=false;document.getElementById("ftExitNo")?.focus();
}
function ftHideExitDialog(){
  const d=document.getElementById("ftExitConfirm");if(d)d.hidden=true;
  const inp=document.getElementById("ftModalInput");if(inp)inp.hidden=true;
  document.getElementById("ftExitYes")?.classList.remove("danger");
  ftExitDialogOpen=false;ftPendingDialogAction="exit";ftModalMode="confirm";
}
function ftCloseInternalLayer(){
  const n=document.getElementById("noteSearchPanel");
  if(n&&!n.hidden){noteSearchClose();return true}
  if(typeof notifPanelOpen!=="undefined"&&notifPanelOpen){notifClose();return true}
  if(sh){sh=null;render();return true}
  if(ps){ps=false;render();return true}
  if(dsh){dsh=false;render();return true}
  if(rbs){rbs=false;render();return true}
  if(esb){esb=false;render();return true}
  if(rmb){rmb=false;render();return true}
  if(hpb){hpb=false;render();return true}
  if(kmb){kmb=false;render();return true}
  if(lg){lg=null;render();return true}
  return false;
}
function ftHandleAndroidBack(){
  if(ftExitDialogOpen){if(ftPendingDialogAction==="modal")ftResolveModal(false);else ftHideExitDialog();return}
  if(ftCloseInternalLayer())return;
  if(ftNavStack.length){
    tab=ftNavStack.pop();lg=null;ps=false;dsh=false;rbs=false;esb=false;rmb=false;hpb=false;kmb=false;
    render();return;
  }
  ftShowExitDialog();
}
document.getElementById("ftExitNo")?.addEventListener("click",()=>{
  if(ftPendingDialogAction==="modal"){ftResolveModal(false);return;}
  ftHideExitDialog();
});
document.getElementById("ftExitConfirm")?.addEventListener("click",ev=>{
  if(ev.target!==ev.currentTarget)return;
  if(ftPendingDialogAction==="modal")ftResolveModal(false);else ftHideExitDialog();
});
document.getElementById("ftModalInput")?.addEventListener("keydown",ev=>{
  if(ev.key==="Enter"){ev.preventDefault();if(ftPendingDialogAction==="modal")ftResolveModal(true)}
});
document.addEventListener("keydown",ev=>{
  if(ev.key==="Escape"&&ftExitDialogOpen){if(ftPendingDialogAction==="modal")ftResolveModal(false);else ftHideExitDialog()}
});
document.getElementById("ftExitYes")?.addEventListener("click",()=>{
  if(ftPendingDialogAction==="modal"){ftResolveModal(true);return;}
  if(ftPendingDialogAction==="logout"){ftPerformManualLogout();return;}
  ftHideExitDialog();
  // Une sortie volontaire ne doit jamais appeler signOut ni effacer la session.
  // Dans le futur conteneur Android Capacitor, App.exitApp() ferme réellement l'activité.
  let closeRequested=false;
  try{
    const cap=window.Capacitor;
    const appPlugin=cap&&cap.isNativePlatform&&cap.isNativePlatform()&&cap.Plugins&&cap.Plugins.App;
    if(appPlugin&&typeof appPlugin.exitApp==="function"){appPlugin.exitApp();closeRequested=true;return;}
  }catch(e){console.warn("FinTrack: fermeture Capacitor indisponible",e)}
  try{
    if(navigator.app&&typeof navigator.app.exitApp==="function"){navigator.app.exitApp();closeRequested=true;return;}
  }catch(e){console.warn("FinTrack: fermeture Cordova indisponible",e)}
  // Un onglet/PWA Chrome ne peut pas être fermé de force par son propre JavaScript.
  // On tente la fermeture standard sans déconnecter ni toucher à la session.
  try{window.open("","_self");window.close();}catch(e){console.warn("FinTrack: fermeture navigateur refusée",e)}
  if(!closeRequested){
    toast("Le navigateur Android bloque la fermeture forcée de cette fenêtre. La session reste connectée. Pour une fermeture réelle depuis FinTrack, l’application doit être exécutée dans un conteneur Android natif disposant de la commande de sortie.");
  }
});
try{history.pushState({fintrackExitGuard:true},"",location.href)}catch(e){}
window.addEventListener("popstate",()=>{
  if(ftExitConfirmed){ftExitConfirmed=false;return;}
  ftHandleAndroidBack();
  try{history.pushState({fintrackExitGuard:true},"",location.href)}catch(e){}
});

// Initialisation après le premier affichage de l'application.
initCloud();
checkDueFinTrackReminders();

