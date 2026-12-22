"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { clearOfflineWorkspace, enqueueOfflineOperation, readOfflineQueue, readOfflineWorkspace, removeOfflineOperation, requestOfflineBackgroundSync, saveOfflineWorkspace, type OfflineOperation } from "@/lib/offline";
import {
  Activity, AlertTriangle, ArrowDownRight, ArrowLeft, ArrowRight, BarChart3, Bell, Calculator, Check, ChefHat,
  ChevronDown, CircleDollarSign, Clock3, Coffee, CreditCard, LayoutDashboard,
  LogOut, Minus, Nfc, Package, Pencil, Plus, Printer, RefreshCw, Search, Settings, ShieldCheck, Trash2, Download,
  ShoppingBag, ShoppingCart, Table2, Users, Utensils, Wallet, X, Zap
} from "lucide-react";

type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }> };
type AnyRow = Record<string, any>;
type Tab = "pos" | "kitchen" | "cashier" | "reports" | "manage";
type Product = { id:string; category_id:string|null; name:string; sku?:string; price:string|number; cost_price?:string|number; batch_number?:string; expires_on?:string|null; station:string; track_stock:boolean; stock_qty:string|number; available:boolean; expired?:boolean };
type Item = { id:string; productId:string|null; name:string; price:string|number; qty:string|number; note:string; status:string; plate:number; paid:boolean };
type Order = { id:string; table_id:string|null; table_label:string|null; order_type:string; customer_name:string; note:string; created_at:string; updated_at:string; items:Item[] };

const money = (value:number|string|undefined,currency="NGN") => { try{return new Intl.NumberFormat("en-NG",{style:"currency",currency,minimumFractionDigits:0,maximumFractionDigits:2}).format(Number(value||0));}catch{return "NGN "+Number(value||0).toLocaleString("en-NG");} };
const dateTime = (value?:string) => value ? new Date(value).toLocaleTimeString("en-NG",{hour:"2-digit",minute:"2-digit"}) : "";
const statusTone = (status:string) => status==="ready"?"ready":status==="cooking"?"cooking":status==="served"?"served":"pending";
const ageLabel = (value?:string) => { if(!value)return "Just now"; const mins=Math.max(0,Math.floor((Date.now()-new Date(value).getTime())/60000)); return mins<1?"Just now":mins<60?`${mins} min ago`:`${Math.floor(mins/60)}h ${mins%60}m`; };
const escapeHtml=(v:unknown)=>String(v??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll("\"","&quot;").replaceAll("'","&#39;");

const isNetworkFailure=(error:unknown)=>typeof navigator!=="undefined"&&(!navigator.onLine||error instanceof TypeError||/failed to fetch|networkerror|load failed|network request/i.test(error instanceof Error?error.message:String(error)));

async function api(path:string, options:RequestInit={}) {
  const response = await fetch("/api/"+path,{...options,headers:{"Content-Type":"application/json",...(options.headers||{})},cache:"no-store"});
  const data = await response.json().catch(()=>({error:"The server returned an unreadable response."}));
  if (!response.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

function BrandMark(){return <span className="brand-mark" aria-label="Restora"><svg viewBox="0 0 48 48" role="img" aria-hidden="true"><path d="M13 36V12h12c6.5 0 10 3.1 10 8.2S31.5 29 25 29H13m12 0 10 8" fill="none" stroke="currentColor" strokeWidth="4.2" strokeLinecap="square" strokeLinejoin="round"/><circle cx="35" cy="12" r="3.2" fill="#ff765d"/></svg></span>}
function PencilIcon(){return <Pencil size={15}/>}
function TrashIcon(){return <Trash2 size={15}/>}
const roleName=(role:string)=>role==="owner"?"Director":role==="admin"?"Admin":role==="manager"?"Manager":role==="waiter"?"Sales staff":role==="kitchen"?"Kitchen staff":role==="cashier"?"Cashier":role;
function Button({children,onClick,kind="primary",disabled=false,className=""}:{children:React.ReactNode;onClick?:()=>void;kind?:"primary"|"ghost"|"soft"|"danger";disabled?:boolean;className?:string}){
  return <button disabled={disabled} className={"btn "+kind+" "+className} onClick={onClick}>{children}</button>
}
function Modal({title,subtitle,onClose,children}:{title:string;subtitle?:string;onClose:()=>void;children:React.ReactNode}){
  const titleId=useId();
  const subtitleId=useId();
  const panelRef=useRef<HTMLElement|null>(null);
  const closeRef=useRef(onClose);
  closeRef.current=onClose;
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null;
    const panel=panelRef.current;
    const focusable=()=>Array.from(panel?.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')||[]);
    const first=focusable()[0];
    (first||panel)?.focus();
    const onKeyDown=(event:KeyboardEvent)=>{
      if(event.key==="Escape"){event.preventDefault();closeRef.current();return;}
      if(event.key!=="Tab")return;
      const items=focusable();
      if(!items.length){event.preventDefault();panel?.focus();return;}
      const firstItem=items[0],lastItem=items[items.length-1];
      if(event.shiftKey&&document.activeElement===firstItem){event.preventDefault();lastItem.focus();}
      else if(!event.shiftKey&&document.activeElement===lastItem){event.preventDefault();firstItem.focus();}
    };
    document.addEventListener("keydown",onKeyDown);
    return ()=>{document.removeEventListener("keydown",onKeyDown);previous?.focus?.();};
  },[]);
  return <div className="modal-backdrop" onMouseDown={(e)=>{if(e.target===e.currentTarget)onClose()}}><section ref={panelRef} className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={subtitle?subtitleId:undefined} tabIndex={-1}><div className="modal-head"><div><h2 id={titleId}>{title}</h2>{subtitle&&<p id={subtitleId}>{subtitle}</p>}</div><button className="icon-btn" aria-label="Close dialog" onClick={onClose}><X size={18}/></button></div>{children}</section></div>
}

export default function Home(){
  const [configured,setConfigured]=useState<boolean|null>(null);
  const [needsSetup,setNeedsSetup]=useState(false);
  const [session,setSession]=useState<AnyRow|null>(null);
  const [data,setData]=useState<AnyRow|null>(null);
  const [tab,setTab]=useState<Tab>("pos");
  const [loading,setLoading]=useState(true);
  const [connectionStatus,setConnectionStatus]=useState<"connected"|"offline">("connected");
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const [pendingSyncCount,setPendingSyncCount]=useState(0);
  const [syncingOffline,setSyncingOffline]=useState(false);
  const syncLock=useRef(false);
  const serviceWorkerReloaded=useRef(false);
  const [queryText,setQueryText]=useState("");
  const [category,setCategory]=useState("all");
  const [selectedTable,setSelectedTable]=useState<string|null>(null);
  const [cart,setCart]=useState<Array<{productId:string;name:string;price:number;qty:number;note:string;plate:number;station:string}>>([]);
  const [activePlate,setActivePlate]=useState(1);
  const [plateCount,setPlateCount]=useState(1);
  const [orderType,setOrderType]=useState("dine_in");
  const [customer,setCustomer]=useState("");
  const [orderNote,setOrderNote]=useState("");
  const [itemNote,setItemNote]=useState("");
  const [modal,setModal]=useState<"order"|"payment"|"product"|"category"|"table"|"staff"|"shift"|"receipt"|"settings"|"stock"|null>(null);
  const [activeOrder,setActiveOrder]=useState<Order|null>(null);
  const [payItems,setPayItems]=useState<string[]>([]);
  const [payValues,setPayValues]=useState({cash:"",transfer:"",pos:"",discount:"0",tip:"0"});
  const [payReceipt,setPayReceipt]=useState<AnyRow|null>(null);
  const [newProduct,setNewProduct]=useState({name:"",sku:"",price:"",costPrice:"0",batchNumber:"",expiresOn:"",categoryId:"",station:"General",trackStock:true,stockQty:"0"});
  const [editingProductId,setEditingProductId]=useState<string|null>(null);
  const [categoryForm,setCategoryForm]=useState({name:""});
  const [editingCategoryId,setEditingCategoryId]=useState<string|null>(null);
  const [tableForm,setTableForm]=useState({label:"",section:"Main floor",seats:"4"});
  const [editingTableId,setEditingTableId]=useState<string|null>(null);
  const [editingStaffId,setEditingStaffId]=useState<string|null>(null);
  const [settingsForm,setSettingsForm]=useState({name:"",phone:"",address:"",receiptFooter:"",taxRate:"0",serviceRate:"0",currency:"NGN",businessType:"restaurant",hasTables:false,lowStockThreshold:"5",prepMode:"made_to_order",kitchenOutput:"screen"});
  const [stockForm,setStockForm]=useState({productId:"",quantity:"",costPrice:"",supplier:"",reason:"Stock received"});
  const [newStaff,setNewStaff]=useState({name:"",username:"",role:"cashier",pin:""});
  const [setup,setSetup]=useState({restaurantName:"",businessType:"restaurant",hasTables:false,ownerName:"",username:"",password:"",email:"",phone:"",address:""});
  const [login,setLogin]=useState({username:"",secret:"",method:"password"});
  const [nfcListening,setNfcListening]=useState(false);
  const [nfcMessage,setNfcMessage]=useState("");
  const [showSignup,setShowSignup]=useState(false);
  const [recoveryEmail,setRecoveryEmail]=useState("");
  const [recoveryMode,setRecoveryMode]=useState<"login"|"request"|"reset">("login");
  const [resetToken,setResetToken]=useState("");
  const [newPassword,setNewPassword]=useState("");
  const [confirmPassword,setConfirmPassword]=useState("");
  const [recoveryMessage,setRecoveryMessage]=useState("");
  const [editingOrderId,setEditingOrderId]=useState<string|null>(null);
  const [shiftCounts,setShiftCounts]=useState({cash:"0",transfer:"0",pos:"0",note:""});
  const [theme,setTheme]=useState("dark");
  const [interfacePrefs,setInterfacePrefs]=useState({density:"comfortable",motion:"full",contrast:"soft",textSize:"normal",effects:"minimal"});
  const [devicePolicy,setDevicePolicy]=useState({accessMode:"hybrid",allowPersonalDevices:true,allowSharedDevices:true,requirePinOnShared:true,nfcEnabled:true,idleLockMinutes:5,sessionTimeoutMinutes:480,deviceProfiles:[{name:"Waiter station",ownership:"dedicated",role:"waiter"},{name:"Shared cashier",ownership:"shared",role:"cashier"},{name:"Kitchen display",ownership:"shared",role:"kitchen"}],rolePreferences:{waiter:"fast",cashier:"balanced",kitchen:"large",manager:"balanced",admin:"balanced",owner:"balanced"} as Record<string,string>});
  const [devicePolicyLoading,setDevicePolicyLoading]=useState(false);
  const [devicePolicySaving,setDevicePolicySaving]=useState(false);
  useEffect(()=>{
    try{
      const saved=localStorage.getItem("restora-interface-preferences-v1");
      if(saved){const parsed=JSON.parse(saved);setInterfacePrefs({density:parsed.density==="compact"?"compact":"comfortable",motion:parsed.motion==="reduced"?"reduced":"full",contrast:parsed.contrast==="standard"?"standard":"soft",textSize:parsed.textSize==="large"?"large":parsed.textSize==="small"?"small":"normal",effects:parsed.effects==="standard"?"standard":"minimal"});}
    }catch{}
  },[]);
  useEffect(()=>{
    if(!session||modal!=="settings")return;
    let cancelled=false;
    setDevicePolicyLoading(true);
    api("device-config").then(result=>{
      if(cancelled||!result.policy)return;
      const p=result.policy;
      setDevicePolicy({accessMode:p.access_mode||"hybrid",allowPersonalDevices:p.allow_personal_devices!==false,allowSharedDevices:p.allow_shared_devices!==false,requirePinOnShared:p.require_pin_on_shared!==false,nfcEnabled:p.nfc_enabled!==false,idleLockMinutes:Number(p.idle_lock_minutes??5),sessionTimeoutMinutes:Number(p.session_timeout_minutes??480),deviceProfiles:Array.isArray(p.device_profiles)?p.device_profiles:[],rolePreferences:p.role_preferences&&typeof p.role_preferences==="object"?p.role_preferences:{}});
    }).catch(e=>{if(!cancelled)setError(e instanceof Error?e.message:"Could not load device settings.")}).finally(()=>{if(!cancelled)setDevicePolicyLoading(false)});
    return()=>{cancelled=true};
  },[session,modal]);
  const saveDevicePolicy=async()=>{
    setDevicePolicySaving(true);setError("");
    try{await api("device-config",{method:"POST",body:JSON.stringify(devicePolicy)});notify("Device and staff access policy saved.");}
    catch(e){setError(e instanceof Error?e.message:"Could not save device policy.")}
    finally{setDevicePolicySaving(false)}
  };
  const addDeviceProfile=()=>setDevicePolicy(p=>({...p,deviceProfiles:[...p.deviceProfiles,{name:"New station",ownership:"shared",role:"all"}]}));
  const updateDeviceProfile=(index:number,key:string,value:string)=>setDevicePolicy(p=>({...p,deviceProfiles:p.deviceProfiles.map((profile:any,i:number)=>i===index?{...profile,[key]:value}:profile)}));
  const removeDeviceProfile=(index:number)=>setDevicePolicy(p=>({...p,deviceProfiles:p.deviceProfiles.filter((_:any,i:number)=>i!==index)}));
  useEffect(()=>{
    if(typeof document==="undefined")return;
    document.documentElement.dataset.restoraDensity=interfacePrefs.density;
    document.documentElement.dataset.restoraContrast=interfacePrefs.contrast;
    document.documentElement.dataset.restoraMotion=interfacePrefs.motion;
    document.documentElement.dataset.restoraText=interfacePrefs.textSize;
    document.documentElement.dataset.restoraEffects=interfacePrefs.effects;
    try{localStorage.setItem("restora-interface-preferences-v1",JSON.stringify(interfacePrefs));}catch{}
  },[interfacePrefs]);
  const [installPrompt,setInstallPrompt]=useState<InstallPromptEvent|null>(null);
  const [tableFilter,setTableFilter]=useState<"all"|"available"|"occupied"|"ready">("all");
  const [tableSearch,setTableSearch]=useState("");
  const [billSearch,setBillSearch]=useState("");

  const OFFLINE_CACHE_KEY="restora-offline-workspace-v1";
  const syncPendingOfflineOperations=useCallback(async()=>{
    if(typeof navigator!=="undefined"&&!navigator.onLine)return 0;
    if(syncLock.current)return 0;
    syncLock.current=true;
    setSyncingOffline(true);
    try{
      const pending=await readOfflineQueue();
      setPendingSyncCount(pending.length);
      let completed=0;
      for(const operation of pending){
        await api("offline-sync",{method:"POST",body:JSON.stringify({operation})});
        await removeOfflineOperation(operation.id);
        completed++;
        setPendingSyncCount(Math.max(0,pending.length-completed));
      }
      return completed;
    }finally{
      syncLock.current=false;
      setSyncingOffline(false);
    }
  },[]);
  const queueOfflineAction=async(kind:OfflineOperation["kind"],payload:Record<string,any>,operationId=crypto.randomUUID())=>{
    const queuedBefore=await readOfflineQueue();
    const operation:OfflineOperation={id:operationId,kind,payload,createdAt:Math.max(Date.now(),(queuedBefore[queuedBefore.length-1]?.createdAt||0)+1)};
    await enqueueOfflineOperation(operation);
    requestOfflineBackgroundSync().catch(()=>{});
    const queued=await readOfflineQueue();
    setPendingSyncCount(queued.length);
    return operation;
  };
  const loadOfflineWorkspace=async()=>{
    // IndexedDB is the primary store. Fall back independently to localStorage:
    // a browser can reject IndexedDB even while localStorage remains available.
    let saved:any=null;
    try{saved=await readOfflineWorkspace()}catch{}
    if(!saved){
      try{
        const raw=localStorage.getItem(OFFLINE_CACHE_KEY);
        if(raw){
          const legacy=JSON.parse(raw);
          if(legacy?.session&&legacy?.data&&legacy?.savedAt)saved={id:"current",session:legacy.session,data:legacy.data,savedAt:legacy.savedAt};
        }
      }catch{}
    }
    // Do not expire the last local copy just because the device was offline for a week.
    if(!saved?.session||!saved?.data||!saved?.savedAt)return false;
    try{
      setConfigured(true);setNeedsSetup(false);setSession(saved.session);setData(saved.data);
      setTab(saved.session.role==="kitchen"?"kitchen":"pos");setConnectionStatus("offline");
      const queued=await readOfflineQueue();setPendingSyncCount(queued.length);
      if(queued.length){
        const restoredData=JSON.parse(JSON.stringify(saved.data));
        for(const operation of queued){
          const p=operation.payload||{};
          if(operation.kind==="order_create"){
            if(!(restoredData.orders||[]).some((order:any)=>order.id===p.orderId)){
              restoredData.orders=[{
                id:p.orderId,table_id:p.tableId||null,table_label:p.tableId?String((restoredData.tables||[]).find((table:any)=>table.id===p.tableId)?.label||"Table"):null,
                order_type:p.orderType||"takeaway",customer_name:p.customerName||"",note:p.note||"",
                created_at:new Date(operation.createdAt).toISOString(),updated_at:new Date(operation.createdAt).toISOString(),
                items:(p.items||[]).map((item:any)=>({...item,paid:false,status:restoredData.restaurant?.prep_mode==="pre_prepared"?"ready":"pending"}))
              },...(restoredData.orders||[])];
            }
          }else if(operation.kind==="order_add_items"){
            restoredData.orders=(restoredData.orders||[]).map((order:any)=>order.id===p.orderId?{
              ...order,items:[...order.items,...(p.items||[]).filter((item:any)=>!order.items.some((existing:any)=>existing.id===item.id))]
            }:order);
          }else if(operation.kind==="item_status"){
            restoredData.orders=(restoredData.orders||[]).map((order:any)=>({...order,items:order.items.map((item:any)=>item.id===p.itemId?{...item,status:p.status}:item)}));
          }else if(operation.kind==="stock_adjust"){
            const product=(restoredData.products||[]).find((row:any)=>row.id===p.productId);
            if(product){
              product.track_stock=true;product.stock_qty=Math.max(0,Number(product.stock_qty)+Number(p.quantity));
              if(p.costPrice!==undefined&&p.costPrice!==null)product.cost_price=p.costPrice;
              restoredData.stockMovements=[{id:operation.id,movement_type:Number(p.quantity)>0?"purchase":"adjustment",quantity:Number(p.quantity),reason:p.reason||"",reference:p.supplier||"",created_at:new Date(operation.createdAt).toISOString(),product_name:product.name,staff_name:saved.session.name},...(restoredData.stockMovements||[])];
            }
          }else if(operation.kind==="payment_create"){
            const order=(restoredData.orders||[]).find((item:any)=>item.id===p.orderId);
            const pendingItems=(order?.items||[]).filter((item:any)=>p.itemIds?.includes(item.id)&&!item.paid);
            if(order&&pendingItems.length){
              order.items=order.items.map((item:any)=>p.itemIds?.includes(item.id)?{...item,paid:true}:item);
              for(const item of pendingItems){
                if(!item.productId)continue;
                const product=(restoredData.products||[]).find((row:any)=>row.id===item.productId);
                if(product?.track_stock)product.stock_qty=Math.max(0,Number(product.stock_qty)-Number(item.qty));
              }
              const summary=p.paymentSummary||{};
              restoredData.sales={...(restoredData.sales||{}),total:Number(restoredData.sales?.total||0)+Number(summary.due||0),count:Number(restoredData.sales?.count||0)+1};
            }
          }
        }
        setData(restoredData);
      }
      setError(queued.length
        ? "Offline mode: your saved workspace is ready. "+queued.length+" transaction(s) are waiting to sync."
        : "Offline mode: showing the latest saved workspace. Changes will sync when your connection returns.");
      return true;
    }catch{return false}
  };
  const loadBootstrap=useCallback(async()=>{
    // Restore the local workspace before making any request. This makes startup
    // independent of network latency and allows an installed app to open offline.
    let restored=false;
    try{restored=await loadOfflineWorkspace()}catch{}
    if(restored)setLoading(false);

    if(typeof navigator!=="undefined"&&!navigator.onLine){
      if(!restored){
        setConfigured(true);setNeedsSetup(false);setSession(null);setData(null);
        setConnectionStatus("offline");
        setError("This device has no saved Restora workspace yet. Connect to the internet once and sign in to make this workspace available offline.");
      }
      setLoading(false);
      return;
    }

    try{
      const [boot,me]=await Promise.all([api("bootstrap"),api("me")]);
      setConfigured(true);setNeedsSetup(!!boot.needsSetup);setConnectionStatus("connected");
      if(me.user){
        const fresh=await api("snapshot");setSession(fresh.user||me.user);setTab((fresh.user||me.user).role==="kitchen"?"kitchen":"pos");setData(fresh);
        await saveOfflineWorkspace(fresh.user||me.user,fresh);
        try{localStorage.setItem(OFFLINE_CACHE_KEY,JSON.stringify({session:fresh.user||me.user,data:fresh,savedAt:Date.now()}))}catch{}
      }else{
        // Keep the device cache for the next offline session, but require a live
        // sign-in when the server says this browser has no valid session cookie.
        setSession(null);setData(null);
      }
      setError("");
      const queued=await readOfflineQueue();setPendingSyncCount(queued.length);
    }catch(e){
      const message=e instanceof Error?e.message:"Unable to connect.";
      if(!restored&&isNetworkFailure(e)){
        setConfigured(true);setNeedsSetup(false);setSession(null);setData(null);
        setConnectionStatus("offline");
        setError("Restora is offline and this device has no saved workspace yet. Connect once and sign in to prepare it for offline use.");
      }else if(!restored){
        setConfigured(false);setConnectionStatus("offline");setData(null);setError(message);
      }else{
        setConnectionStatus("offline");
      }
    }finally{setLoading(false)}
  },[]);

  const refresh=useCallback(async()=>{
    if(!session)return;
    if(typeof navigator!=="undefined"&&!navigator.onLine){setConnectionStatus("offline");return;}
    try{
      await syncPendingOfflineOperations();
      const fresh=await api("snapshot");setData(fresh);if(fresh.user)setSession(fresh.user);
      setConnectionStatus("connected");
      await saveOfflineWorkspace(fresh.user||session,fresh);
      try{localStorage.setItem(OFFLINE_CACHE_KEY,JSON.stringify({session:fresh.user||session,data:fresh,savedAt:Date.now()}))}catch{}
      const queued=await readOfflineQueue();setPendingSyncCount(queued.length);
      if(!queued.length)setError("");
    }catch(e){
      const message=e instanceof Error?e.message:"Unable to refresh.";
      if(message.toLowerCase().includes("access has been disabled")||message.toLowerCase().includes("sign in to continue")){
        setConnectionStatus("connected");setSession(null);setData(null);setTab("pos");
        setError("Your session needs to be renewed before saved transactions can sync. Your offline queue has been kept on this device.");
      }else if(isNetworkFailure(e)){
        setConnectionStatus("offline");setError("");
      }else{
        setConnectionStatus("connected");setError(message+" Your remaining offline transactions are still saved on this device.");
      }
    }
  },[session,syncPendingOfflineOperations]);

  useEffect(()=>{
    loadBootstrap();
    if(!("serviceWorker" in navigator))return;
    let disposed=false;
    const reloadOnControllerChange=()=>{
      if(disposed||serviceWorkerReloaded.current)return;
      serviceWorkerReloaded.current=true;
      window.location.reload();
    };
    const updateServiceWorker=async()=>{
      try{
        const registration=await navigator.serviceWorker.register("/sw.js",{updateViaCache:"none"});
        if(disposed)return;
        // Force an update check when the app opens or connectivity returns.
        try{await registration.update()}catch{}
        if(registration.waiting)registration.waiting.postMessage({type:"SKIP_WAITING"});
      }catch{}
    };
    const onOnline=()=>{void updateServiceWorker()};
    const onVisible=()=>{if(document.visibilityState==="visible")void updateServiceWorker()};
    navigator.serviceWorker.addEventListener("controllerchange",reloadOnControllerChange);
    window.addEventListener("online",onOnline);
    document.addEventListener("visibilitychange",onVisible);
    void updateServiceWorker();
    return()=>{
      disposed=true;
      navigator.serviceWorker.removeEventListener("controllerchange",reloadOnControllerChange);
      window.removeEventListener("online",onOnline);
      document.removeEventListener("visibilitychange",onVisible);
    };
  },[loadBootstrap]);
  useEffect(()=>{
    const online=()=>{if(session)refresh();else loadBootstrap()};
    const offline=()=>{setConnectionStatus("offline");setError("")};
    window.addEventListener("online",online);window.addEventListener("offline",offline);
    return()=>{window.removeEventListener("online",online);window.removeEventListener("offline",offline)};
  },[session,refresh,loadBootstrap]);
  useEffect(()=>{
    if(!session||!data)return;
    saveOfflineWorkspace({id:String(session.id),name:String(session.name||""),role:String(session.role||"")},data).catch(()=>{});
    if(connectionStatus==="connected"){
      try{localStorage.setItem(OFFLINE_CACHE_KEY,JSON.stringify({session,data,savedAt:Date.now()}))}catch{}
    }
  },[session,data,connectionStatus]);

  useEffect(()=>{const params=new URLSearchParams(window.location.search);const token=params.get("reset");if(token){setResetToken(token);setRecoveryMode("reset");setRecoveryMessage("");}},[]);
  useEffect(()=>{const capture=(event:Event)=>{event.preventDefault();setInstallPrompt(event as InstallPromptEvent)};const installed=()=>setInstallPrompt(null);window.addEventListener("beforeinstallprompt",capture);window.addEventListener("appinstalled",installed);return()=>{window.removeEventListener("beforeinstallprompt",capture);window.removeEventListener("appinstalled",installed)}},[]);
  useEffect(()=>{const tap=(event:PointerEvent)=>{const target=event.target as HTMLElement|null;if(target?.closest("button,a,[role=button]")&&"vibrate" in navigator)navigator.vibrate?.(7)};document.addEventListener("pointerdown",tap,{passive:true});return()=>document.removeEventListener("pointerdown",tap)},[]);
  useEffect(()=>{if(!session)return;const timer=window.setInterval(refresh,5000);return()=>window.clearInterval(timer)},[session,refresh]);
  useEffect(()=>{if(!notice)return;const timer=window.setTimeout(()=>setNotice(""),2800);return()=>window.clearTimeout(timer)},[notice]);

  const role=String(session?.role||"");
  const restaurant=data?.restaurant||{};
  const formatMoney=(value:number|string|undefined)=>money(value,String(restaurant.currency||"NGN"));
  const businessType=String(restaurant.business_type||"restaurant");
  const isRestaurant=businessType==="restaurant";
  const hasTableService=isRestaurant&&restaurant.has_tables===true;
  const businessTypeLabel=({restaurant:"Restaurant",pharmacy:"Pharmacy",retail:"Retail store",supermarket:"Supermarket",other:"Business"} as Record<string,string>)[businessType]||"Business";
  const productLabel=isRestaurant?"Menu item":"Product";
  const productPlural=isRestaurant?"Menu & items":"Products & inventory";
  const roleLabel=role==="owner"?"Director":role==="admin"?"Admin":role.charAt(0).toUpperCase()+role.slice(1);

  const products:Product[]=data?.products||[];
  const categories:AnyRow[]=data?.categories||[];
  const tables:AnyRow[]=data?.tables||[];
  const orders:Order[]=data?.orders||[];
  const users:AnyRow[]=data?.users||[];
  const stockMovements:AnyRow[]=data?.stockMovements||[];
  const unpaid=(order:Order)=>order.items.filter(i=>!i.paid);
  const orderTotal=(order:Order)=>unpaid(order).reduce((sum,i)=>sum+Number(i.price)*Number(i.qty),0);
  const displayOrders=orders.filter(o=>unpaid(o).length>0);
  const occupiedTableIds=new Set(displayOrders.map(o=>o.table_id).filter(Boolean));
  const freeTableCount=tables.filter(t=>!occupiedTableIds.has(t.id)).length;
  const readyTableCount=tables.filter(t=>displayOrders.some(o=>o.table_id===t.id&&o.items.some(i=>!i.paid&&i.status==="ready"))).length;
  const visibleTables=tables.filter(t=>{
    const order=displayOrders.find(o=>o.table_id===t.id);
    const isOccupied=!!order;
    const hasReady=!!order?.items.some(i=>!i.paid&&i.status==="ready");
    const matchesFilter=tableFilter==="all"||(tableFilter==="available"&&!isOccupied)||(tableFilter==="occupied"&&isOccupied)||(tableFilter==="ready"&&hasReady);
    return matchesFilter&&(String(t.label||"")+" "+String(t.section||"")).toLowerCase().includes(tableSearch.trim().toLowerCase());
  });
  const filteredBills=displayOrders.filter(o=>(String(o.table_label||"Takeaway")+" "+String(o.customer_name||"Walk-in")).toLowerCase().includes(billSearch.trim().toLowerCase()));
  const kitchenOrders=displayOrders.filter(o=>o.items.some(i=>!i.paid&&["pending","cooking"].includes(i.status)));
  const readyCount=displayOrders.reduce((n,o)=>n+o.items.filter(i=>!i.paid&&i.status==="ready").length,0);
  const todaySales=Number(data?.sales?.total||0);
  const lowStockProducts=products.filter(p=>p.available&&p.track_stock&&Number(p.stock_qty)<=Number(restaurant.low_stock_threshold??5));
  const expiryWatchProducts=products.filter(p=>{
    if(!p.available||!p.expires_on)return false;
    const expiryDate=new Date(String(p.expires_on).slice(0,10)+"T00:00:00");
    const daysUntil=Math.ceil((expiryDate.getTime()-new Date().setHours(0,0,0,0))/86400000);
    return Number.isFinite(daysUntil)&&daysUntil<=30;
  });
  const readyOrders=displayOrders.filter(o=>o.items.some(i=>!i.paid&&i.status==="ready"));
  const selectedProducts=products.filter(p=>p.available&&!p.expired&&(!category||category==="all"||p.category_id===category)&&p.name.toLowerCase().includes(queryText.toLowerCase()));
  const canManage=["owner","admin","manager"].includes(role);
  const canViewFinancial=["owner","admin","manager","cashier"].includes(role);
  const nav: Array<{id:Tab;label:string;icon:any;roles:string[]}>=[
    {id:"pos" as Tab,label:isRestaurant?"Orders":"Sales",icon:ShoppingBag,roles:["owner","admin","manager","waiter","cashier"]},
    {id:"kitchen" as Tab,label:"Kitchen",icon:ChefHat,roles:["owner","admin","manager","waiter","kitchen"]},
    {id:"cashier" as Tab,label:isRestaurant?"Cashier":"Checkout",icon:Wallet,roles:["owner","admin","manager","cashier"]},
    {id:"reports" as Tab,label:"Reports",icon:BarChart3,roles:["owner","admin","manager","cashier"]},
    {id:"manage" as Tab,label:"Manage",icon:Settings,roles:["owner","admin","manager"]}
  ].filter(item=>item.roles.includes(role)&&(item.id!=="kitchen"||isRestaurant));
  const firstAvailableTab=nav[0]?.id||"pos";
  const currentTabAllowed=nav.some(item=>item.id===tab);
  useEffect(()=>{if(session&&!currentTabAllowed)setTab(firstAvailableTab)},[session,currentTabAllowed,firstAvailableTab]);

  const notify=(message:string)=>setNotice(message);
  const logout=async()=>{
    const queued=await readOfflineQueue();setPendingSyncCount(queued.length);
    if(queued.length){setError("You have "+queued.length+" unsynced offline transaction(s). Reconnect and sync before signing out so they are not left behind.");return;}
    try{await api("auth/logout",{method:"POST",body:"{}"})}catch{}
    try{localStorage.removeItem(OFFLINE_CACHE_KEY);await clearOfflineWorkspace()}catch{}
    setSession(null);setData(null);setTab("pos");setCart([]);
  };
  const installRestora=async()=>{if(!installPrompt)return;try{await installPrompt.prompt();const choice=await installPrompt.userChoice;if(choice.outcome==="accepted")setInstallPrompt(null)}catch{setError("Restora could not open the install prompt. Use your browser menu to install the app.")}};
  const finishSignIn=async(r:AnyRow)=>{
    const fresh=await api("snapshot");
    setSession(fresh.user||r.user);setData(fresh);setTab((fresh.user||r.user).role==="kitchen"?"kitchen":"pos");setConnectionStatus("connected");setNfcListening(false);setNfcMessage("");
    try{
      await saveOfflineWorkspace(fresh.user||r.user,fresh);
      try{localStorage.setItem(OFFLINE_CACHE_KEY,JSON.stringify({session:fresh.user||r.user,data:fresh,savedAt:Date.now()}))}catch{}
      await syncPendingOfflineOperations();
      const afterSync=await api("snapshot");setData(afterSync);
      await saveOfflineWorkspace(afterSync.user||fresh.user||r.user,afterSync);
      try{localStorage.setItem(OFFLINE_CACHE_KEY,JSON.stringify({session:afterSync.user||fresh.user||r.user,data:afterSync,savedAt:Date.now()}))}catch{}
    }catch(e){setError(e instanceof Error?e.message:"Some saved offline actions still need to sync.");}
    const queued=await readOfflineQueue();setPendingSyncCount(queued.length);
    notify("Welcome back, "+(r.user?.name||"team member"));
  };
  const requestPasswordReset=async()=>{
    setBusy(true);setError("");setRecoveryMessage("");
    try{const r=await api("auth/forgot-password",{method:"POST",body:JSON.stringify({email:recoveryEmail})});setRecoveryMessage(r.message||"Check your email for a password reset link.");}
    catch(e){setError(e instanceof Error?e.message:"Unable to request password reset.");}
    finally{setBusy(false)}
  };
  const submitNewPassword=async()=>{
    setBusy(true);setError("");setRecoveryMessage("");
    if(newPassword.length<8){setError("Your new password must be at least 8 characters.");setBusy(false);return;}
    if(newPassword!==confirmPassword){setError("The passwords do not match.");setBusy(false);return;}
    try{const r=await api("auth/reset-password",{method:"POST",body:JSON.stringify({token:resetToken,password:newPassword})});setRecoveryMessage(r.message);setRecoveryMode("login");setLogin(v=>({...v,secret:"",method:"password"}));window.history.replaceState({},document.title,window.location.pathname);}
    catch(e){setError(e instanceof Error?e.message:"Unable to reset password.");}
    finally{setBusy(false)}
  };
  const signIn=async()=>{
    setBusy(true);setError("");
    try{const r=await api("auth/login",{method:"POST",body:JSON.stringify(login)});await finishSignIn(r);}
    catch(e){setError(e instanceof Error?e.message:"Sign-in failed.");}
    finally{setBusy(false)}
  };
  const startNfcLogin=async()=>{
    const Reader=(window as any).NDEFReader;
    if(!Reader){setError("NFC scanning requires a compatible Android phone with NFC and Chrome. Enable NFC in your phone settings.");return;}
    setBusy(true);setError("");setNfcMessage("Hold your Restora staff card near the back of this phone.");
    try{
      const reader=new Reader();await reader.scan();setNfcListening(true);setNfcMessage("Ready to scan. Hold the staff card against the phone.");
      reader.onreading=async(event:any)=>{
        try{
          let token="";
          for(const record of event.message.records||[]){
            if(record.recordType!=="text")continue;
            const value=new TextDecoder().decode(record.data);
            if(value.startsWith("RESTORA_STAFF:")){token=value.slice("RESTORA_STAFF:".length).trim();break;}
          }
          if(!token){setError("This is not a Restora staff card. Try again or use your PIN.");return;}
          setBusy(true);const result=await api("auth/nfc-login",{method:"POST",body:JSON.stringify({token})});await finishSignIn(result);
        }catch(e){setError(e instanceof Error?e.message:"NFC sign-in failed.");setNfcListening(false);setNfcMessage("");}
        finally{setBusy(false)}
      };
      reader.onreadingerror=()=>setError("Could not read this card. Hold it still or use your PIN.");
    }catch(e){setNfcListening(false);setNfcMessage("");setError(e instanceof Error?e.message:"Could not start NFC. Check phone NFC settings and browser permissions.");}
    finally{setBusy(false)}
  };
  const manageNfcCard=async(staff:AnyRow)=>{
    const Reader=(window as any).NDEFReader;
    if(!Reader){setError("Card writing requires a compatible Android phone with NFC and Chrome. Enable NFC and open Restora in Chrome.");return;}
    if(staff.nfc_enabled){
      if(!window.confirm("Revoke this staff member's current NFC card? The card will stop signing in immediately."))return;
      setBusy(true);setError("");
      try{await api("staff/"+staff.id+"/nfc",{method:"PATCH",body:"{}"});await refresh();notify("NFC card revoked.");}
      catch(e){setError(e instanceof Error?e.message:"Could not revoke NFC card.");}
      finally{setBusy(false)}
      return;
    }
    if(!window.confirm("Issue a Restora NFC card for "+staff.name+"? Keep the card private. A standard NFC tag can be copied."))return;
    setBusy(true);setError("");
    try{
      const issued=await api("staff/"+staff.id+"/nfc",{method:"POST",body:"{}"});
      const writer=new Reader();await writer.write({records:[{recordType:"text",data:issued.format}]});
      await refresh();notify("NFC staff card issued and written successfully.");
    }catch(e){setError(e instanceof Error?e.message:"Could not write NFC card. The card may need to be held closer to the phone.");}
    finally{setBusy(false)}
  };
  const createRestaurant=async()=>{
    setBusy(true);setError("");
    try{const r=await api("setup",{method:"POST",body:JSON.stringify(setup)});const fresh=await api("snapshot");setSession(fresh.user||r.user);setNeedsSetup(false);setData(fresh);setConnectionStatus("connected");notify("Business workspace created.");}
    catch(e){setError(e instanceof Error?e.message:"Setup failed.");}
    finally{setBusy(false)}
  };
  const startOrder=(tableId:string|null,type="dine_in",orderId:string|null=null)=>{
    setSelectedTable(tableId);setOrderType(type);setEditingOrderId(orderId);setCart([]);setActivePlate(1);setPlateCount(Math.max(1,Number(tables.find(t=>t.id===tableId)?.seats)||1));setCustomer("");setOrderNote("");setQueryText("");setCategory("all");setModal("order");
  };
  const addToCart=(product:Product)=>{
    setCart(items=>{
      const found=items.find(i=>i.productId===product.id&&i.plate===activePlate);
      if(found)return items.map(i=>i.productId===product.id&&i.plate===activePlate?{...i,qty:i.qty+1}:i);
      return [...items,{productId:product.id,name:product.name,price:Number(product.price),qty:1,note:"",plate:activePlate,station:product.station||"Kitchen"}];
    });
  };
  const changeQty=(productId:string,plate:number,delta:number)=>{
    setCart(items=>items.map(i=>i.productId===productId&&i.plate===plate?{...i,qty:i.qty+delta}:i).filter(i=>i.qty>0));
  };
  const sendOrder=async()=>{
    if(!cart.length)return;
    const ticketItems=[...cart];
    const printWindow=isRestaurant&&restaurant.kitchen_output==="printer"?window.open("","_blank","width=420,height=700"):null;
    setBusy(true);setError("");
    try{
      const now=new Date().toISOString();
      const orderId=editingOrderId||crypto.randomUUID();
      const localItems=cart.map(item=>({
        id:crypto.randomUUID(),productId:item.productId,name:item.name,price:item.price,
        qty:item.qty,note:item.note,status:restaurant.prep_mode==="pre_prepared"?"ready":"pending",
        plate:item.plate,paid:false
      }));
      const kind:OfflineOperation["kind"]=editingOrderId?"order_add_items":"order_create";
      const payload={
        orderId,tableId:editingOrderId?null:selectedTable,orderType,customerName:customer,
        note:orderNote,items:localItems.map(item=>({id:item.id,productId:item.productId,qty:item.qty,plate:item.plate,note:item.note,name:item.name,price:item.price}))
      };
      const operationId=crypto.randomUUID();
      let savedLocally=false;
      if(typeof navigator==="undefined"||!navigator.onLine||connectionStatus==="offline"){
        await queueOfflineAction(kind,payload,operationId);savedLocally=true;
      }else{
        try{
          await api("offline-sync",{method:"POST",body:JSON.stringify({operation:{id:operationId,kind,payload,createdAt:Date.now()}})});
        }catch(e){
          if(!isNetworkFailure(e))throw e;
          await queueOfflineAction(kind,payload,operationId);savedLocally=true;setConnectionStatus("offline");
        }
      }
      setData((previous:AnyRow|null)=>{
        if(!previous)return previous;
        if(kind==="order_create"){
          const localOrder:Order={
            id:orderId,table_id:selectedTable,table_label:selectedTable?String(tables.find(t=>t.id===selectedTable)?.label||"Table"):null,
            order_type:orderType,customer_name:customer,note:orderNote,created_at:now,updated_at:now,items:localItems
          };
          return {...previous,orders:[localOrder,...(previous.orders||[])]};
        }
        return {...previous,orders:(previous.orders||[]).map((order:Order)=>order.id===orderId?{...order,updated_at:now,note:orderNote||order.note,items:[...order.items,...localItems]}:order)};
      });
      if(savedLocally)notify("Order saved on this device. It will sync when the connection returns.");
      else await refresh();
      setModal(null);setCart([]);setEditingOrderId(null);setActiveOrder(null);
      if(printWindow){
        const stations=Array.from(new Set(ticketItems.map(i=>i.station||"Kitchen")));
        printWindow.document.write(`<!doctype html><html><head><title>Kitchen ticket</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:14px Arial,sans-serif;color:#111;margin:16px}h1{font-size:20px;margin:0 0 4px}.muted{color:#555;font-size:12px}.group{border-top:1px dashed #777;margin-top:14px;padding-top:8px}.group h2{font-size:16px;margin:0 0 8px;text-transform:uppercase}.item{display:flex;justify-content:space-between;gap:10px;margin:8px 0;font-size:15px}.note{font-size:12px;color:#333;margin:2px 0 8px}.footer{border-top:1px dashed #777;margin-top:16px;padding-top:8px;font-size:11px}@media print{body{margin:0}}</style></head><body><h1>${escapeHtml(restaurant.name||"Kitchen ticket")}</h1><div class="muted">${escapeHtml(selectedTable?tables.find(t=>t.id===selectedTable)?.label||"Table":"Takeaway")} · ${escapeHtml(orderType.replace("_"," "))}</div><div class="muted">${new Date().toLocaleString("en-NG")}</div>${orderNote?`<p><b>Order note:</b> ${escapeHtml(orderNote)}</p>`:""}${stations.map(station=>`<section class="group"><h2>${escapeHtml(station)}</h2>${ticketItems.filter(i=>(i.station||"Kitchen")===station).map(i=>`<div class="item"><b>${Number(i.qty)} × ${escapeHtml(i.name)}</b><span>${"Plate "+i.plate}</span></div>${i.note?`<div class="note">${escapeHtml(i.note)}</div>`:""}`).join("")}</section>`).join("")}<div class="footer">Kitchen ticket · Confirm preparation before serving.</div><script>window.onload=()=>{window.print();window.onafterprint=()=>window.close()}</script></body></html>`);
        printWindow.document.close();
      }
      if(!savedLocally)notify(isRestaurant?(editingOrderId?"Items added to the order.":"Order sent to kitchen."):(editingOrderId?"Items added to the sale.":"Sale saved. Ready for checkout."));
      if(!isRestaurant)setTab("cashier");
    }catch(e){setError(e instanceof Error?e.message:"Could not send order.");}
    finally{setBusy(false)}
  };
  
    const updateItem=async(itemId:string,status:string)=>{
    const operationId=crypto.randomUUID();
    const payload={itemId,status};
    try{
      let savedLocally=false;
      if(typeof navigator==="undefined"||!navigator.onLine||connectionStatus==="offline"){
        await queueOfflineAction("item_status",payload,operationId);savedLocally=true;
      }else{
        try{await api("offline-sync",{method:"POST",body:JSON.stringify({operation:{id:operationId,kind:"item_status",payload,createdAt:Date.now()}})});}
        catch(e){if(!isNetworkFailure(e))throw e;await queueOfflineAction("item_status",payload,operationId);savedLocally=true;setConnectionStatus("offline");}
      }
      setData((previous:AnyRow|null)=>previous?{...previous,orders:(previous.orders||[]).map((order:Order)=>({...order,items:order.items.map(item=>item.id===itemId?{...item,status}:item)}))}:previous);
      if(savedLocally)notify("Kitchen update saved on this device.");
      else await refresh();
    }catch(e){setError(e instanceof Error?e.message:"Could not update item.");}
  };
    const openPayment=(order:Order)=>{
    const ids=unpaid(order).map(i=>i.id);
    const subtotal=orderTotal(order);
    const tax=Math.max(0,Number(restaurant.tax_rate)||0);
    const service=Math.max(0,Number(restaurant.service_rate)||0);
    const taxAmount=Math.round(subtotal*tax)/100;const serviceAmount=Math.round(subtotal*service)/100;const initialDue=Math.round((subtotal+taxAmount+serviceAmount)*100)/100;
    setActiveOrder(order);setPayItems(ids);setPayValues({cash:String(initialDue),transfer:"0",pos:"0",discount:"0",tip:"0"});setModal("payment");
  };
  const selectedPaymentSubtotal=activeOrder?activeOrder.items.filter(i=>payItems.includes(i.id)&&!i.paid).reduce((sum,i)=>sum+Number(i.price)*Number(i.qty),0):0;
  const paymentDiscount=Math.min(selectedPaymentSubtotal,Math.max(0,Number(payValues.discount)||0));
  const paymentBase=Math.max(0,selectedPaymentSubtotal-paymentDiscount);
  const paymentTax=Math.round(paymentBase*Math.max(0,Number(restaurant.tax_rate)||0))/100;
  const paymentService=Math.round(paymentBase*Math.max(0,Number(restaurant.service_rate)||0))/100;
  const paymentTip=Math.max(0,Number(payValues.tip)||0);
  const paymentDue=useMemo(()=>{
    if(!activeOrder)return 0;
    return Math.round((paymentBase+paymentTax+paymentService+paymentTip)*100)/100;
  },[activeOrder,paymentBase,paymentTax,paymentService,paymentTip]);
  const payTotal=Math.max(0,Number(payValues.cash)||0)+Math.max(0,Number(payValues.transfer)||0)+Math.max(0,Number(payValues.pos)||0);
  const collectPayment=async()=>{
    if(!activeOrder||!payItems.length)return;
    setBusy(true);setError("");
    try{
      const paymentId=crypto.randomUUID();
      const payload={
        paymentId,orderId:activeOrder.id,itemIds:payItems,
        cash:Number(payValues.cash)||0,transfer:Number(payValues.transfer)||0,pos:Number(payValues.pos)||0,
        discount:paymentDiscount,tip:paymentTip,
        paymentSummary:{subtotal:selectedPaymentSubtotal,discount:paymentDiscount,tip:paymentTip,tax:paymentTax,service:paymentService,due:paymentDue,breakdown:{Cash:Number(payValues.cash)||0,Transfer:Number(payValues.transfer)||0,POS:Number(payValues.pos)||0}}
      };
      const offline=typeof navigator==="undefined"||!navigator.onLine||connectionStatus==="offline";
      if(offline&&(payload.transfer>0||payload.pos>0)){
        throw new Error("Only cash payments can be confirmed offline. Record bank transfer or POS payments after the payment provider or bank confirms them.");
      }
      let payment:any=null,savedLocally=false;
      const operationId=paymentId;
      if(offline){
        await queueOfflineAction("payment_create",payload,operationId);savedLocally=true;
      }else{
        try{
          const result=await api("offline-sync",{method:"POST",body:JSON.stringify({operation:{id:operationId,kind:"payment_create",payload,createdAt:Date.now()}})});
          payment=result.payment;
        }catch(e){
          if(!isNetworkFailure(e))throw e;
          await queueOfflineAction("payment_create",payload,operationId);savedLocally=true;setConnectionStatus("offline");
        }
      }
      const receiptPayment=payment||{
        id:paymentId,createdAt:new Date().toISOString(),subtotal:selectedPaymentSubtotal,
        discount:paymentDiscount,tip:paymentTip,tax:paymentTax,service:paymentService,due:paymentDue,
        breakdown:{Cash:payload.cash,Transfer:payload.transfer,POS:payload.pos}
      };
      setPayReceipt({order:activeOrder,payment:receiptPayment,items:activeOrder.items.filter(i=>payItems.includes(i.id)),restaurant,pendingSync:savedLocally});
      const paidIds=new Set(payItems);
      const paidItems=activeOrder.items.filter(i=>paidIds.has(i.id));
      setData((previous:AnyRow|null)=>{
          if(!previous)return previous;
          const nextOrders=(previous.orders||[]).map((order:Order)=>order.id===activeOrder.id?{
            ...order,items:order.items.map(item=>paidIds.has(item.id)?{...item,paid:true}:item),updated_at:new Date().toISOString()
          }:order);
          const nextProducts=(previous.products||[]).map((product:Product)=>{
            const quantity=paidItems.filter(item=>item.productId===product.id).reduce((sum,item)=>sum+Number(item.qty),0);
            return quantity>0&&product.track_stock?{...product,stock_qty:Math.max(0,Number(product.stock_qty)-quantity)}:product;
          });
          return {...previous,orders:nextOrders,products:nextProducts,sales:{...(previous.sales||{}),total:Number(previous.sales?.total||0)+paymentDue,count:Number(previous.sales?.count||0)+1}};
      });
      if(savedLocally)notify("Cash payment saved on this device. It will sync when service returns.");
      else{await refresh();notify("Payment recorded successfully.");}
      setModal("receipt");
    }catch(e){setError(e instanceof Error?e.message:"Payment could not be recorded.");}
    finally{setBusy(false)}
  };
    const openProductForm=(product?:Product)=>{
    setEditingProductId(product?.id||null);
    setNewProduct(product?{name:product.name,sku:String((product as AnyRow).sku||""),price:String(product.price),categoryId:product.category_id||"",station:product.station||"General",costPrice:String(product.cost_price||0),batchNumber:product.batch_number||"",expiresOn:product.expires_on?String(product.expires_on).slice(0,10):"",trackStock:!!product.track_stock,stockQty:String(product.stock_qty||0)}:{name:"",sku:"",price:"",categoryId:"",station:isRestaurant?"Kitchen":"General",costPrice:"0",batchNumber:"",expiresOn:"",trackStock:!isRestaurant,stockQty:"0"});
    setModal("product");
  };
  const addProduct=async()=>{
    setBusy(true);setError("");
    try{
      const payload={...newProduct,price:Number(newProduct.price),costPrice:Number(newProduct.costPrice)||0,stockQty:Number(newProduct.stockQty)};
      await api(editingProductId?"products/"+editingProductId:"menu/products",{method:editingProductId?"PATCH":"POST",body:JSON.stringify(payload)});
      setModal(null);setEditingProductId(null);await refresh();notify(editingProductId?productLabel+" updated.":productLabel+" added.");
    }catch(e){setError(e instanceof Error?e.message:"Could not save product.");}
    finally{setBusy(false)}
  };
  const cancelOrder=async(id:string)=>{
    if(!window.confirm("Cancel all unpaid items in this order? Any items already paid will remain in the payment history."))return;
    setBusy(true);setError("");
    try{const result=await api("orders/"+id+"/cancel",{method:"POST",body:"{}"});await refresh();notify(result.cancelledItems+" unpaid "+(result.cancelledItems===1?"item":"items")+" cancelled. The table or stock reservation has been released.");}
    catch(e){setError(e instanceof Error?e.message:"Could not cancel this order.");}
    finally{setBusy(false)}
  };
  const archiveProduct=async(id:string)=>{
    if(!window.confirm("Remove this product from active sales? Historical sales will be preserved."))return;
    try{await api("products/"+id,{method:"DELETE"});await refresh();notify("Product archived.");}
    catch(e){setError(e instanceof Error?e.message:"Could not remove product.");}
  };
  const openCategoryForm=(categoryRow?:AnyRow)=>{
    setEditingCategoryId(categoryRow?.id||null);setCategoryForm({name:categoryRow?.name||""});setModal("category");
  };
  const saveCategory=async()=>{
    setBusy(true);setError("");
    try{
      await api(editingCategoryId?"categories/"+editingCategoryId:"menu/categories",{method:editingCategoryId?"PATCH":"POST",body:JSON.stringify(categoryForm)});
      setModal(null);setEditingCategoryId(null);setCategoryForm({name:""});await refresh();notify(editingCategoryId?"Category updated.":"Category added.");
    }catch(e){setError(e instanceof Error?e.message:"Could not save category.");}
    finally{setBusy(false)}
  };
  const archiveCategory=async(id:string)=>{
    if(!window.confirm("Archive this category? Products will remain in your catalogue as uncategorised."))return;
    try{await api("categories/"+id,{method:"DELETE"});await refresh();notify("Category archived.");}
    catch(e){setError(e instanceof Error?e.message:"Could not archive category.");}
  };
  const openTableForm=(table?:AnyRow)=>{
    setEditingTableId(table?.id||null);setTableForm({label:table?.label||"",section:table?.section||"Main floor",seats:String(table?.seats||4)});setModal("table");
  };
  const saveTable=async()=>{
    setBusy(true);setError("");
    try{
      await api(editingTableId?"tables/"+editingTableId:"tables",{method:editingTableId?"PATCH":"POST",body:JSON.stringify({...tableForm,seats:Number(tableForm.seats)})});
      setModal(null);setEditingTableId(null);setTableForm({label:"",section:"Main floor",seats:"4"});await refresh();notify(editingTableId?"Table updated.":"Table added.");
    }catch(e){setError(e instanceof Error?e.message:"Could not save table.");}
    finally{setBusy(false)}
  };
  const archiveTable=async(id:string)=>{
    if(!window.confirm("Remove this table from your floor plan? Tables with open orders cannot be removed."))return;
    try{await api("tables/"+id,{method:"DELETE"});await refresh();notify("Table removed from the floor plan.");}
    catch(e){setError(e instanceof Error?e.message:"Could not remove table.");}
  };
  const openSettings=()=>{
    setSettingsForm({name:restaurant.name||"",phone:restaurant.phone||"",address:restaurant.address||"",receiptFooter:restaurant.receipt_footer||"",taxRate:String(restaurant.tax_rate||0),serviceRate:String(restaurant.service_rate||0),currency:restaurant.currency||"NGN",businessType:businessType,hasTables:!!restaurant.has_tables,lowStockThreshold:String(restaurant.low_stock_threshold??5),prepMode:restaurant.prep_mode||"made_to_order",kitchenOutput:restaurant.kitchen_output||"screen"});
    setModal("settings");
  };
  const saveSettings=async()=>{
    setError("");
    const tax=Number(settingsForm.taxRate),service=Number(settingsForm.serviceRate),threshold=Number(settingsForm.lowStockThreshold);
    if(!settingsForm.name.trim()){setError("Business name cannot be empty.");return;}
    if(!Number.isFinite(tax)||tax<0||tax>100){setError("Tax rate must be between 0 and 100%.");return;}
    if(!Number.isFinite(service)||service<0||service>100){setError("Service charge must be between 0 and 100%.");return;}
    if(!Number.isFinite(threshold)||threshold<0){setError("Low-stock threshold must be zero or greater.");return;}
    if(settingsForm.businessType!==businessType&&!window.confirm("You are changing the business type. This changes the workspace tools and workflows. Continue?"))return;
    if(businessType==="restaurant"&&restaurant.has_tables===true&&!settingsForm.hasTables&&!window.confirm("Turn off table service? The existing floor plan will be kept, but staff will no longer use table ordering. Continue?"))return;
    setBusy(true);
    try{
      await api("settings",{method:"POST",body:JSON.stringify(settingsForm)});
      setModal(null);await refresh();notify("Business settings saved.");
    }catch(e){setError(e instanceof Error?e.message:"Could not save business settings.");}
    finally{setBusy(false)}
  };
  const adjustStock=async()=>{
    setBusy(true);setError("");
    try{
      const quantity=Number(stockForm.quantity);
      const product=products.find(item=>item.id===stockForm.productId);
      if(!product||!Number.isFinite(quantity)||quantity===0)throw new Error("Choose a product and enter a non-zero stock quantity.");
      if(Number(product.stock_qty)+quantity<0)throw new Error("This adjustment would reduce stock below zero.");
      const reserved=(data?.orders||[]).reduce((total:number,order:Order)=>total+order.items.filter(item=>item.productId===product.id&&!item.paid).reduce((sum:number,item)=>sum+Number(item.qty),0),0);
      if(Number(product.stock_qty)+quantity<reserved)throw new Error("This stock is already reserved by open orders.");
      const payload={productId:stockForm.productId,quantity,costPrice:stockForm.costPrice===""?null:Number(stockForm.costPrice),supplier:stockForm.supplier,reason:stockForm.reason};
      const operationId=crypto.randomUUID();
      let savedLocally=false;
      if(typeof navigator==="undefined"||!navigator.onLine||connectionStatus==="offline"){
        await queueOfflineAction("stock_adjust",payload,operationId);savedLocally=true;
      }else{
        try{await api("offline-sync",{method:"POST",body:JSON.stringify({operation:{id:operationId,kind:"stock_adjust",payload,createdAt:Date.now()}})});}
        catch(e){if(!isNetworkFailure(e))throw e;await queueOfflineAction("stock_adjust",payload,operationId);savedLocally=true;setConnectionStatus("offline");}
      }
      const now=new Date().toISOString();
      setData((previous:AnyRow|null)=>previous?{
        ...previous,
        products:(previous.products||[]).map((item:Product)=>item.id===product.id?{
          ...item,track_stock:true,stock_qty:Math.max(0,Number(item.stock_qty)+quantity),
          ...(payload.costPrice===null?{}:{cost_price:payload.costPrice})
        }:item),
        stockMovements:[{id:operationId,movement_type:quantity>0?"purchase":"adjustment",quantity,reason:payload.reason,reference:payload.supplier,created_at:now,product_name:product.name,staff_name:session?.name},...(previous.stockMovements||[])]
      }:previous);
      setModal(null);setStockForm({productId:"",quantity:"",costPrice:"",supplier:"",reason:"Stock received"});
      if(savedLocally)notify("Stock adjustment saved on this device. It will sync when service returns.");
      else{await refresh();notify("Inventory updated and movement recorded.");}
    }catch(e){setError(e instanceof Error?e.message:"Could not update stock.");}
    finally{setBusy(false)}
  };
    const openStaffForm=(user?:AnyRow)=>{
    setEditingStaffId(user?.id||null);setNewStaff({name:user?.name||"",username:user?.username||"",role:user?.role||(isRestaurant?"waiter":"cashier"),pin:""});setModal("staff");
  };
  const updateStaff=async(id:string,changes:AnyRow)=>{
    setBusy(true);
    try{await api("staff/"+id,{method:"PATCH",body:JSON.stringify(changes)});await refresh();notify("Staff permissions updated.");}
    catch(e){setError(e instanceof Error?e.message:"Could not update staff permissions.");}
    finally{setBusy(false)}
  };
  const addStaff=async()=>{
    setBusy(true);setError("");
    try{
      if(editingStaffId){
        const payload:AnyRow={name:newStaff.name,username:newStaff.username,role:newStaff.role};
        if(newStaff.pin)payload.pin=newStaff.pin;
        await api("staff/"+editingStaffId,{method:"PATCH",body:JSON.stringify(payload)});
      }else{
        await api("staff",{method:"POST",body:JSON.stringify(newStaff)});
      }
      setModal(null);setEditingStaffId(null);setNewStaff({name:"",username:"",role:isRestaurant?"waiter":"cashier",pin:""});await refresh();notify(editingStaffId?"Staff account updated.":"Staff account created.");
    }catch(e){setError(e instanceof Error?e.message:"Could not save staff account.");}
    finally{setBusy(false)}
  };
  const activeShift=(data?.shifts||[]).find((shift:AnyRow)=>!shift.closed_at)||null;
  const shiftExpected=data?.shiftTotals||{cash:0,transfer:0,pos:0};
  const shiftVariance=(method:"cash"|"transfer"|"pos")=>Number(shiftCounts[method])-Number(shiftExpected[method]||0);
  const openShift=async()=>{
    setBusy(true);setError("");
    try{await api("shifts/open",{method:"POST",body:"{}"});await refresh();notify("Shift opened. Sales are now tracked from this point.");}
    catch(e){setError(e instanceof Error?e.message:"Could not open shift.")}
    finally{setBusy(false)}
  };
  const closeShift=async()=>{
    setBusy(true);setError("");
    try{await api("shifts/close",{method:"POST",body:JSON.stringify(shiftCounts)});setModal(null);setShiftCounts({cash:"0",transfer:"0",pos:"0",note:""});await refresh();notify("Shift closed. Expected and counted totals have been saved.");}
    catch(e){setError(e instanceof Error?e.message:"Could not close shift.")}
    finally{setBusy(false)}
  };

  if(loading)return <main className="boot-screen"><BrandMark/><div className="spinner"></div><p>Preparing your business workspace</p></main>;

  if(!configured){
    const missingDatabase=error.toLowerCase().includes("database_url");
    return <main className="auth-shell"><div className="auth-brand"><BrandMark/><span>RESTORA <b>POS</b></span></div><section className="auth-card"><div className="auth-icon"><ShieldCheck/></div><span className="eyebrow">{missingDatabase?"DATABASE CONNECTION REQUIRED":"WORKSPACE CONNECTION"}</span><h1>{missingDatabase?"Your business deserves a proper system.":"Restora can’t reach your workspace."}</h1>{missingDatabase?<><p className="muted">Connect the production workspace to its Neon PostgreSQL database. Your sales, users and catalogue are stored in the database, not only on this phone.</p><div className="setup-steps"><div><span>01</span><p>Open Vercel → tableside-pos → Settings → Environment Variables.</p></div><div><span>02</span><p>Add DATABASE_URL using the production Neon connection string.</p></div><div><span>03</span><p>Redeploy. Your business sign-in will appear here.</p></div></div><a className="btn primary full" href="https://vercel.com/kelvinkossy03-2247/tableside-pos/settings/environment-variables" target="_blank" rel="noreferrer">Open Vercel settings <ArrowRight size={17}/></a><small>AUTH_SECRET is managed by this project. Never paste database credentials into chat.</small></>:<><p className="muted">{error||"The service is temporarily unavailable. Check your connection and try again."}</p><Button className="full" onClick={()=>{setLoading(true);loadBootstrap()}}>Retry connection <RefreshCw size={16}/></Button><small>Your business data has not been cleared by this connection error.</small></>}</section></main>;
  }

  if(needsSetup||showSignup){
    return <main className="brand-auth-shell">
      <aside className="brand-auth-aside">
        <div className="brand-auth-lockup"><BrandMark/><div><b>restora</b><span>POINT OF SALE</span></div></div>
        <div className="brand-auth-manifesto">
          <span className="brand-auth-kicker">THE SERVICE OPERATING SYSTEM</span>
          <h1>Every shift.<br/><em>Under control.</em></h1>
          <p>One clear view of orders, people, stock and payments. Built for the pace of real businesses.</p>
          <div className="brand-auth-capabilities"><span>01 / SERVICE</span><span>02 / INVENTORY</span><span>03 / CONTROL</span></div>
        </div>
        <div className="brand-auth-foot"><span>RESTORA SYSTEMS</span><span>BUILT FOR THE WORK THAT MOVES BUSINESS.</span></div>
      </aside>
      <section className="brand-auth-form">
        <div className="brand-auth-mobile-lockup"><BrandMark/><b>restora <i>POS</i></b></div>
        <div className="brand-auth-form-inner">
          <span className="entry-kicker">NEW WORKSPACE / 01</span>
          <h2>Set up your business.</h2>
          <p className="brand-auth-description">Create a private operating space for your team. Your business type shapes the tools and workflows you start with.</p>
          <div className="business-type-rail">
            <span className={setup.businessType==="restaurant"?"selected":""}>Hospitality</span>
            <span className={setup.businessType==="pharmacy"?"selected":""}>Pharmacy</span>
            <span className={["retail","supermarket"].includes(setup.businessType)?"selected":""}>Retail</span>
            <span className={setup.businessType==="other"?"selected":""}>Other</span>
          </div>
          <div className="form-grid">
            <label>Business name<input value={setup.restaurantName} onChange={e=>setSetup({...setup,restaurantName:e.target.value})} placeholder="e.g. Village Kitchen or Kosi Pharmacy"/></label>
            <label>Business type<select value={setup.businessType} onChange={e=>setSetup({...setup,businessType:e.target.value,hasTables:e.target.value==="restaurant"?setup.hasTables:false})}><option value="restaurant">Restaurant / food service</option><option value="pharmacy">Pharmacy</option><option value="retail">Retail store</option><option value="supermarket">Supermarket / mini-mart</option><option value="other">Other business</option></select></label>
            <label>Your full name<input value={setup.ownerName} onChange={e=>setSetup({...setup,ownerName:e.target.value})} placeholder="Owner / Director name"/></label>
            <label>Owner email<input type="email" value={setup.email} onChange={e=>setSetup({...setup,email:e.target.value})} placeholder="you@example.com"/></label>
            <label>Login username<input value={setup.username} onChange={e=>setSetup({...setup,username:e.target.value})} placeholder="Choose a unique username"/></label>
            <label>Password<input type="password" value={setup.password} onChange={e=>setSetup({...setup,password:e.target.value})} placeholder="At least 8 characters"/></label>
            <label>Phone number<input value={setup.phone} onChange={e=>setSetup({...setup,phone:e.target.value})} placeholder="Business phone"/></label>
            <label>Business address<input value={setup.address} onChange={e=>setSetup({...setup,address:e.target.value})} placeholder="Business address"/></label>
            {setup.businessType==="restaurant"&&<label className="check-label setup-toggle"><input type="checkbox" checked={setup.hasTables} onChange={e=>setSetup({...setup,hasTables:e.target.checked})}/> This business uses table service</label>}
          </div>
          {error&&<p className="error-line">{error}</p>}
          <Button className="brand-auth-submit" onClick={createRestaurant} disabled={busy||!setup.restaurantName||!setup.ownerName||!setup.email||!setup.username||setup.password.length<8}>{busy?"Creating workspace…":"Create workspace"} <ArrowRight size={17}/></Button>
          <p className="fine-print">Your workspace is private. Products, prices, staff and service areas can be configured after setup.</p>
          {!needsSetup&&<button className="text-btn" onClick={()=>setShowSignup(false)}>Already have a workspace? Sign in</button>}
        </div>
      </section>
    </main>;
  }

  if(!session){
    return <main className="entry-shell">
      <div className="entry-topbar">
        <div className="entry-brand"><BrandMark/><span>RESTORA <b>POS</b></span></div>
        <div className="entry-cloud"><i/> SECURE WORKSPACE</div>
      </div>
      <section className="entry-content entry-single-content">
        <div className="entry-login-wrap">
          <div className="entry-intro">
            <span className="entry-kicker">ONE WORKSPACE · EVERY SHIFT</span>
            <h1>Good to have<br/>you back.</h1>
            <p>Sign in with the account created for your business. Restora opens the tools and permissions assigned to your role.</p>
          </div>
          <section className="entry-login">
            <div className="entry-login-icon"><BrandMark/></div>
            <span className="entry-kicker">WORKSPACE SIGN-IN</span>
            <h1>Sign in to Restora</h1>
            <p className="entry-login-copy">Use your username and password or staff PIN.</p>
            <div className="nfc-login-panel">
              <button type="button" className="nfc-login-button" onClick={startNfcLogin} disabled={busy||nfcListening}><Nfc size={20}/><span><b>{nfcListening?"Waiting for card…":"Tap staff NFC card"}</b><small>{nfcListening?"Hold the card near the back of this phone":"Sign in without typing a username or PIN"}</small></span><ArrowRight size={17}/></button>
              {nfcMessage&&<p className="nfc-status">{nfcMessage}</p>}
              <div className="nfc-divider"><span>OR SIGN IN MANUALLY</span></div>
            </div>
                        {recoveryMode==="login"?<>
              <label>Username<input autoComplete="username" value={login.username} onChange={e=>setLogin({...login,username:e.target.value})} placeholder="Enter your username"/></label>
              <label>Sign in with<div className="choice-row"><button type="button" className={login.method==="password"?"selected":""} onClick={()=>setLogin({...login,method:"password",secret:""})}>Password</button><button type="button" className={login.method==="pin"?"selected":""} onClick={()=>setLogin({...login,method:"pin",secret:""})}>Staff PIN</button></div></label>
              <label>{login.method==="pin"?"4–6 digit PIN":"Password"}<input autoComplete={login.method==="pin"?"one-time-code":"current-password"} type="password" inputMode={login.method==="pin"?"numeric":"text"} maxLength={login.method==="pin"?6:undefined} value={login.secret} onChange={e=>setLogin({...login,secret:login.method==="pin"?e.target.value.replace(/\\D/g,"").slice(0,6):e.target.value})} placeholder={login.method==="pin"?"Enter your 4–6 digit PIN":"Enter your password"}/></label>
              {login.method==="password"&&<button type="button" className="entry-recovery-link" onClick={()=>{setRecoveryEmail("");setRecoveryMode("request");setError("");setRecoveryMessage("");}}>Forgot password?</button>}
              {error&&<p className="error-line">{error}</p>}
              <Button className="entry-submit" onClick={signIn} disabled={busy||!login.username.trim()||!login.secret.trim()||(login.method==="pin"&&login.secret.length<4)}>{busy?"Signing in…":"Enter workspace"} <ArrowRight size={17}/></Button>
            </>:recoveryMode==="request"?<>
              <button type="button" className="entry-recovery-back" onClick={()=>{setRecoveryMode("login");setError("");setRecoveryMessage("");}}><ArrowLeft size={15}/> Back to sign in</button>
              <h2 className="entry-recovery-title">Reset your password</h2>
              <p className="entry-login-copy">Enter the email address registered to your Director account. We'll send you a secure, one-time reset link.</p>
              <label>Director email address<input type="email" autoComplete="email" value={recoveryEmail} onChange={e=>setRecoveryEmail(e.target.value)} placeholder="name@example.com"/></label>
              {error&&<p className="error-line">{error}</p>}
              {recoveryMessage&&<p className="success-line">{recoveryMessage}</p>}
              <Button className="entry-submit" onClick={requestPasswordReset} disabled={busy||!recoveryEmail.trim()}>{busy?"Sending link…":"Send reset link"} <ArrowRight size={17}/></Button>
            </>:<>
              <h2 className="entry-recovery-title">Create a new password</h2>
              <p className="entry-login-copy">Choose a new password for your Director account. Use at least 8 characters.</p>
              <label>New password<input type="password" autoComplete="new-password" value={newPassword} onChange={e=>setNewPassword(e.target.value)} placeholder="At least 8 characters"/></label>
              <label>Confirm new password<input type="password" autoComplete="new-password" value={confirmPassword} onChange={e=>setConfirmPassword(e.target.value)} placeholder="Enter it again"/></label>
              {error&&<p className="error-line">{error}</p>}
              {recoveryMessage&&<p className="success-line">{recoveryMessage}</p>}
              <Button className="entry-submit" onClick={submitNewPassword} disabled={busy||!newPassword||!confirmPassword}>{busy?"Updating password…":"Update password"} <Check size={17}/></Button>
            </>}
            <p className="entry-footnote">Your role determines what you can see and do. Contact your Director if you need access changed.</p>
            <button type="button" className="entry-register" onClick={()=>{setError("");setShowSignup(true)}}>Create a business workspace <ArrowRight size={15}/></button>
          </section>
          <div className="entry-login-bottom"><span>RESTORA POS</span><span>BUILT FOR THE WORK BEHIND THE COUNTER</span></div>
        </div>
      </section>
    </main>;
  }

  const navContent = <>
    <div className="nav-brand"><BrandMark/><div><b>restora</b><span>POINT OF SALE</span></div><em>01</em></div>
    <div className="nav-label">YOUR WORKSPACE</div>
    <div className="nav-links">{nav.map((item,index)=>{const Icon=item.icon;return <button key={item.id} className={"side-link "+(tab===item.id?"active":"")} onClick={()=>setTab(item.id)}><span className="side-link-index">{String(index+1).padStart(2,"0")}</span><Icon size={18}/><span>{item.label}</span>{item.id==="kitchen"&&readyCount>0&&<em>{readyCount}</em>}</button>})}</div>
    <div className="nav-bottom">
      <div className={"connection "+(connectionStatus==="connected"?"":"offline")}><i></i><span>{connectionStatus==="connected"?"Connected to workspace":"Connection interrupted"}</span></div>
      <div className="user-chip"><div className="avatar">{String(session.name||"U").slice(0,1).toUpperCase()}</div><div><b>{session.name}</b><small>{roleLabel} · {restaurant.name||businessTypeLabel}</small></div><button title="Sign out" onClick={logout}><LogOut size={17}/></button></div>
      <div className="sidebar-signature">RESTORA / SERVICE IN RHYTHM</div>
    </div>
  </>;

  return <div className={"app-shell "+(interfacePrefs.density==="compact"?"density-compact":"density-comfortable")}>
    <aside className="sidebar">{navContent}</aside>
    <main className="main-area">
      <header className="topbar">
        <div className="mobile-brand"><BrandMark/><span className="mobile-brand-word">restora <b>POS</b></span><small>{restaurant.name||businessTypeLabel}</small></div>
        <div className="breadcrumb"><span>{restaurant.name||businessTypeLabel}</span><span className="breadcrumb-slash">/</span><b>{nav.find(n=>n.id===tab)?.label||"Orders"}</b></div>
        <div className="top-actions">{installPrompt&&<button className="install-app-btn" onClick={installRestora}><Download size={15}/><span>Install app</span></button>}<span className={"live-pill "+(connectionStatus==="connected"?"":"offline")}><i></i> {connectionStatus==="offline"?"OFFLINE":pendingSyncCount>0?(syncingOffline?"SYNCING":"PENDING SYNC"):"CONNECTED"}</span><button className="icon-btn" onClick={refresh} title="Refresh workspace"><RefreshCw size={17}/></button><button className="profile-btn logout-action" onClick={logout} title="Log out of Restora POS"><LogOut size={16}/><span>Logout</span></button></div>
      </header>

      {error&&<div className="alert-bar"><span>{error}</span><button onClick={()=>setError("")}><X size={16}/></button></div>}
      {(connectionStatus==="offline"||pendingSyncCount>0)&&<div className="offline-status-banner" role="status" aria-live="polite"><span className="offline-status-dot"/><div><b>{connectionStatus==="offline"?"Working offline":"Offline transactions saved"}</b><small>{pendingSyncCount>0?pendingSyncCount+" transaction(s) waiting to sync": "Your workspace is saved on this device."}</small></div><button onClick={refresh} disabled={connectionStatus==="offline"||syncingOffline}>{syncingOffline?"Syncing…":"Sync now"}</button></div>}
      {tab==="pos"&&<section className="page restora-dashboard">
        <div className="mobile-workspace-heading"><span>WORKSPACE / LIVE SERVICE</span><b>{restaurant.name||businessTypeLabel}</b></div>
        <div className="restora-dashboard-intro">
          <div className="dashboard-brandline"><span className="dashboard-context-mark"><BrandMark/></span><div><b>{String(restaurant.name||businessTypeLabel).toUpperCase()}</b><small>{businessTypeLabel.toUpperCase()} WORKSPACE / LIVE OPERATIONS</small></div></div>
          <div className="dashboard-intro-grid">
            <div className="dashboard-headline">
              <span className="dashboard-kicker">SERVICE CONTROL / TODAY</span>
              <h1>Service,<br/><em>in rhythm.</em></h1>
              <p>Everything moving through your business, in one clear view. Pick up where the work is.</p>
            </div>
            <div className="dashboard-start">
              <div className="dashboard-start-top"><span>QUICK ACTION</span><span className="dashboard-start-signal"><i/> READY</span></div>
              <div className="dashboard-start-copy"><b>{hasTableService?"Start a new order":"Start a new sale"}</b><small>{hasTableService?"Open a table or create takeaway.":"Choose items and move to checkout."}</small></div>
              <Button onClick={()=>startOrder(null,"takeaway")}><Plus size={18}/> {isRestaurant?"New takeaway":"New sale"}</Button>
            </div>
          </div>
          <div className="dashboard-rule"><span>01</span><i/><span>THE FLOOR, RIGHT NOW</span></div>
        </div>

        <div className="ops-strip">
          <article className="ops-stat ops-stat-primary"><div className="ops-stat-label"><span>01</span><small>OPEN ORDERS</small></div><b>{String(displayOrders.length).padStart(2,"0")}</b><p>{displayOrders.length===1?"One ticket in progress":displayOrders.length+" live tickets"}</p></article>
          {hasTableService?<article className="ops-stat"><div className="ops-stat-label"><span>02</span><small>FREE TABLES</small></div><b>{String(freeTableCount).padStart(2,"0")}<i> / {tables.length}</i></b><p>{occupiedTableIds.size} currently occupied</p></article>:<article className="ops-stat"><div className="ops-stat-label"><span>02</span><small>ACTIVE ITEMS</small></div><b>{String(products.filter(p=>p.available).length).padStart(2,"0")}</b><p>{products.filter(p=>p.available&&p.track_stock&&Number(p.stock_qty)<=Number(restaurant.low_stock_threshold??5)).length} stock alerts</p></article>}
          {canViewFinancial?<article className="ops-stat"><div className="ops-stat-label"><span>03</span><small>COLLECTED TODAY</small></div><b className="ops-stat-money">{formatMoney(todaySales)}</b><p>Recorded payments</p></article>:<article className="ops-stat"><div className="ops-stat-label"><span>03</span><small>{hasTableService?"TABLES IN SERVICE":"OPEN SALES LINES"}</small></div><b>{String(hasTableService?occupiedTableIds.size:displayOrders.reduce((sum,o)=>sum+unpaid(o).length,0)).padStart(2,"0")}</b><p>{hasTableService?"Tables with active orders":"Items waiting for checkout"}</p></article>}
          <article className="ops-stat ops-stat-status"><div className="ops-stat-label"><span>04</span><small>IN THE KITCHEN</small></div><b>{String(kitchenOrders.length).padStart(2,"0")}</b><p><span className="ready-indicator"/> {readyCount} ready to serve</p></article>
        </div>

        <section className="restora-signals">
          <div className="restora-signals-head"><div><span className="section-index">RESTORA SIGNALS / LIVE</span><h2>What needs you next?</h2></div><span className="signals-auto"><i/> UPDATING WITH YOUR WORKSPACE</span></div>
          <div className="restora-signals-grid">
            {isRestaurant&&readyOrders.length>0&&<button className="restora-signal service" onClick={()=>setTab(role==="cashier"?"cashier":"kitchen")}><span className="signal-number">01 / SERVICE</span><span className="signal-icon"><ChefHat size={18}/></span><b>{readyOrders.length} {readyOrders.length===1?"ticket is":"tickets are"} ready</b><small>{readyCount} items waiting to be served. Open the kitchen queue.</small><span className="signal-action">{role==="cashier"?"Review open bills":"Go to kitchen"} <ArrowRight size={14}/></span></button>}
            {canManage&&lowStockProducts.length>0&&<button className="restora-signal stock" onClick={()=>setTab("manage")}><span className="signal-number">02 / STOCK</span><span className="signal-icon"><AlertTriangle size={18}/></span><b>{lowStockProducts.length} {lowStockProducts.length===1?"product needs":"products need"} restocking</b><small>{lowStockProducts.slice(0,2).map(p=>p.name).join(" · ")}{lowStockProducts.length>2?" and more":""} are at or below your alert level.</small><span className="signal-action">Review inventory <ArrowRight size={14}/></span></button>}
            {canManage&&expiryWatchProducts.length>0&&<button className="restora-signal expiry" onClick={()=>setTab("manage")}><span className="signal-number">03 / EXPIRY WATCH</span><span className="signal-icon"><Clock3 size={18}/></span><b>{expiryWatchProducts.length} {expiryWatchProducts.length===1?"item needs":"items need"} an expiry check</b><small>Expired or reaching their expiry date within 30 days.</small><span className="signal-action">Review catalogue <ArrowRight size={14}/></span></button>}
            {(!((isRestaurant&&readyOrders.length>0)||(canManage&&lowStockProducts.length>0)||(canManage&&expiryWatchProducts.length>0)))&&<div className="restora-signal-clear"><span className="signal-clear-mark"><Check size={18}/></span><div><b>{canManage?"You’re in a good rhythm.":"Your station is clear."}</b><small>{canManage?"No urgent service, stock or expiry signals at the moment.":"No service tickets are waiting for action."}</small></div><span>ALL CLEAR</span></div>}
          </div>
        </section>

        {!hasTableService&&<div className="retail-start-panel"><div><span className="dashboard-kicker">{businessTypeLabel.toUpperCase()} / SALES DESK</span><h2>Keep the line moving.</h2><p>Open a sale, search your catalogue and collect payment without a table layout.</p></div><Button onClick={()=>startOrder(null,"takeaway")}><Plus size={17}/> Start selling</Button></div>}

        {hasTableService&&<section className="restora-floor">
          <div className="restora-section-heading"><div><span className="section-index">02 / FLOOR MAP</span><h2>Dining room</h2><p>{occupiedTableIds.size} occupied <i/> {freeTableCount} available <i/> {readyTableCount} with food ready</p></div><div className="floor-heading-actions">{canManage&&<button className="restora-add-table" onClick={()=>openTableForm()}><Plus size={16}/> Add table</button>}</div></div>
          <div className="restora-floor-tools">
            <label className="restora-table-search"><Search size={17}/><input value={tableSearch} onChange={e=>setTableSearch(e.target.value)} placeholder="Find a table or section…"/>{tableSearch&&<button onClick={()=>setTableSearch("")} aria-label="Clear search"><X size={14}/></button>}</label>
            <div className="restora-filters" role="group" aria-label="Filter tables">
              <button className={tableFilter==="all"?"active":""} onClick={()=>setTableFilter("all")}>All <b>{tables.length}</b></button>
              <button className={tableFilter==="available"?"active":""} onClick={()=>setTableFilter("available")}>Available <b>{freeTableCount}</b></button>
              <button className={tableFilter==="occupied"?"active":""} onClick={()=>setTableFilter("occupied")}>Occupied <b>{occupiedTableIds.size}</b></button>
              <button className={tableFilter==="ready"?"active":""} onClick={()=>setTableFilter("ready")}>Ready <b>{readyTableCount}</b></button>
            </div>
          </div>
          <div className="restora-floor-zones">
            {Array.from(new Set(visibleTables.map(t=>String(t.section||"Main floor")))).map((sectionName,sectionIndex)=><section className="restora-floor-zone" key={sectionName}>
              <div className="restora-zone-heading"><span>{String(sectionIndex+1).padStart(2,"0")} <b>{sectionName}</b></span><small>{visibleTables.filter(t=>String(t.section||"Main floor")===sectionName).length} TABLES</small></div>
              <div className="restora-table-grid">
                {visibleTables.filter(t=>String(t.section||"Main floor")===sectionName).map(t=>{
                  const order=displayOrders.find(o=>o.table_id===t.id);
                  const count=order?unpaid(order).length:0;
                  const state=order?(order.items.some(i=>!i.paid&&i.status==="ready")?"ready":order.items.find(i=>!i.paid)?.status||"pending"):"free";
                  const cls=order?(state==="ready"?"ready":"occupied"):"available";
                  return <button key={t.id} className={"restora-table "+cls} onClick={()=>startOrder(t.id,"dine_in",order?.id||null)}>
                    <div className="restora-table-top"><span className="restora-table-mark"><Table2 size={16}/></span><span className={"restora-state "+cls}><i/>{order?(state==="ready"?"READY TO SERVE":"IN SERVICE"):"AVAILABLE"}</span></div>
                    <strong>{t.label}</strong>
                    <span className="restora-table-detail">{order?count+" open lines · "+(order.customer_name||"Walk-in guest"):String(t.seats||4)+" covers · Tap to open"}</span>
                    <div className="restora-table-foot"><b>{order?formatMoney(orderTotal(order)):"Ready for guests"}</b><span>{order?"View ticket":"Start order"} <ArrowRight size={15}/></span></div>
                  </button>;
                })}
              </div>
            </section>)}
            {visibleTables.length===0&&<div className="restora-no-tables"><Table2 size={22}/><b>No tables in this view.</b><span>Change the filter or search for another table.</span></div>}
          </div>
        </section>}

        <section className="restora-live-work">
          <div className="restora-section-heading compact"><div><span className="section-index">03 / LIVE WORK</span><h2>On the move</h2><p>Tickets that still need attention.</p></div><button className="restora-text-link" onClick={()=>setTab(isRestaurant&&role!=="cashier"?"kitchen":canViewFinancial?"cashier":"pos")}>{isRestaurant&&role!=="cashier"?"Open kitchen":canViewFinancial?"Open checkout":"View sales"} <ArrowRight size={15}/></button></div>
          <div className="restora-ticket-list">
            {displayOrders.slice(0,6).map((order,index)=><button className="restora-ticket-row" key={order.id} onClick={()=>{setActiveOrder(order);setTab(canViewFinancial?"cashier":isRestaurant?"kitchen":"pos")}}>
              <span className="restora-ticket-index">{String(index+1).padStart(2,"0")}</span>
              <span className="restora-ticket-main"><b>{order.table_label||"Takeaway"}</b><small>{order.customer_name||"Walk-in"} · {unpaid(order).length} items · {dateTime(order.created_at)}</small></span>
              <span className={"restora-ticket-status "+statusTone(order.items.find(i=>!i.paid)?.status||"pending")}>{order.items.find(i=>!i.paid)?.status||"pending"}</span>
              <strong>{formatMoney(orderTotal(order))}</strong><ArrowRight size={16}/>
            </button>)}
            {displayOrders.length===0&&<div className="restora-live-empty"><span className="empty-orbit"><Check size={22}/></span><div><b>The floor is clear.</b><small>New tickets will appear here as soon as your team starts service.</small></div><button onClick={()=>startOrder(null,"takeaway")}>Create first order <ArrowRight size={15}/></button></div>}
          </div>
        </section>
      </section>}

      {tab==="kitchen"&&<section className="page"><div className="page-heading"><div><span className="eyebrow">KITCHEN DISPLAY</span><h1>Kitchen tickets.</h1><p>Work through the queue. Updates reach waiter and cashier screens.</p></div><div className="queue-count"><b>{kitchenOrders.length}</b><span>Active tickets</span></div></div><div className="kanban"><div className="kanban-column"><div className="column-head"><span className="column-dot pending-dot"/><b>New orders</b><em>{kitchenOrders.filter(o=>o.items.some(i=>!i.paid&&i.status==="pending")).length}</em></div>{kitchenOrders.map(order=>{const items=order.items.filter(i=>!i.paid&&i.status==="pending");if(!items.length)return null;return <article className="kitchen-card" key={order.id}><div className="kitchen-card-top"><div><b>{order.table_label||"Takeaway"}</b><small>{ageLabel(order.created_at)} · {order.order_type.replace("_"," ")}</small></div><span className="ticket-number">NEW</span></div>{order.note&&<div className="kitchen-note">{order.note}</div>}{items.map(item=><div className="kitchen-item" key={item.id}><span className="quantity">{item.qty}×</span><div><b>{item.name}</b><small>Plate {item.plate}{item.note?" · "+item.note:""}</small></div></div>)}{restaurant.kitchen_output==="printer"&&role==="waiter"?<Button className="full" onClick={()=>Promise.all(items.map(i=>updateItem(i.id,"ready")))}>Mark plated / ready <Check size={16}/></Button>:<Button className="full" onClick={()=>Promise.all(items.map(i=>updateItem(i.id,"cooking")))}>Start preparing <ArrowRight size={16}/></Button>}</article>})}</div><div className="kanban-column"><div className="column-head"><span className="column-dot cooking-dot"/><b>Cooking</b><em>{kitchenOrders.filter(o=>o.items.some(i=>!i.paid&&i.status==="cooking")).length}</em></div>{kitchenOrders.map(order=>{const items=order.items.filter(i=>!i.paid&&i.status==="cooking");if(!items.length)return null;return <article className="kitchen-card" key={order.id}><div className="kitchen-card-top"><div><b>{order.table_label||"Takeaway"}</b><small>{ageLabel(order.created_at)}</small></div><span className="ticket-number warm">COOKING</span></div>{items.map(item=><div className="kitchen-item" key={item.id}><span className="quantity">{item.qty}×</span><div><b>{item.name}</b>{item.note&&<small>{item.note}</small>}</div></div>)}<Button className="full" onClick={()=>Promise.all(items.map(i=>updateItem(i.id,"ready")))}><Check size={16}/> Mark ready</Button></article>})}</div><div className="kanban-column"><div className="column-head"><span className="column-dot ready-dot"/><b>Ready to serve</b><em>{readyCount}</em></div>{displayOrders.map(order=>{const items=order.items.filter(i=>!i.paid&&i.status==="ready");if(!items.length)return null;return <article className="kitchen-card ready-card" key={order.id}><div className="kitchen-card-top"><div><b>{order.table_label||"Takeaway"}</b><small>Ready for collection</small></div><span className="ticket-number green">READY</span></div>{items.map(item=><div className="kitchen-item" key={item.id}><span className="quantity">{item.qty}×</span><div><b>{item.name}</b></div></div>)}<Button kind="soft" className="full" onClick={()=>Promise.all(items.map(i=>updateItem(i.id,"served")))}>Mark served <Check size={16}/></Button></article>})}</div></div></section>}

      {tab==="cashier"&&<section className="page"><div className="page-heading"><div><span className="eyebrow">PAYMENTS & SETTLEMENT</span><h1>Cashier desk.</h1><p>Settle a full ticket or select plates for separate payments.</p></div><Button kind="soft" onClick={()=>activeShift?setModal("shift"):openShift()} disabled={busy}><Clock3 size={17}/> {activeShift?"Close shift":"Open shift"}</Button></div>{!activeShift?<div className="shift-status-banner"><span className="shift-status-icon"><Clock3 size={17}/></span><div><b>No active shift</b><small>Open a shift to track payments for cash-up and reconciliation.</small></div><Button kind="soft" onClick={openShift} disabled={busy}>Open shift</Button></div>:<div className="shift-status-banner is-open"><span className="shift-status-icon"><Check size={17}/></span><div><b>Shift is open</b><small>Payments are being tracked from {new Date(activeShift.opened_at).toLocaleTimeString("en-NG",{hour:"2-digit",minute:"2-digit"})}.</small></div></div>}<div className="mini-stats"><div><span>Today collected</span><b>{formatMoney(todaySales)}</b><small>All payment methods</small></div><div><span>Outstanding</span><b>{formatMoney(displayOrders.reduce((n,o)=>n+orderTotal(o),0))}</b><small>Unpaid open items</small></div><div><span>Orders to settle</span><b>{displayOrders.length}</b><small>Waiting for payment</small></div></div><div className="section-head"><div><h2>Open bills</h2><p>Select a ticket to settle its unpaid items.</p></div></div><label className="floor-search cashier-search"><Search size={16}/><input value={billSearch} onChange={e=>setBillSearch(e.target.value)} placeholder="Search table or customer…"/></label><div className="bill-grid">{filteredBills.map(order=><article className="bill-card" key={order.id}><div className="bill-top"><div className="ticket-icon"><ReceiptIcon/></div><span className={"status-tag "+statusTone(order.items.find(i=>!i.paid)?.status||"pending")}>{order.items.find(i=>!i.paid)?.status||"pending"}</span></div><h3>{order.table_label||"Takeaway"}</h3><p>{order.customer_name||"Walk-in customer"} · {unpaid(order).length} unpaid items</p><div className="bill-total">{formatMoney(orderTotal(order))}</div><div className="bill-actions"><Button className="full" onClick={()=>openPayment(order)}>Collect payment <ArrowRight size={16}/></Button><Button kind="danger" className="full" disabled={busy} onClick={()=>cancelOrder(order.id)}>Cancel unpaid items <X size={15}/></Button></div></article>)}{filteredBills.length===0&&<div className="empty-state"><Wallet size={22}/><b>All settled</b><span>New bills will appear here after orders are sent.</span></div>}</div></section>}

      {tab==="reports"&&<ReportsPanel sales={data?.sales||{}} orders={orders} currency={String(restaurant.currency||"NGN")} businessType={businessType} onRefresh={refresh} api={api}/>}
      {tab==="manage"&&<section className="page business-admin">
        <div className="page-heading"><div><span className="eyebrow">BUSINESS CONTROL CENTRE</span><h1>Admin workspace.</h1><p>Manage your catalogue, stock, team and business settings from one place.</p></div><Button onClick={openSettings}><Settings size={16}/> Business settings</Button></div>
        <div className="admin-overview">
          <article><span className="admin-overview-icon"><Package size={17}/></span><div><small>Catalogue items</small><b>{products.filter(p=>p.available).length}</b><em>Active for sale</em></div></article>
          <article><span className="admin-overview-icon"><AlertTriangle size={17}/></span><div><small>Low stock</small><b>{products.filter(p=>p.available&&p.track_stock&&Number(p.stock_qty)<=Number(restaurant.low_stock_threshold??5)).length}</b><em>At or below reorder level</em></div></article>
          <article><span className="admin-overview-icon"><Users size={17}/></span><div><small>Team members</small><b>{users.filter(u=>u.active).length}</b><em>Active accounts</em></div></article>
        </div>
        <nav className="admin-anchor-nav" aria-label="Admin sections">
          <button onClick={()=>document.getElementById("admin-catalogue")?.scrollIntoView({behavior:"smooth",block:"start"})}><Package size={15}/> Catalogue</button>
          {isRestaurant&&<button onClick={()=>document.getElementById("admin-floor")?.scrollIntoView({behavior:"smooth",block:"start"})}><Table2 size={15}/> Floor plan</button>}
          <button onClick={()=>document.getElementById("admin-team")?.scrollIntoView({behavior:"smooth",block:"start"})}><Users size={15}/> Team & access</button>
          <button onClick={()=>document.getElementById("admin-profile")?.scrollIntoView({behavior:"smooth",block:"start"})}><Settings size={15}/> Business profile</button>
        </nav>
        <div className="admin-section" id="admin-catalogue">
          <div className="admin-section-head"><div><span className="eyebrow">CATALOGUE</span><h2>{productPlural}</h2><p>Add, edit, archive, price and track stock for every item.</p></div><div className="admin-header-actions"><Button kind="soft" onClick={()=>{setStockForm({productId:products.find(p=>p.available)?.id||"",quantity:"",costPrice:"",supplier:"",reason:"Stock received"});setModal("stock")}} disabled={!products.some(p=>p.available)}><Package size={16}/> Receive stock</Button><Button onClick={()=>openProductForm()}><Plus size={16}/> Add {productLabel.toLowerCase()}</Button></div></div>
          <div className="category-admin">
            <div className="category-admin-title"><b>Categories</b><button className="text-btn" onClick={()=>openCategoryForm()}><Plus size={14}/> Add category</button></div>
            <div className="category-admin-list">{categories.map(cat=><div className="category-admin-chip" key={cat.id}><span>{cat.name}</span><small>{products.filter(p=>p.category_id===cat.id&&p.available).length}</small><button title="Edit category" onClick={()=>openCategoryForm(cat)}><PencilIcon/></button><button title="Archive category" onClick={()=>archiveCategory(cat.id)}><TrashIcon/></button></div>)}</div>
          </div>
          <div className="inventory-list">
            {products.map(product=>{
              const low=product.available&&product.track_stock&&Number(product.stock_qty)<=Number(restaurant.low_stock_threshold??5);
              const expires=product.expires_on?new Date(String(product.expires_on).slice(0,10)+"T00:00:00"):null;
              const daysToExpiry=expires?Math.ceil((expires.getTime()-new Date().setHours(0,0,0,0))/86400000):null;
              const expired=daysToExpiry!==null&&daysToExpiry<0;
              const expiring=daysToExpiry!==null&&daysToExpiry>=0&&daysToExpiry<=30;
              return <article className={"inventory-row "+(!product.available?"is-archived":"")} key={product.id}>
                <div className="inventory-product-icon"><Package size={17}/></div>
                <div className="inventory-product-info"><b>{product.name}</b><small>{product.sku||"No SKU"} · {categories.find(cat=>cat.id===product.category_id)?.name||"Uncategorised"}{product.batch_number?" · Batch "+product.batch_number:""}</small>{product.expires_on&&<small className={expired?"expiry-danger":expiring?"expiry-warning":""}>Expires {String(product.expires_on).slice(0,10)}</small>}</div>
                <div className="inventory-values"><b>{formatMoney(product.price)}</b><small>{product.track_stock?Number(product.stock_qty)+" in stock":"Stock not tracked"}</small>{low&&<span className="low-stock-tag">Low stock</span>}{expired&&<span className="expiry-danger">Expired</span>}{expiring&&<span className="expiry-warning">Expiring soon</span>}{!product.available&&<span className="archived-tag">Archived</span>}</div>
                <div className="inventory-actions"><button title="Edit item" onClick={()=>openProductForm(product)}><PencilIcon/></button>{product.available?<button className="danger-icon" title="Archive item" onClick={()=>archiveProduct(product.id)}><TrashIcon/></button>:<button title="Restore item" onClick={async()=>{try{await api("products/"+product.id,{method:"PATCH",body:JSON.stringify({available:true})});await refresh();notify("Product restored.")}catch(e){setError(e instanceof Error?e.message:"Could not restore product.")}}}><RefreshCw size={15}/></button>}</div>
              </article>;
            })}
            {products.length===0&&<div className="empty-state"><Package size={22}/><b>Your catalogue is ready</b><span>Add your first product or service to start selling.</span><Button onClick={()=>openProductForm()}><Plus size={15}/> Add first item</Button></div>}
          </div>
          {stockMovements.length>0&&<div className="stock-history"><div className="category-admin-title"><b>Recent stock movements</b><small>Latest adjustments and sales</small></div>{stockMovements.slice(0,8).map(move=><div className="stock-history-row" key={move.id}><div><b>{move.product_name||"Removed item"}</b><small>{String(move.movement_type).replace("_"," ")} · {move.reason||"Stock update"}{move.reference?" · "+move.reference:""} · {move.staff_name||"System"}</small></div><strong className={Number(move.quantity)>=0?"stock-in":"stock-out"}>{Number(move.quantity)>0?"+":""}{Number(move.quantity)}</strong></div>)}</div>}
        </div>
        {hasTableService&&<div className="admin-section" id="admin-floor">
          <div className="admin-section-head"><div><span className="eyebrow">FLOOR PLAN</span><h2>Tables and service areas</h2><p>Only create the tables and sections your business actually uses.</p></div>{hasTableService?<Button onClick={()=>openTableForm()}><Plus size={16}/> Add table</Button>:<Button kind="soft" onClick={openSettings}>Enable table service</Button>}</div>
          <div className="resource-list">{tables.map(table=><div className="resource-row" key={table.id}><div><b>{table.label}</b><small>{table.section||"Main floor"} · {table.seats||4} seats</small></div><div className="resource-actions"><button onClick={()=>openTableForm(table)}><PencilIcon/> Edit</button><button className="danger-text" onClick={()=>archiveTable(table.id)}><TrashIcon/> Remove</button></div></div>)}{tables.length===0&&<div className="empty-state"><Table2 size={20}/><b>No tables or service areas yet</b><span>Add only the locations you actually use.</span></div>}</div>
        </div>}
        <div className="admin-section" id="admin-team">
          <div className="admin-section-head"><div><span className="eyebrow">PEOPLE & ACCESS</span><h2>Team and permissions</h2><p>Create staff logins, assign roles, change PINs and disable or restore access.</p></div><Button onClick={()=>openStaffForm()}><Plus size={16}/> Add team member</Button></div>
          <div className="team-onboarding">
            <div className="team-onboarding-icon"><Users size={19}/></div>
            <div><b>Set up your team in minutes</b><p>Add each employee, choose their job and create a private PIN. They sign in with their own username and PIN.</p><small>1. Add staff · 2. Choose a role · 3. Set PIN · 4. Share their login</small></div>
            <Button kind="soft" onClick={()=>openStaffForm()}><Plus size={15}/> Add staff</Button>
          </div>
          <div className="team-role-guide">
            <div><b>Waiter</b><span>Take orders and serve food</span></div>
            <div><b>Cashier</b><span>Collect payments and print receipts</span></div>
            {isRestaurant&&<div><b>Kitchen</b><span>Prepare and update tickets</span></div>}
            <div><b>Manager</b><span>Supervise daily operations</span></div>
            <div><b>Admin</b><span>Manage business operations</span></div>
          </div>
                    <div className="team-role-summary">{[["admin","Admins"],["manager","Managers"],["waiter",isRestaurant?"Waiters":"Sales"],["kitchen","Kitchen"],["cashier","Cashiers"]].map(([r,label])=><div key={r}><b>{users.filter(u=>u.role===r&&u.active).length}</b><span>{label}</span></div>)}</div>
          <div className="team-list">{users.map(u=><div className={"team-member "+(!u.active?"is-archived":"")} key={u.id}>
            <div className="team-avatar">{String(u.name||"?").slice(0,1).toUpperCase()}</div>
            <div className="team-member-info"><b>{u.name}</b><small>@{u.username} · {u.active?"Active":"Disabled"}</small></div>
            <span className={"role-chip "+(u.role==="owner"?"owner-chip":u.role==="admin"?"admin-chip":"")}>{roleName(u.role)}</span>
            {u.role!=="owner"&&<button className={"nfc-staff-button "+(u.nfc_enabled?"linked":"")} title={u.nfc_enabled?"Revoke NFC card":"Issue NFC card"} onClick={()=>manageNfcCard(u)} disabled={busy}><Nfc size={15}/>{u.nfc_enabled?"Card linked":"NFC card"}</button>}
            <div className="team-actions">{u.role!=="owner"&&<>{(role==="owner"||!["admin","manager"].includes(u.role))&&<button title="Edit staff account" onClick={()=>openStaffForm(u)}><PencilIcon/></button>}{u.active?<button className="danger-icon" title="Disable staff account" onClick={async()=>{if(!window.confirm("Disable this staff login?"))return;try{await api("staff/"+u.id,{method:"DELETE"});await refresh();notify("Staff access disabled.")}catch(e){setError(e instanceof Error?e.message:"Could not disable staff.")}}}><TrashIcon/></button>:<button title="Restore staff access" onClick={()=>updateStaff(u.id,{active:true})}><RefreshCw size={15}/></button>}</>}</div>
          </div>)}</div>
          <div className="team-hint"><ShieldCheck size={15}/> Director controls Admin and Manager appointments. Admins can manage day-to-day staff, catalogue and stock without owning the business.</div>
        </div>
        <div className="admin-section business-profile-card" id="admin-profile">
          <div className="admin-section-head"><div><span className="eyebrow">BUSINESS PROFILE</span><h2>{restaurant.name||"Your business"}</h2><p>{businessTypeLabel} · {restaurant.currency||"NGN"} currency · {hasTableService?"Table service enabled":"No table service"}</p></div><Button kind="soft" onClick={openSettings}><PencilIcon/> Edit profile</Button></div>
          <div className="profile-summary"><span>{restaurant.phone||"No phone added"}</span><span>{restaurant.address||"No address added"}</span><span>Low-stock alert at {restaurant.low_stock_threshold??5} units</span></div>
        </div>
      </section>}
      <footer className="app-footer"><span>RESTORA POS</span><span>{businessTypeLabel} operations · {restaurant.currency||"NGN"}</span></footer>
    </main>
    <nav className="mobile-nav" aria-label="Main navigation"><div className="mobile-nav-brand"><BrandMark/><span>restora</span></div>{nav.map((item,index)=>{const Icon=item.icon;return <button key={item.id} className={tab===item.id?"active":""} onClick={()=>setTab(item.id)}><span className="mobile-nav-icon"><Icon size={19}/>{item.id==="kitchen"&&readyCount>0&&<i>{readyCount}</i>}</span><span className="mobile-nav-label">{item.label}</span></button>})}</nav>
    {notice&&<div className="toast"><Check size={16}/>{notice}</div>}
    {modal==="order"&&<Modal title={!isRestaurant?"New sale":editingOrderId?"Add items to open order":selectedTable?"New table order":"New takeaway order"} subtitle={isRestaurant?"Select menu items and send the ticket to the kitchen.":"Select products or services and continue to checkout."} onClose={()=>setModal(null)}><div className="order-fields"><input placeholder="Customer name (optional)" value={customer} onChange={e=>setCustomer(e.target.value)}/><input placeholder={isRestaurant?"Order note for kitchen":"Sale note (optional)"} value={orderNote} onChange={e=>setOrderNote(e.target.value)}/></div>{isRestaurant&&<><div className="plate-current-indicator"><span>ADDING ITEMS TO</span><b>Plate {activePlate}</b><small>Choose a plate first, then tap menu items below.</small></div><div className="plate-picker"><div className="plate-picker-head"><div><b>Customer plates</b><small>Choose who you are adding food for.</small></div><button type="button" onClick={()=>{const next=plateCount+1;setPlateCount(next);setActivePlate(next)}}><Plus size={15}/> Add plate</button></div><div className="plate-picker-tabs">{Array.from({length:plateCount},(_,index)=>index+1).map(plate=><button type="button" key={plate} className={activePlate===plate?"active":""} onClick={()=>setActivePlate(plate)}>Plate {plate}{cart.some(i=>i.plate===plate)&&<i/>}</button>)}</div></div></>}<div className="order-search"><Search size={17}/><input value={queryText} onChange={e=>setQueryText(e.target.value)} placeholder={isRestaurant?"Search menu items":"Search products and services"}/></div><div className="category-pills"><button className={category==="all"?"active":""} onClick={()=>setCategory("all")}>All</button>{categories.map(c=><button key={c.id} className={category===c.id?"active":""} onClick={()=>setCategory(c.id)}>{c.name}</button>)}</div><div className="product-grid">{selectedProducts.map(p=>{const inBasket=cart.filter(i=>i.productId===p.id).reduce((sum,i)=>sum+i.qty,0);return <button className={"menu-product "+(inBasket?"in-basket":"")} key={p.id} onClick={()=>addToCart(p)}><span>{isRestaurant?(p.station==="Bar"?<Coffee size={17}/>:<Utensils size={17}/>):<Package size={17}/>}</span><b>{p.name}</b><small>{formatMoney(p.price)}</small><em>{inBasket?"In basket · "+inBasket:"Quick add"}</em>{inBasket>0&&<i className="product-qty">{inBasket}</i>}</button>})}{selectedProducts.length===0&&<div className="product-empty"><Package size={20}/><b>No sellable items found</b><small>Try another search or category. Expired products are blocked from checkout.</small></div>}</div><div className="cart-panel"><div className="cart-heading"><b>Order summary</b><span>{cart.reduce((n,i)=>n+i.qty,0)} items · {plateCount} plates</span></div>{cart.map(item=><div className="cart-item" key={item.productId+"-"+item.plate}><div><b>{item.name}</b><small>Plate {item.plate} · {formatMoney(item.price)} each</small><input aria-label={"Note for "+item.name+" on plate "+item.plate} className="cart-note" placeholder="Kitchen note" value={item.note} onChange={e=>setCart(items=>items.map(x=>x.productId===item.productId&&x.plate===item.plate?{...x,note:e.target.value}:x))}/></div><div className="qty-control"><button onClick={()=>changeQty(item.productId,item.plate,-1)}><Minus size={14}/></button><b>{item.qty}</b><button onClick={()=>changeQty(item.productId,item.plate,1)}><Plus size={14}/></button></div><b>{formatMoney(item.qty*item.price)}</b></div>)}{cart.length===0&&<p className="muted">Tap a menu item to add it to this order.</p>}<div className="cart-total"><span>Total</span><b>{formatMoney(cart.reduce((s,i)=>s+i.qty*i.price,0))}</b></div><Button className="full" onClick={sendOrder} disabled={!cart.length||busy}>{busy?(isRestaurant?"Sending order…":"Saving sale…"):(isRestaurant?"Send to kitchen":editingOrderId?"Add items to sale":"Save sale")} <ArrowRight size={17}/></Button></div></Modal>}
    {modal==="payment"&&activeOrder&&<Modal title="Collect payment" subtitle={(activeOrder.table_label||"Takeaway")+" · select the items being paid now"} onClose={()=>setModal(null)}><div className="payment-items">{activeOrder.items.filter(i=>!i.paid).map(item=><label key={item.id} className="pay-item"><input type="checkbox" checked={payItems.includes(item.id)} onChange={e=>{const next=e.target.checked?[...payItems,item.id]:payItems.filter(id=>id!==item.id);setPayItems(next);const nextSubtotal=activeOrder.items.filter(i=>next.includes(i.id)&&!i.paid).reduce((sum,i)=>sum+Number(i.price)*Number(i.qty),0);const base=Math.max(0,nextSubtotal-Math.max(0,Number(payValues.discount)||0));const tax=Math.round(base*Math.max(0,Number(restaurant.tax_rate)||0))/100;const service=Math.round(base*Math.max(0,Number(restaurant.service_rate)||0))/100;setPayValues(v=>({...v,cash:String(Math.round((base+tax+service+Math.max(0,Number(v.tip)||0))*100)/100),transfer:"0",pos:"0"}));}}/><span><b>{item.qty}× {item.name}</b><small>{isRestaurant?"Plate "+item.plate:"Quantity "+item.qty} · {formatMoney(Number(item.price)*Number(item.qty))}</small></span><strong>{formatMoney(Number(item.price)*Number(item.qty))}</strong></label>)}</div><div className="form-grid pay-grid"><label>Discount ({restaurant.currency||"NGN"})<input type="number" min="0" value={payValues.discount} onChange={e=>{const discount=e.target.value;const subtotal=activeOrder.items.filter(i=>payItems.includes(i.id)&&!i.paid).reduce((sum,i)=>sum+Number(i.price)*Number(i.qty),0);const base=Math.max(0,subtotal-Math.max(0,Number(discount)||0));const tax=Math.round(base*Math.max(0,Number(restaurant.tax_rate)||0))/100;const service=Math.round(base*Math.max(0,Number(restaurant.service_rate)||0))/100;setPayValues(v=>({...v,discount,cash:v.transfer==="0"&&v.pos==="0"?String(Math.round((base+tax+service+Math.max(0,Number(v.tip)||0))*100)/100):v.cash}));}}/></label><label>Tip ({restaurant.currency||"NGN"})<input type="number" min="0" value={payValues.tip} onChange={e=>{const tip=e.target.value;const subtotal=activeOrder.items.filter(i=>payItems.includes(i.id)&&!i.paid).reduce((sum,i)=>sum+Number(i.price)*Number(i.qty),0);const base=Math.max(0,subtotal-Math.max(0,Number(payValues.discount)||0));const tax=Math.round(base*Math.max(0,Number(restaurant.tax_rate)||0))/100;const service=Math.round(base*Math.max(0,Number(restaurant.service_rate)||0))/100;setPayValues(v=>({...v,tip,cash:v.transfer==="0"&&v.pos==="0"?String(Math.round((base+tax+service+Math.max(0,Number(tip)||0))*100)/100):v.cash}));}}/></label><label><span><Wallet size={15}/> Cash</span><input type="number" min="0" value={payValues.cash} onChange={e=>setPayValues({...payValues,cash:e.target.value})}/></label><label><span><Activity size={15}/> Transfer</span><input type="number" min="0" value={payValues.transfer} onChange={e=>setPayValues({...payValues,transfer:e.target.value})}/></label><label><span><CreditCard size={15}/> POS</span><input type="number" min="0" value={payValues.pos} onChange={e=>setPayValues({...payValues,pos:e.target.value})}/></label></div><div className="payment-summary"><div><span>Subtotal</span><b>{formatMoney(selectedPaymentSubtotal)}</b></div>{paymentDiscount>0&&<div><span>Discount</span><b>-{formatMoney(paymentDiscount)}</b></div>}{paymentTax>0&&<div><span>Tax ({Number(restaurant.tax_rate)||0}%)</span><b>{formatMoney(paymentTax)}</b></div>}{paymentService>0&&<div><span>Service ({Number(restaurant.service_rate)||0}%)</span><b>{formatMoney(paymentService)}</b></div>}{paymentTip>0&&<div><span>Tip</span><b>{formatMoney(paymentTip)}</b></div>}<div className="payment-due-row"><span>Amount due</span><b>{formatMoney(paymentDue)}</b></div><div><span>Payment entered</span><b>{formatMoney(payTotal)}</b></div><div className={Math.abs(paymentDue-payTotal)>0.009?"balance-error":"balance-ok"}><span>{payTotal>paymentDue?"Overpaid":payTotal<paymentDue?"Balance remaining":"Payment balanced"}</span><b>{formatMoney(Math.abs(paymentDue-payTotal))}</b></div></div><Button className="full" onClick={collectPayment} disabled={busy||payItems.length===0||Math.abs(paymentDue-payTotal)>0.009}>{busy?"Recording payment…":"Confirm payment"} <Check size={17}/></Button></Modal>}
    {modal==="receipt"&&payReceipt&&<Modal title="Payment receipt" subtitle={payReceipt.pendingSync?"Cash payment saved on this device. It is waiting to sync to the restaurant ledger.":"Payment has been saved to the restaurant ledger."} onClose={()=>setModal(null)}><div className="receipt" id="receipt"><div className="receipt-brand"><BrandMark/><div><b>{payReceipt.restaurant.name||"Business"}</b>{payReceipt.restaurant.address&&<small>{payReceipt.restaurant.address}</small>}{payReceipt.restaurant.phone&&<small>{payReceipt.restaurant.phone}</small>}</div></div><div className="receipt-meta"><span>{payReceipt.order.table_label||(payReceipt.restaurant.business_type==="restaurant"?"Takeaway order":"Sale receipt")}</span><span>{new Date(payReceipt.payment.createdAt||Date.now()).toLocaleString("en-NG")}</span></div><div className="receipt-reference">RECEIPT #{String(payReceipt.payment.id||"").slice(0,8).toUpperCase()}</div>{payReceipt.items.map((i:Item)=><div className="receipt-line" key={i.id}><span>{i.qty}× {i.name}</span><b>{formatMoney(Number(i.price)*Number(i.qty))}</b></div>)}{Number(payReceipt.payment.discount)>0&&<div className="receipt-line"><span>Discount</span><b>-{formatMoney(payReceipt.payment.discount)}</b></div>}{Number(payReceipt.payment.tax)>0&&<div className="receipt-line"><span>Tax</span><b>{formatMoney(payReceipt.payment.tax)}</b></div>}{Number(payReceipt.payment.service)>0&&<div className="receipt-line"><span>Service charge</span><b>{formatMoney(payReceipt.payment.service)}</b></div>}{Number(payReceipt.payment.tip)>0&&<div className="receipt-line"><span>Tip</span><b>{formatMoney(payReceipt.payment.tip)}</b></div>}<div className="receipt-line total"><span>Paid</span><b>{formatMoney(payReceipt.payment.due)}</b></div><div className="receipt-line"><span>Cash</span><b>{formatMoney(payReceipt.payment.breakdown.Cash)}</b></div><div className="receipt-line"><span>Transfer</span><b>{formatMoney(payReceipt.payment.breakdown.Transfer)}</b></div><div className="receipt-line"><span>POS</span><b>{formatMoney(payReceipt.payment.breakdown.POS)}</b></div><p className="receipt-thanks">{payReceipt.restaurant.receipt_footer||"Thank you. Please come again."}</p></div><div className="receipt-actions"><Button kind="soft" onClick={()=>window.print()}><Printer size={16}/> Print receipt</Button><Button onClick={()=>{setModal(null);setPayReceipt(null)}}>Done</Button></div></Modal>}
    {modal==="product"&&<Modal title={editingProductId?"Edit "+productLabel.toLowerCase():"Add "+productLabel.toLowerCase()} subtitle="Update its name, price, category and stock settings." onClose={()=>{setModal(null);setEditingProductId(null)}}><div className="form-grid">
      <label>{isRestaurant?"Item / dish name":"Product or service name"}<input value={newProduct.name} onChange={e=>setNewProduct({...newProduct,name:e.target.value})} placeholder={isRestaurant?"e.g. Jollof rice":"e.g. Paracetamol / T-shirt / Service"}/></label>
      <label>SKU / barcode<input value={newProduct.sku} onChange={e=>setNewProduct({...newProduct,sku:e.target.value})} placeholder="Optional item code"/></label>
      <label>Price ({restaurant.currency||"NGN"})<input type="number" min="0" value={newProduct.price} onChange={e=>setNewProduct({...newProduct,price:e.target.value})}/></label>
      <label>Cost price ({restaurant.currency||"NGN"})<input type="number" min="0" value={newProduct.costPrice} onChange={e=>setNewProduct({...newProduct,costPrice:e.target.value})}/></label>
      <label>Category<select value={newProduct.categoryId} onChange={e=>setNewProduct({...newProduct,categoryId:e.target.value})}><option value="">Uncategorised</option>{categories.map(cat=><option value={cat.id} key={cat.id}>{cat.name}</option>)}</select></label>
      {isRestaurant&&<label>Preparation station<select value={newProduct.station} onChange={e=>setNewProduct({...newProduct,station:e.target.value})}><option>Kitchen</option><option>Bar</option></select></label>}
      {businessType==="pharmacy"&&<><label>Batch / lot number<input value={newProduct.batchNumber} onChange={e=>setNewProduct({...newProduct,batchNumber:e.target.value})} placeholder="Batch or lot reference"/></label><label>Expiry date<input type="date" value={newProduct.expiresOn} onChange={e=>setNewProduct({...newProduct,expiresOn:e.target.value})}/></label></>}
      <label className="check-label"><input type="checkbox" checked={newProduct.trackStock} onChange={e=>setNewProduct({...newProduct,trackStock:e.target.checked})}/> Track stock quantity</label>
      {newProduct.trackStock&&<label>Current stock<input type="number" min="0" value={newProduct.stockQty} onChange={e=>setNewProduct({...newProduct,stockQty:e.target.value})}/></label>}
    </div>{error&&<p className="error-line">{error}</p>}<Button className="full" onClick={addProduct} disabled={busy||!newProduct.name.trim()||newProduct.price===""||!Number.isFinite(Number(newProduct.price))}>{busy?"Saving…":editingProductId?"Save changes":"Add to catalogue"} <Check size={16}/></Button></Modal>}
    {modal==="category"&&<Modal title={editingCategoryId?"Edit category":"Add category"} subtitle="Use categories to organise products and services." onClose={()=>setModal(null)}><label>Category name<input value={categoryForm.name} onChange={e=>setCategoryForm({name:e.target.value})} placeholder="e.g. Cold drinks, OTC, Groceries"/></label>{error&&<p className="error-line">{error}</p>}<Button className="full" onClick={saveCategory} disabled={busy||!categoryForm.name.trim()}>{editingCategoryId?"Save category":"Create category"}</Button></Modal>}
    {modal==="table"&&<Modal title={editingTableId?"Edit table":"Add table or service area"} subtitle="Give this location the name your staff use." onClose={()=>setModal(null)}><div className="form-grid"><label>Table / area name<input value={tableForm.label} onChange={e=>setTableForm({...tableForm,label:e.target.value})} placeholder="e.g. Patio 1, VIP 2"/></label><label>Section<input value={tableForm.section} onChange={e=>setTableForm({...tableForm,section:e.target.value})} placeholder="e.g. Main floor, Patio"/></label><label>Number of seats<input type="number" min="1" max="100" value={tableForm.seats} onChange={e=>setTableForm({...tableForm,seats:e.target.value})}/></label></div>{error&&<p className="error-line">{error}</p>}<Button className="full" onClick={saveTable} disabled={busy||!tableForm.label.trim()}>{editingTableId?"Save table":"Add to floor plan"}</Button></Modal>}
    {modal==="staff"&&<Modal title={editingStaffId?"Edit staff account":"Add team member"} subtitle="Give each person an individual username, role and private PIN." onClose={()=>{setModal(null);setEditingStaffId(null)}}><div className="form-grid">
      <label>Full name<input value={newStaff.name} onChange={e=>setNewStaff({...newStaff,name:e.target.value})} placeholder="Staff name"/></label>
      <label>Username<input autoCapitalize="none" value={newStaff.username} onChange={e=>setNewStaff({...newStaff,username:e.target.value.toLowerCase().replace(/\s/g,"")})} placeholder="Unique staff username"/></label>
      <label>Role<select value={newStaff.role} onChange={e=>setNewStaff({...newStaff,role:e.target.value})}>
        {role==="owner"&&<><option value="admin">Admin</option><option value="manager">Manager</option></>}
        <option value="cashier">Cashier</option><option value="waiter">{isRestaurant?"Waiter":"Sales assistant"}</option>
        {isRestaurant&&<option value="kitchen">Kitchen</option>}
      </select></label>
      <label>{editingStaffId?"New PIN (leave blank to keep current)":"Staff PIN"}<input inputMode="numeric" maxLength={6} value={newStaff.pin} onChange={e=>setNewStaff({...newStaff,pin:e.target.value.replace(/\D/g,"")})} placeholder={editingStaffId?"Optional 4–6 digits":"4–6 digits"}/></label>
    </div>{error&&<p className="error-line">{error}</p>}<Button className="full" onClick={addStaff} disabled={busy||!newStaff.name.trim()||!newStaff.username.trim()||(!editingStaffId&&newStaff.pin.length<4)||(!!newStaff.pin&&newStaff.pin.length<4)}>{editingStaffId?"Save staff changes":"Create staff account"}</Button></Modal>}
    {modal==="settings"&&<Modal title="Business settings" subtitle="A clearer control panel for your business identity, operations, money and receipts." onClose={()=>setModal(null)}><div className="settings-stack">
      <section className="settings-section"><div className="settings-section-heading"><span>01 / BUSINESS PROFILE</span><b>Identity and contact</b><small>These details identify your business across the workspace and on receipts.</small></div><div className="form-grid">
        <label>Business name<input value={settingsForm.name} onChange={e=>setSettingsForm({...settingsForm,name:e.target.value})} placeholder="Your registered or trading name"/></label>
        <label>Business type<select disabled={role!=="owner"} value={settingsForm.businessType} onChange={e=>setSettingsForm({...settingsForm,businessType:e.target.value,hasTables:e.target.value==="restaurant"?settingsForm.hasTables:false})}><option value="restaurant">Restaurant / food service</option><option value="pharmacy">Pharmacy</option><option value="retail">Retail store</option><option value="supermarket">Supermarket / mini-mart</option><option value="other">Other business</option></select></label>
        <label>Business phone<input value={settingsForm.phone} onChange={e=>setSettingsForm({...settingsForm,phone:e.target.value})} placeholder="Phone number shown on receipt"/></label>
        <label>Business address<input value={settingsForm.address} onChange={e=>setSettingsForm({...settingsForm,address:e.target.value})} placeholder="Street, city and state"/></label>
      </div></section>
      <section className="settings-section"><div className="settings-section-heading"><span>02 / REGIONAL & FINANCIAL</span><b>Currency, tax and service</b><small>These settings affect new transactions. Previously saved payment amounts remain unchanged.</small></div><div className="form-grid">
        <label>Operating currency<select disabled={role!=="owner"} value={settingsForm.currency} onChange={e=>setSettingsForm({...settingsForm,currency:e.target.value})}><option value="NGN">NGN · Nigerian naira</option><option value="USD">USD · US dollar</option><option value="GBP">GBP · Pound sterling</option><option value="EUR">EUR · Euro</option></select><small className="field-hint">Currency is locked after the first payment is recorded.</small></label>
        <label>Tax rate (%)<input disabled={role!=="owner"} type="number" min="0" max="100" step="0.1" value={settingsForm.taxRate} onChange={e=>setSettingsForm({...settingsForm,taxRate:e.target.value})}/></label>
        <label>Service charge (%)<input disabled={role!=="owner"} type="number" min="0" max="100" step="0.1" value={settingsForm.serviceRate} onChange={e=>setSettingsForm({...settingsForm,serviceRate:e.target.value})}/></label>
        <label>Low-stock alert threshold<input type="number" min="0" step="any" value={settingsForm.lowStockThreshold} onChange={e=>setSettingsForm({...settingsForm,lowStockThreshold:e.target.value})}/><small className="field-hint">Warn when tracked stock reaches this quantity or lower.</small></label>
      </div></section>
      <section className="settings-section"><div className="settings-section-heading"><span>03 / SERVICE OPERATIONS</span><b>How your team works</b><small>Keep the workspace aligned with the service model you actually use.</small></div>
        {settingsForm.businessType==="restaurant"?<label className="settings-toggle"><input disabled={role!=="owner"} type="checkbox" checked={settingsForm.hasTables} onChange={e=>setSettingsForm({...settingsForm,hasTables:e.target.checked})}/><span><b>Enable table service and floor plan</b><small>Show dining tables, table orders and floor occupancy.</small></span></label>:<div className="settings-info"><ShieldCheck size={16}/><span>Table service is available only for restaurant workspaces.</span></div>}
        {role!=="owner"&&<div className="settings-info"><ShieldCheck size={16}/><span>Only the Director can change business type, currency, tax, service charge or table-service configuration.</span></div>}
      </section>
      {settingsForm.businessType==="restaurant"&&<section className="settings-section"><div className="settings-section-heading"><span>04 / KITCHEN WORKFLOW</span><b>How food is prepared and tickets are received</b><small>Choose the workflow that matches your kitchen. You can change it later.</small></div><div className="form-grid"><label>Food preparation style<select disabled={role!=="owner"} value={settingsForm.prepMode} onChange={e=>setSettingsForm({...settingsForm,prepMode:e.target.value})}><option value="made_to_order">Prepare after each order</option><option value="pre_prepared">Food is already prepared and held ready</option></select><small className="field-hint">Pre-prepared orders appear ready for the waiter to collect. Made-to-order tickets start as new.</small></label><label>Kitchen ticket destination<select disabled={role!=="owner"} value={settingsForm.kitchenOutput} onChange={e=>setSettingsForm({...settingsForm,kitchenOutput:e.target.value})}><option value="screen">Kitchen screen / live queue</option><option value="printer">Bluetooth thermal printer</option></select><small className="field-hint">Printer mode opens the device print dialog. Pair the thermal printer with the waiter device and select it there.</small></label></div><div className="settings-info"><Printer size={16}/><span>Printer tickets are grouped by each menu item’s Preparation station (for example, Kitchen or Bar). The browser print dialog is used because Bluetooth printer pairing is managed by the device.</span></div>{role!=="owner"&&<div className="settings-info"><ShieldCheck size={16}/><span>Only the Director can change kitchen workflow settings.</span></div>}</section>}
      <section className="settings-section device-policy-section"><div className="settings-section-heading"><span>06 / DEVICES & STAFF ACCESS</span><b>Choose how every employee uses Restora</b><small>Set deployment model, shared-device sign-in, automatic locking and station profiles. Only the Director can save these business-wide rules.</small></div>
        {devicePolicyLoading?<div className="settings-info"><LoaderCircle size={16}/><span>Loading device policy…</span></div>:<>
          <div className="form-grid">
            <label>Device deployment model<select disabled={role!=="owner"} value={devicePolicy.accessMode} onChange={e=>setDevicePolicy(p=>({...p,accessMode:e.target.value}))}><option value="hybrid">Hybrid · personal and shared devices</option><option value="dedicated">Dedicated device per staff member</option><option value="shared_pin">Shared devices · individual PIN</option><option value="shared_nfc">Shared devices · NFC card</option><option value="personal_phone">Personal phones and tablets</option></select><small className="field-hint">Hybrid is the most flexible starting point for most businesses.</small></label>
            <label>Automatic idle lock<select disabled={role!=="owner"} value={devicePolicy.idleLockMinutes} onChange={e=>setDevicePolicy(p=>({...p,idleLockMinutes:Number(e.target.value)}))}><option value={0}>Disabled</option><option value={1}>1 minute</option><option value={3}>3 minutes</option><option value={5}>5 minutes</option><option value={10}>10 minutes</option><option value={15}>15 minutes</option><option value={30}>30 minutes</option></select></label>
            <label>Maximum session duration<select disabled={role!=="owner"} value={devicePolicy.sessionTimeoutMinutes} onChange={e=>setDevicePolicy(p=>({...p,sessionTimeoutMinutes:Number(e.target.value)}))}><option value={60}>1 hour</option><option value={120}>2 hours</option><option value={240}>4 hours</option><option value={480}>8 hours</option><option value={720}>12 hours</option><option value={1440}>24 hours</option></select></label>
          </div>
          <div className="device-policy-toggles">
            <label className="settings-toggle"><input disabled={role!=="owner"} type="checkbox" checked={devicePolicy.allowPersonalDevices} onChange={e=>setDevicePolicy(p=>({...p,allowPersonalDevices:e.target.checked}))}/><span><b>Allow personal phones and tablets</b><small>Employees may use their own approved devices.</small></span></label>
            <label className="settings-toggle"><input disabled={role!=="owner"} type="checkbox" checked={devicePolicy.allowSharedDevices} onChange={e=>setDevicePolicy(p=>({...p,allowSharedDevices:e.target.checked}))}/><span><b>Allow shared terminals</b><small>Several employees can use an approved station with separate sign-in.</small></span></label>
            <label className="settings-toggle"><input disabled={role!=="owner"} type="checkbox" checked={devicePolicy.requirePinOnShared} onChange={e=>setDevicePolicy(p=>({...p,requirePinOnShared:e.target.checked}))}/><span><b>Require individual PIN on shared devices</b><small>Prevent the next employee from inheriting the previous session.</small></span></label>
            <label className="settings-toggle"><input disabled={role!=="owner"} type="checkbox" checked={devicePolicy.nfcEnabled} onChange={e=>setDevicePolicy(p=>({...p,nfcEnabled:e.target.checked}))}/><span><b>Enable NFC staff-card sign-in</b><small>Use supported NFC hardware and issued Restora staff cards.</small></span></label>
          </div>
          <div className="device-profile-heading"><div><b>Device and station profiles</b><small>Describe the devices your business plans to use and which roles may use them.</small></div><button type="button" disabled={role!=="owner"||devicePolicy.deviceProfiles.length>=30} onClick={addDeviceProfile}><Plus size={15}/> Add station</button></div>
          <div className="device-profile-list">{devicePolicy.deviceProfiles.map((profile:any,index:number)=><div className="device-profile-row" key={index}>
            <label>Station name<input disabled={role!=="owner"} value={profile.name||""} onChange={e=>updateDeviceProfile(index,"name",e.target.value)} placeholder="e.g. Waiter tablet 1"/></label>
            <label>Device ownership<select disabled={role!=="owner"} value={profile.ownership||"shared"} onChange={e=>updateDeviceProfile(index,"ownership",e.target.value)}><option value="shared">Shared business device</option><option value="dedicated">Dedicated staff device</option><option value="personal">Staff-owned device</option></select></label>
            <label>Allowed role<select disabled={role!=="owner"} value={profile.role||"all"} onChange={e=>updateDeviceProfile(index,"role",e.target.value)}><option value="all">All roles</option><option value="waiter">Waiter / sales</option><option value="cashier">Cashier</option><option value="kitchen">Kitchen</option><option value="manager">Manager</option><option value="admin">Admin</option><option value="owner">Director</option></select></label>
            {role==="owner"&&<button type="button" className="device-profile-remove" aria-label="Remove station" onClick={()=>removeDeviceProfile(index)}><Trash2 size={16}/></button>}
          </div>)}{devicePolicy.deviceProfiles.length===0&&<p className="muted">No station profiles configured. Add a profile for each terminal or dedicated device.</p>}</div>
          <div className="settings-info"><ShieldCheck size={16}/><span>Important: NFC depends on compatible hardware and browser support. Basic NFC tags can be cloned. These profiles store your intended device setup; device enrollment, remote revocation and enforced idle/session expiry still require deeper session-security implementation.</span></div>
          {role==="owner"?<Button className="full" onClick={saveDevicePolicy} disabled={devicePolicySaving||devicePolicyLoading}>{devicePolicySaving?"Saving device policy…":"Save device and access settings"} <Check size={16}/></Button>:<div className="settings-info"><ShieldCheck size={16}/><span>Only the Director can change business-wide device policies.</span></div>}
        </>}
      </section>
      <section className="settings-section"><div className="settings-section-heading"><span>07 / WORKSPACE EXPERIENCE</span><b>Display and comfort</b><small>These preferences are saved on this device and do not change business records or other staff devices.</small></div>
        <div className="workspace-presets" aria-label="Workspace display presets">
          <div><b>Choose a starting setup</b><small>Apply a preset, then fine-tune the controls below.</small></div>
          <div className="workspace-preset-actions">
            <button type="button" onClick={()=>setInterfacePrefs({density:"compact",motion:"reduced",contrast:"standard",textSize:"normal",effects:"minimal"})}><span>⚡</span><b>Fast service</b><small>Compact and focused</small></button>
            <button type="button" onClick={()=>setInterfacePrefs({density:"comfortable",motion:"full",contrast:"soft",textSize:"normal",effects:"minimal"})}><span>◉</span><b>Balanced</b><small>Everyday operations</small></button>
            <button type="button" onClick={()=>setInterfacePrefs({density:"comfortable",motion:"reduced",contrast:"standard",textSize:"large",effects:"standard"})}><span>◎</span><b>Easy reading</b><small>Larger, clearer controls</small></button>
          </div>
        </div>
        <div className="workspace-role-note"><b>{roleLabel} workspace</b><span>{role==="kitchen"?"Prioritize clear ticket details and quick status updates.":role==="waiter"?"Use compact layouts for quick order entry while serving guests.":role==="cashier"?"Use stronger contrast and comfortable spacing for payment checks.":role==="manager"||role==="admin"?"Balance live operations with clear stock and staff information.":"Choose the display setup that best fits how your team works on this device."}</span></div>
        <div className="form-grid">
          <label>Interface density<select value={interfacePrefs.density} onChange={e=>setInterfacePrefs(v=>({...v,density:e.target.value==="compact"?"compact":"comfortable"}))}><option value="comfortable">Comfortable · more breathing room</option><option value="compact">Compact · fit more on screen</option></select><small className="field-hint">Controls spacing across dashboard cards and work surfaces.</small></label>
          <label>Motion preference<select value={interfacePrefs.motion} onChange={e=>setInterfacePrefs(v=>({...v,motion:e.target.value==="reduced"?"reduced":"full"}))}><option value="full">Standard transitions</option><option value="reduced">Reduced motion</option></select><small className="field-hint">Reduced motion minimizes interface movement and transitions.</small></label>
          <label>Visual contrast<select value={interfacePrefs.contrast} onChange={e=>setInterfacePrefs(v=>({...v,contrast:e.target.value==="standard"?"standard":"soft"}))}><option value="soft">Soft · less visual intensity</option><option value="standard">Standard · clearer separation</option></select><small className="field-hint">Adjusts border and surface definition, not business data.</small></label>
        </div>
          <label>Text size<select value={interfacePrefs.textSize} onChange={e=>setInterfacePrefs(v=>({...v,textSize:e.target.value==="large"?"large":e.target.value==="small"?"small":"normal"}))}><option value="small">Small · more information visible</option><option value="normal">Standard</option><option value="large">Large · easier reading</option></select><small className="field-hint">Adjusts general interface text size on this device.</small></label>
          <label>Visual effects<select value={interfacePrefs.effects} onChange={e=>setInterfacePrefs(v=>({...v,effects:e.target.value==="standard"?"standard":"minimal"}))}><option value="minimal">Minimal · calm surfaces</option><option value="standard">Standard · subtle depth</option></select><small className="field-hint">Controls decorative shadows and surface depth.</small></label>
        <div className="settings-info"><ShieldCheck size={16}/><span>Workspace-level settings above are stored by the business. Display preferences are local to this device, so each staff device can choose its own comfort level.</span></div>
      </section>
      <section className="settings-section"><div className="settings-section-heading"><span>05 / RECEIPTS</span><b>Customer-facing message</b><small>Shown at the bottom of printed receipts.</small></div><label>Receipt footer<input value={settingsForm.receiptFooter} onChange={e=>setSettingsForm({...settingsForm,receiptFooter:e.target.value})} placeholder="Thank you. Please come again."/></label></section>
    </div>{error&&<p className="error-line">{error}</p>}<p className="fine-print">Changing business type or turning off table service may alter the tools shown to your staff. Open table orders must be completed first. Existing table and sales history is retained.</p><Button className="full" onClick={saveSettings} disabled={busy||!settingsForm.name.trim()}>Save business settings <Check size={16}/></Button></Modal>}
    {modal==="stock"&&<Modal title="Receive or adjust stock" subtitle="Record stock received from a supplier or correct a stock count." onClose={()=>setModal(null)}><div className="form-grid">
      <label>Product<select value={stockForm.productId} onChange={e=>setStockForm({...stockForm,productId:e.target.value})}><option value="">Select a product</option>{products.filter(p=>p.available).map(p=><option key={p.id} value={p.id}>{p.name} · {Number(p.stock_qty)||0} in stock</option>)}</select></label>
      <label>Quantity change<input type="number" step="any" value={stockForm.quantity} onChange={e=>setStockForm({...stockForm,quantity:e.target.value})} placeholder="Positive adds stock, negative corrects"/></label>
      <label>Unit cost ({restaurant.currency||"NGN"})<input type="number" min="0" value={stockForm.costPrice} onChange={e=>setStockForm({...stockForm,costPrice:e.target.value})} placeholder="Optional new cost"/></label>
      <label>Supplier / reference<input value={stockForm.supplier} onChange={e=>setStockForm({...stockForm,supplier:e.target.value})} placeholder="Supplier name or invoice number"/></label>
      <label className="full-field">Reason<input value={stockForm.reason} onChange={e=>setStockForm({...stockForm,reason:e.target.value})} placeholder="Stock received, damaged, correction…"/></label>
    </div>{error&&<p className="error-line">{error}</p>}<p className="fine-print">Positive quantity adds stock. Negative quantity reduces it. Every movement is saved in the inventory history.</p><Button className="full" onClick={adjustStock} disabled={busy||!stockForm.productId||!stockForm.quantity||Number(stockForm.quantity)===0}>{busy?"Saving…":"Record stock movement"}</Button></Modal>}
    {modal==="shift"&&<Modal title="Close shift" subtitle="Count each payment method and review the variance before closing." onClose={()=>setModal(null)}><div className="shift-reconcile"><div className="shift-reconcile-head"><span>EXPECTED FROM RECORDED SALES</span><b>{activeShift?.opened_at?new Date(activeShift.opened_at).toLocaleString("en-NG",{dateStyle:"medium",timeStyle:"short"}):"Current shift"}</b></div>{(["cash","transfer","pos"] as const).map(method=>{const title=method==="cash"?"Cash":method==="transfer"?"Transfer":"POS";const variance=shiftVariance(method);return <div className="shift-reconcile-row" key={method}><span>{title}</span><b>{formatMoney(shiftExpected[method])}</b><strong className={variance===0?"balanced":variance<0?"short":"over"}>{variance===0?"Balanced":(variance>0?"Over ":"Short ")+formatMoney(Math.abs(variance))}</strong></div>})}</div><div className="form-grid"><label>Cash counted ({restaurant.currency||"NGN"})<input type="number" min="0" value={shiftCounts.cash} onChange={e=>setShiftCounts({...shiftCounts,cash:e.target.value})}/></label><label>Transfer counted ({restaurant.currency||"NGN"})<input type="number" min="0" value={shiftCounts.transfer} onChange={e=>setShiftCounts({...shiftCounts,transfer:e.target.value})}/></label><label>POS counted ({restaurant.currency||"NGN"})<input type="number" min="0" value={shiftCounts.pos} onChange={e=>setShiftCounts({...shiftCounts,pos:e.target.value})}/></label><label>Shift note<input value={shiftCounts.note} onChange={e=>setShiftCounts({...shiftCounts,note:e.target.value})} placeholder="Explain any difference (optional)"/></label></div><div className="shift-note"><ShieldCheck/><p>Expected totals include payments recorded since this shift was opened. Any overage or shortage is saved in the shift record.</p></div><Button className="full" onClick={closeShift} disabled={busy}>Close shift and save reconciliation <Check size={17}/></Button></Modal>}
  </div>;
}

function ReceiptIcon(){return <Printer size={18}/>}

function ReportsPanel({sales,orders,currency="NGN",businessType="restaurant",onRefresh,api}:{sales:AnyRow;orders:Order[];currency?:string;businessType?:string;onRefresh:()=>void;api:(path:string,options?:RequestInit)=>Promise<any>}){
  const [report,setReport]=useState<AnyRow|null>(null);
  const reloadReport=useCallback(()=>{api("reports").then(setReport).catch(()=>{})},[api]);
  useEffect(()=>{reloadReport()},[reloadReport]);
  const paidItems=orders.reduce((n,o)=>n+o.items.filter(i=>i.paid).length,0);
  return <section className="page"><div className="page-heading"><div><span className="eyebrow">BUSINESS PERFORMANCE</span><h1>Sales overview.</h1><p>See what’s coming through the till and which {businessType==="restaurant"?"menu items":"products"} are selling.</p></div><Button kind="soft" onClick={()=>{onRefresh();reloadReport()}}><RefreshCw size={16}/> Refresh</Button></div><div className="mini-stats"><div><span>Today’s collected sales</span><b>{money(sales.total,currency)}</b><small>{sales.count||0} successful payments</small></div><div><span>Cash received</span><b>{money(sales.cash,currency)}</b><small>Cash payments</small></div><div><span>Bank transfer</span><b>{money(sales.transfer,currency)}</b><small>Transfer payments</small></div><div><span>POS received</span><b>{money(sales.pos,currency)}</b><small>Card terminal payments</small></div></div><div className="section-head"><div><h2>Top-selling {businessType==="restaurant"?"menu items":"products"}</h2><p>Last 30 days</p></div></div><div className="report-list">{(report?.popular||[]).map((item:AnyRow,i:number)=><div className="report-row" key={item.name}><div className="rank">{String(i+1).padStart(2,"0")}</div><div className="report-name"><b>{item.name}</b><small>{Number(item.quantity)} items sold</small></div><b>{money(item.revenue,currency)}</b></div>)}{!report?.popular?.length&&<div className="empty-state"><BarChart3 size={22}/><b>Your sales story starts here</b><span>Your best-selling {businessType==="restaurant"?"items":"products"} will appear after completed payments.</span></div>}</div><div className="report-foot"><span>{paidItems} paid order lines in currently open tickets.</span><span>Amounts shown in {currency}.</span></div></section>
}
