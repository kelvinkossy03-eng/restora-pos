"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, AlertTriangle, CloudOff, CloudUpload, Download, ArrowRight, BarChart3, Check, ChefHat,
  ChevronDown, CircleDollarSign, Clock3, Coffee, Command, CornerDownLeft, CreditCard,
  LogOut, Minus, Moon, Nfc, Package, PanelLeftClose, PanelLeftOpen, Pencil, Plus, Printer, RefreshCw, Search,
  Settings, ShieldCheck, ShoppingBag, ShoppingCart, Sun, Table2, Trash2, Users, Utensils, Wallet, X, Zap
} from "lucide-react";
import { AuthError, NetworkError, dismissFailed, enqueue, flushQueue, getFailed, getQueue, retryFailed, uuid, type FailedOp, type QueuedOp } from "./offline";

type AnyRow = Record<string, any>;
type Tab = "pos" | "kitchen" | "cashier" | "reports" | "manage";
type Product = { id:string; category_id:string|null; name:string; sku?:string; price:string|number; cost_price?:string|number; batch_number?:string; expires_on?:string|null; station:string; track_stock:boolean; stock_qty:string|number; available:boolean; expired?:boolean };
type Item = { id:string; productId:string|null; name:string; price:string|number; qty:string|number; note:string; status:string; plate:number; paid:boolean };
type Order = { id:string; table_id:string|null; table_label:string|null; order_type:string; customer_name:string; note:string; created_at:string; updated_at:string; items:Item[] };

const money = (value:number|string|undefined,currency="NGN") => { try{return new Intl.NumberFormat("en-NG",{style:"currency",currency,minimumFractionDigits:0,maximumFractionDigits:2}).format(Number(value||0));}catch{return "NGN "+Number(value||0).toLocaleString("en-NG");} };
const dateTime = (value?:string) => value ? new Date(value).toLocaleTimeString("en-NG",{hour:"2-digit",minute:"2-digit"}) : "";
const statusTone = (status:string) => status==="ready"?"ready":status==="cooking"?"cooking":status==="served"?"served":"pending";
const ageLabel = (value?:string) => { if(!value)return "Just now"; const mins=Math.max(0,Math.floor((Date.now()-new Date(value).getTime())/60000)); return mins<1?"Just now":mins<60?`${mins} min ago`:`${Math.floor(mins/60)}h ${mins%60}m`; };

async function api(path:string, options:RequestInit={}) {
  let response:Response;
  try{response = await fetch("/api/"+path,{...options,headers:{"Content-Type":"application/json",...(options.headers||{})},cache:"no-store"});}
  catch{throw new NetworkError();}
  const data = await response.json().catch(()=>({error:"The server returned an unreadable response."}));
  if (response.status===401) throw new AuthError(data.error || "Sign in to continue.");
  if (response.status>=502&&response.status<=504) throw new NetworkError("The server is unreachable right now.");
  if (!response.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

function BrandMark(){return <span className="brand-mark" aria-label="Restora"><svg viewBox="0 0 48 48" role="img" aria-hidden="true"><path d="M13 36V12h12c6.5 0 10 3.1 10 8.2S31.5 29 25 29H13m12 0 10 8" fill="none" stroke="currentColor" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round"/><circle cx="35" cy="12" r="3.2" fill="#a5f3d0"/></svg></span>}
const greeting=()=>{const h=new Date().getHours();return h<12?"Good morning":h<17?"Good afternoon":"Good evening"};
const toneFor=(minutes:number)=>minutes>=20?"late":minutes>=10?"warn":"";
const minutesSince=(value?:string)=>value?Math.max(0,Math.floor((Date.now()-new Date(value).getTime())/60000)):0;
const roleName=(role:string)=>role==="owner"?"Director":role==="admin"?"Admin":role==="manager"?"Manager":role==="waiter"?"Sales staff":role==="kitchen"?"Kitchen staff":role==="cashier"?"Cashier":role;
function Button({children,onClick,kind="primary",disabled=false,className=""}:{children:React.ReactNode;onClick?:()=>void;kind?:"primary"|"ghost"|"soft"|"danger";disabled?:boolean;className?:string}){
  return <button disabled={disabled} className={"btn "+kind+" "+className} onClick={onClick}>{children}</button>
}
function InstallHelp({onClose}:{onClose:()=>void}){
  const ua=typeof navigator!=="undefined"?navigator.userAgent:"";
  const ios=/iphone|ipad|ipod/i.test(ua);
  return <Modal title="Install Restora" subtitle="Works offline once installed" onClose={onClose}><div className="modal-body">
    {ios?<ol className="install-steps"><li>Open this page in <b>Safari</b>.</li><li>Tap the <b>Share</b> button.</li><li>Choose <b>Add to Home Screen</b>, then <b>Add</b>.</li></ol>
    :<ol className="install-steps"><li>Open this page in <b>Chrome</b> or <b>Edge</b>.</li><li>Open the browser menu (⋮) and choose <b>Install app</b> or <b>Add to Home screen</b>.</li><li>Open Restora from your home screen or desktop. Connect once so it can save everything for offline use.</li></ol>}
    <p className="field-hint">After installing, sign in once while online. Orders, kitchen updates and payments then keep working without internet and upload automatically when you reconnect.</p>
    <div className="form-actions"><Button onClick={onClose}>Got it</Button></div>
  </div></Modal>
}
function Modal({title,subtitle,onClose,children,size,flush}:{title:string;subtitle?:string;onClose:()=>void;children:React.ReactNode;size?:"lg";flush?:boolean}){
  useEffect(()=>{const onKey=(e:KeyboardEvent)=>{if(e.key==="Escape")onClose()};window.addEventListener("keydown",onKey);return()=>window.removeEventListener("keydown",onKey)},[onClose]);
  return <div className="modal-backdrop" onMouseDown={(e)=>{if(e.target===e.currentTarget)onClose()}}><section className={"modal "+(size||"")} role="dialog" aria-modal="true" aria-label={title}><div className="modal-head"><div><h2>{title}</h2>{subtitle&&<p>{subtitle}</p>}</div><button className="icon-btn" onClick={onClose} aria-label="Close dialog"><X size={18}/></button></div><div className={"modal-body"+(flush?" flush":"")}>{children}</div></section></div>
}

const sendOp=(op:QueuedOp)=>api(op.path,{method:op.method,body:op.body});
const OFFLINE_KEY="restora-offline";
function saveOffline(v:{boot:any;me:any;snap:any}){try{localStorage.setItem(OFFLINE_KEY,JSON.stringify(v))}catch{}}
function saveOfflineSnap(snap:any){try{const raw=localStorage.getItem(OFFLINE_KEY);if(!raw)return;const v=JSON.parse(raw);v.snap=snap;localStorage.setItem(OFFLINE_KEY,JSON.stringify(v))}catch{}}
function loadOffline():{boot:any;me:any;snap:any}|null{try{const raw=localStorage.getItem(OFFLINE_KEY);return raw?JSON.parse(raw):null}catch{return null}}
function clearOffline(){try{localStorage.removeItem(OFFLINE_KEY)}catch{}}

export default function Home(){
  const [configured,setConfigured]=useState<boolean|null>(null);
  const [needsSetup,setNeedsSetup]=useState(false);
  const [session,setSession]=useState<AnyRow|null>(null);
  const [data,setData]=useState<AnyRow|null>(null);
  const [pending,setPending]=useState(0);
  const [failedOps,setFailedOps]=useState<FailedOp[]>([]);
  const [syncing,setSyncing]=useState(false);
  const [installEvent,setInstallEvent]=useState<any>(null);
  const [installed,setInstalled]=useState(false);
  const [installHelp,setInstallHelp]=useState(false);
  const restaurantIdRef=useRef<string|undefined>(undefined);
  const sessionRef=useRef<any>(null);
  const refreshRef=useRef<(()=>void)|null>(null);
  const [tab,setTab]=useState<Tab>("pos");
  const [loading,setLoading]=useState(true);
  const [connectionStatus,setConnectionStatus]=useState<"connected"|"offline">("connected");
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const [queryText,setQueryText]=useState("");
  const [category,setCategory]=useState("all");
  const [selectedTable,setSelectedTable]=useState<string|null>(null);
  const [cart,setCart]=useState<Array<{productId:string;name:string;price:number;qty:number;note:string;plate:number}>>([]);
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
  const [settingsForm,setSettingsForm]=useState({name:"",phone:"",address:"",receiptFooter:"",taxRate:"0",serviceRate:"0",currency:"NGN",businessType:"restaurant",hasTables:false,lowStockThreshold:"5"});
  const [stockForm,setStockForm]=useState({productId:"",quantity:"",costPrice:"",supplier:"",reason:"Stock received"});
  const [newStaff,setNewStaff]=useState({name:"",username:"",role:"cashier",pin:""});
  const [setup,setSetup]=useState({restaurantName:"",businessType:"restaurant",hasTables:false,ownerName:"",username:"",password:"",email:"",phone:"",address:""});
  const [login,setLogin]=useState({username:"",secret:"",method:"password"});
  const [nfcListening,setNfcListening]=useState(false);
  const [nfcMessage,setNfcMessage]=useState("");
  const [showSignup,setShowSignup]=useState(false);
  const [editingOrderId,setEditingOrderId]=useState<string|null>(null);
  const [shiftCounts,setShiftCounts]=useState({cash:"0",transfer:"0",pos:"0",note:""});
  const [theme,setTheme]=useState<"dark"|"light">("dark");
  const [collapsed,setCollapsed]=useState(false);
  const [menuOpen,setMenuOpen]=useState(false);
  const [cmdOpen,setCmdOpen]=useState(false);
  const [cmdQuery,setCmdQuery]=useState("");
  const [cmdIndex,setCmdIndex]=useState(0);
  const [cartOpen,setCartOpen]=useState(false);
  const [adminSection,setAdminSection]=useState("admin-catalogue");
  const [tableFilter,setTableFilter]=useState<"all"|"available"|"occupied"|"ready">("all");
  const [tableSearch,setTableSearch]=useState("");
  const [billSearch,setBillSearch]=useState("");

  const loadBootstrap=useCallback(async()=>{
    try{
      const [boot,me]=await Promise.all([api("bootstrap"),api("me")]);
      setConfigured(true);setNeedsSetup(!!boot.needsSetup);setSession(me.user||null);setTab(me.user?.role==="kitchen"?"kitchen":"pos");setConnectionStatus("connected");
      if(me.user){
        let snap=await api("snapshot");
        // Never submit queued work under the wrong restaurant after a different staff member signs in.
        if(getQueue().some(op=>op.restaurantId===snap.restaurant?.id)){
          try{
            const sync=await flushQueue(sendOp,snap.restaurant?.id,snap.user?.id);
            if(sync.synced)snap=await api("snapshot");
          }catch{}
        }
        setData(snap);saveOffline({boot,me,snap})
      }
      else{setData(null);clearOffline()}
      setError("");
    }catch(e){
      const message=e instanceof Error?e.message:"Unable to connect.";
      const cached=loadOffline();
      if(cached&&cached.me?.user&&!/sign in to continue|access has been disabled/i.test(message)){
        // Offline launch: reopen the last synced workspace (read-only until the connection returns).
        setConfigured(true);setNeedsSetup(false);setSession(cached.me.user);setTab(cached.me.user.role==="kitchen"?"kitchen":"pos");
        setData(cached.snap);setConnectionStatus("offline");setError("You're offline. Showing the last synced data.");
      }else{
        setConfigured(false);setConnectionStatus("offline");setData(null);setError(message);
      }
    }finally{setLoading(false)}
  },[]);

  const refresh=useCallback(async()=>{
    if(!session)return;
    try{
      if(getQueue().length){
        setSyncing(true);
        const r=await flushQueue(sendOp,restaurantIdRef.current,session?.id);
        setSyncing(false);
        if(r.synced)setNotice(r.synced===1?"1 offline change synced.":r.synced+" offline changes synced.");
        if(r.blocked==="network")throw new NetworkError();
        if(r.blocked==="auth")throw new AuthError();
      }
      const fresh=await api("snapshot");
      if(getQueue().length===0){setData(fresh);saveOfflineSnap(fresh)}
      if(fresh.user)setSession(fresh.user);
      setConnectionStatus("connected");setError("");
    }catch(e){
      setSyncing(false);
      if(e instanceof NetworkError){setConnectionStatus("offline");return}
      const message=e instanceof Error?e.message:"Unable to refresh.";
      if(e instanceof AuthError||message.toLowerCase().includes("access has been disabled")||message.toLowerCase().includes("sign in to continue")){
        setConnectionStatus("connected");clearOffline();setSession(null);setData(null);setTab("pos");setError(getQueue().length?"Your session expired. Sign in again to upload your offline changes.":message);
      }else{setError(message);setConnectionStatus("offline")}
    }
  },[session]);

  useEffect(()=>{
    const goOnline=()=>{if(sessionRef.current)refreshRef.current?.();else loadBootstrap()};
    const goOffline=()=>setConnectionStatus("offline");
    const wake=()=>{if(document.visibilityState==="visible"){navigator.serviceWorker?.getRegistration().then(r=>r?.update()).catch(()=>{});if(sessionRef.current)refreshRef.current?.()}};
    const sync=()=>{setPending(getQueue().length);setFailedOps(getFailed())};
    const beforeInstall=(e:Event)=>{e.preventDefault();setInstallEvent(e)};
    const didInstall=()=>{setInstalled(true);setInstallEvent(null)};
    sync();
    try{if(window.matchMedia("(display-mode: standalone)").matches||(navigator as any).standalone)setInstalled(true)}catch{}
    window.addEventListener("online",goOnline);window.addEventListener("offline",goOffline);window.addEventListener("restora-queue",sync);
    window.addEventListener("beforeinstallprompt",beforeInstall);window.addEventListener("appinstalled",didInstall);document.addEventListener("visibilitychange",wake);
    return()=>{window.removeEventListener("online",goOnline);window.removeEventListener("offline",goOffline);window.removeEventListener("restora-queue",sync);window.removeEventListener("beforeinstallprompt",beforeInstall);window.removeEventListener("appinstalled",didInstall);document.removeEventListener("visibilitychange",wake)};
  },[loadBootstrap]);
  useEffect(()=>{sessionRef.current=session;refreshRef.current=refresh;restaurantIdRef.current=data?.restaurant?.id},[session,refresh,data]);

  useEffect(()=>{loadBootstrap();if("serviceWorker" in navigator){
    // When a newer version of the app takes over, reload once so every screen shows the latest design.
    const had=!!navigator.serviceWorker.controller;let reloaded=false;
    navigator.serviceWorker.addEventListener("controllerchange",()=>{if(!had||reloaded||getQueue().length)return;reloaded=true;location.reload()});
  }
  if("serviceWorker" in navigator)navigator.serviceWorker.register("/sw.js",{updateViaCache:"none"}).then(r=>{r.update().catch(()=>{});return navigator.serviceWorker.ready}).then(reg=>{
      // Make sure everything this page already loaded is stored for offline use.
      const urls=performance.getEntriesByType("resource").map(r=>r.name).filter(u=>u.startsWith(location.origin)&&!u.includes("/api/"));
      reg.active?.postMessage({type:"CACHE_URLS",urls:[location.pathname,...urls]});
    }).catch(()=>{});},[loadBootstrap]);
  useEffect(()=>{const tap=(event:PointerEvent)=>{const target=event.target as HTMLElement|null;if(target?.closest("button,a,[role=button]")&&"vibrate" in navigator)navigator.vibrate?.(7)};document.addEventListener("pointerdown",tap,{passive:true});return()=>document.removeEventListener("pointerdown",tap)},[]);
  useEffect(()=>{if(!session)return;const timer=window.setInterval(refresh,5000);return()=>window.clearInterval(timer)},[session,refresh]);
  useEffect(()=>{if(!notice)return;const timer=window.setTimeout(()=>setNotice(""),2800);return()=>window.clearTimeout(timer)},[notice]);
  useEffect(()=>{try{const saved=localStorage.getItem("restora-theme");setTheme(saved==="light"||saved==="dark"?saved:(window.matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"));setCollapsed(localStorage.getItem("restora-sidebar")==="collapsed")}catch{}},[]);
  const toggleTheme=()=>{const next=theme==="dark"?"light":"dark";setTheme(next);document.documentElement.setAttribute("data-theme",next);try{localStorage.setItem("restora-theme",next)}catch{}};
  const toggleSidebar=()=>{setCollapsed(c=>{const next=!c;try{localStorage.setItem("restora-sidebar",next?"collapsed":"open")}catch{}return next})};
  useEffect(()=>{
    const onKey=(e:KeyboardEvent)=>{
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"){e.preventDefault();setCmdOpen(o=>!o);setCmdQuery("");setCmdIndex(0);setMenuOpen(false)}
      else if(e.key==="Escape"){setCmdOpen(false);setMenuOpen(false)}
    };
    window.addEventListener("keydown",onKey);return()=>window.removeEventListener("keydown",onKey);
  },[]);
  useEffect(()=>{if(!menuOpen)return;const close=(e:MouseEvent)=>{if(!(e.target as HTMLElement|null)?.closest(".menu-wrap"))setMenuOpen(false)};document.addEventListener("mousedown",close);return()=>document.removeEventListener("mousedown",close)},[menuOpen]);
  useEffect(()=>{if(modal==="order")setCartOpen(false)},[modal]);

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
  const patchData=(fn:(d:AnyRow)=>AnyRow)=>setData(d=>{if(!d)return d;const next=fn(d);saveOfflineSnap(next);return next});
  /** Runs a change online when possible; otherwise stores it on this device (and updates the screen) to sync later. */
  const runOrQueue=async(op:{path:string;method:"POST"|"PATCH"|"DELETE";body:string;label:string},optimistic:()=>AnyRow):Promise<{result:AnyRow;queued:boolean}>=>{
    if(navigator.onLine!==false&&getQueue().length===0){
      try{return {result:await api(op.path,{method:op.method,body:op.body}),queued:false}}
      catch(e){if(!(e instanceof NetworkError))throw e}
    }
    enqueue({...op,restaurantId:data?.restaurant?.id||restaurantIdRef.current||"",userId:session?.id||sessionRef.current?.id||""});
    const result=optimistic();
    if(navigator.onLine!==false)window.setTimeout(()=>refreshRef.current?.(),400);
    return {result,queued:true};
  };
  const installApp=async()=>{
    if(installEvent){installEvent.prompt();try{await installEvent.userChoice}catch{}setInstallEvent(null)}
    else setInstallHelp(true);
  };
  const logout=async()=>{
    if(getQueue().length&&!window.confirm("You have "+getQueue().length+" change(s) not yet uploaded. They stay saved on this device and upload after you sign in again while online. Sign out now?"))return;
    try{await api("auth/logout",{method:"POST",body:"{}"})}catch{}clearOffline();setSession(null);setData(null);setTab("pos");setCart([]);};
  const finishSignIn=async(r:AnyRow)=>{
    let fresh=await api("snapshot");
    // The authenticated snapshot identifies the tenant before any local queue is replayed.
    if(getQueue().some(op=>op.restaurantId===fresh.restaurant?.id)){
      try{
        const sync=await flushQueue(sendOp,fresh.restaurant?.id,fresh.user?.id);
        if(sync.synced)fresh=await api("snapshot");
      }catch{}
    }
    setSession(fresh.user||r.user);setData(fresh);setTab((fresh.user||r.user).role==="kitchen"?"kitchen":"pos");setConnectionStatus("connected");setNfcListening(false);setNfcMessage("");notify("Welcome back, "+(r.user?.name||"team member"));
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
    setSelectedTable(tableId);setOrderType(type);setEditingOrderId(orderId);setCart([]);setCustomer("");setOrderNote("");setQueryText("");setCategory("all");setModal("order");
  };
  const addToCart=(product:Product)=>{
    setCart(items=>{
      const found=items.find(i=>i.productId===product.id);
      if(found)return items.map(i=>i.productId===product.id?{...i,qty:i.qty+1}:i);
      return [...items,{productId:product.id,name:product.name,price:Number(product.price),qty:1,note:"",plate:1}];
    });
  };
  const changeQty=(productId:string,delta:number)=>{
    setCart(items=>items.map(i=>i.productId===productId?{...i,qty:i.qty+delta}:i).filter(i=>i.qty>0));
  };
  const sendOrder=async()=>{
    if(!cart.length)return;
    setBusy(true);
    try{
      const now=new Date().toISOString();
      const lines=cart.map(i=>({id:uuid(),productId:i.productId,qty:i.qty,plate:i.plate,note:i.note}));
      const localItems=cart.map((i,n)=>({id:lines[n].id,productId:i.productId,name:i.name,price:i.price,qty:i.qty,note:i.note,status:"pending",plate:i.plate,paid:false}));
      const label=editingOrderId?"Add items to an order":"New order";
      let r:AnyRow,queued=false;
      if(editingOrderId){
        const id=editingOrderId;
        ({result:r,queued}=await runOrQueue({path:"orders/"+id+"/items",method:"POST",body:JSON.stringify({items:lines,note:orderNote}),label},()=>{
          patchData(d=>({...d,orders:d.orders.map((o:AnyRow)=>o.id===id?{...o,note:orderNote||o.note,updated_at:now,items:[...o.items,...localItems]}:o)}));
          return {order:{id}};
        }));
      }else{
        const orderId=uuid();
        const payload={id:orderId,tableId:selectedTable,orderType,customerName:customer,note:orderNote,items:lines};
        ({result:r,queued}=await runOrQueue({path:"orders",method:"POST",body:JSON.stringify(payload),label},()=>{
          const table=(data?.tables||[]).find((t:AnyRow)=>t.id===selectedTable);
          const order={id:orderId,table_id:selectedTable||null,table_label:table?.label||null,order_type:orderType,customer_name:customer,note:orderNote,status:"open",created_at:now,updated_at:now,items:localItems};
          patchData(d=>({...d,orders:[order,...d.orders]}));
          return {order};
        }));
      }
      setModal(null);setCart([]);setEditingOrderId(null);if(!queued)await refresh();
      notify(queued?"Saved on this device. It will sync when you're back online.":isRestaurant?(editingOrderId?"Items added to the order.":"Order sent to kitchen."):(editingOrderId?"Items added to the sale.":"Sale saved. Ready for checkout."));
      setActiveOrder(r.order);if(!isRestaurant)setTab("cashier");
    }catch(e){setError(e instanceof Error?e.message:"Could not send order.");}
    finally{setBusy(false)}
  };
  const updateItem=async(itemId:string,status:string)=>{
    try{
      const {queued}=await runOrQueue({path:"items/"+itemId,method:"PATCH",body:JSON.stringify({status}),label:"Kitchen ticket update"},()=>{
        patchData(d=>({...d,orders:d.orders.map((o:AnyRow)=>({...o,items:o.items.map((it:AnyRow)=>it.id===itemId?{...it,status}:it)}))}));
        return {};
      });
      if(!queued)await refresh();
      notify(queued?"Saved on this device. It will sync when you're back online.":status==="ready"?"Dish marked ready.":"Kitchen ticket updated.");
    }catch(e){setError(e instanceof Error?e.message:"Could not update item.")}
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
      const order=activeOrder,itemIds=[...payItems],paymentId=uuid();
      const body={id:paymentId,orderId:order.id,itemIds,cash:payValues.cash,transfer:payValues.transfer,pos:payValues.pos,discount:payValues.discount,tip:payValues.tip};
      const {result:r,queued}=await runOrQueue({path:"payments",method:"POST",body:JSON.stringify(body),label:"Payment for "+(order.table_label||order.customer_name||"an order")},()=>{
        const breakdown={Cash:Math.max(0,Number(payValues.cash)||0),Transfer:Math.max(0,Number(payValues.transfer)||0),POS:Math.max(0,Number(payValues.pos)||0)};
        const payment={id:paymentId,createdAt:new Date().toISOString(),subtotal:selectedPaymentSubtotal,discount:paymentDiscount,tip:paymentTip,tax:paymentTax,service:paymentService,due:paymentDue,breakdown};
        patchData(d=>{
          const orders=d.orders.map((o:AnyRow)=>o.id===order.id?{...o,items:o.items.map((it:AnyRow)=>itemIds.includes(it.id)?{...it,paid:true}:it)}:o).filter((o:AnyRow)=>o.items.some((it:AnyRow)=>!it.paid));
          const sales=d.sales?{...d.sales,total:Number(d.sales.total)+paymentDue,count:Number(d.sales.count)+1,cash:Number(d.sales.cash)+breakdown.Cash,transfer:Number(d.sales.transfer)+breakdown.Transfer,pos:Number(d.sales.pos)+breakdown.POS}:d.sales;
          return {...d,orders,sales};
        });
        return {payment};
      });
      setPayReceipt({order,payment:r.payment,items:order.items.filter(i=>itemIds.includes(i.id)),restaurant});
      setModal("receipt");if(!queued)await refresh();notify(queued?"Payment saved on this device. It will sync when you're back online.":"Payment recorded successfully.");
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
    try{
      const {result,queued}=await runOrQueue({path:"orders/"+id+"/cancel",method:"POST",body:"{}",label:"Cancel an order"},()=>{
        const target=(data?.orders||[]).find((o:AnyRow)=>o.id===id);
        patchData(d=>({...d,orders:d.orders.filter((o:AnyRow)=>o.id!==id)}));
        return {cancelledItems:target?target.items.filter((i:AnyRow)=>!i.paid).length:0};
      });
      if(!queued)await refresh();
      notify(queued?"Cancellation saved on this device. It will sync when you're back online.":result.cancelledItems+" unpaid "+(result.cancelledItems===1?"item":"items")+" cancelled. The table or stock reservation has been released.");
    }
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
    setSettingsForm({name:restaurant.name||"",phone:restaurant.phone||"",address:restaurant.address||"",receiptFooter:restaurant.receipt_footer||"",taxRate:String(restaurant.tax_rate||0),serviceRate:String(restaurant.service_rate||0),currency:restaurant.currency||"NGN",businessType:businessType,hasTables:!!restaurant.has_tables,lowStockThreshold:String(restaurant.low_stock_threshold??5)});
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
      await api("inventory/adjust",{method:"POST",body:JSON.stringify({...stockForm,quantity:Number(stockForm.quantity),costPrice:stockForm.costPrice===""?undefined:Number(stockForm.costPrice)})});
      setModal(null);setStockForm({productId:"",quantity:"",costPrice:"",supplier:"",reason:"Stock received"});await refresh();notify("Inventory updated and movement recorded.");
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

  if(loading)return <main className="boot-screen"><BrandMark/><div className="spinner"/><p>Preparing your workspace…</p></main>;

  if(!configured){
    const missingDatabase=error.toLowerCase().includes("database_url");
    return <main className="auth-center"><section className="auth-card">
      <div className="auth-icon"><ShieldCheck size={24}/></div>
      <span className="eyebrow">{missingDatabase?"Database connection required":"Workspace connection"}</span>
      <h1>{missingDatabase?"Connect your database to get started.":"Restora can’t reach your workspace."}</h1>
      {missingDatabase?<>
        <p className="lead">Connect the production workspace to its Neon PostgreSQL database. Your sales, users and catalogue live in the database, not only on this phone.</p>
        <div className="setup-steps">
          <div><span>1</span><p>Open Vercel → tableside-pos → Settings → Environment Variables.</p></div>
          <div><span>2</span><p>Add DATABASE_URL using the production Neon connection string.</p></div>
          <div><span>3</span><p>Redeploy. Your business sign-in will appear here.</p></div>
        </div>
        <a className="btn primary full" href="https://vercel.com/kelvinkossy03-2247/tableside-pos/settings/environment-variables" target="_blank" rel="noreferrer">Open Vercel settings <ArrowRight size={17}/></a>
        <small>AUTH_SECRET is managed by this project. Never paste database credentials into chat.</small>
      </>:<>
        <p className="lead">{error||"The service is temporarily unavailable. Check your connection and try again."}</p>
        <Button className="full" onClick={()=>{setLoading(true);loadBootstrap()}}>Retry connection <RefreshCw size={16}/></Button>
        <small>Your business data has not been cleared by this connection error.</small>
      </>}
    </section></main>;
  }

  const heroPanel=<aside className="auth-hero">
    <div className="auth-hero-top"><BrandMark/><b>restora</b></div>
    <div className="auth-hero-body">
      <h1>Every shift, <em>under control.</em></h1>
      <p>One clear view of orders, people, stock and payments — built for the pace of real businesses.</p>
      <ul className="auth-points">
        <li><ShoppingBag size={18}/>Fast ordering for tables, takeaway and counter sales</li>
        <li><ChefHat size={18}/>Live kitchen queue that reaches every screen instantly</li>
        <li><Wallet size={18}/>Split payments, shift cash-up and printed receipts</li>
      </ul>
    </div>
    <div className="auth-hero-foot">Restora Systems · Built for the work behind the counter</div>
  </aside>;

  if(needsSetup||showSignup){
    const types:Array<[string,string,any]>=[["restaurant","Restaurant",Utensils],["pharmacy","Pharmacy",Package],["retail","Retail",ShoppingBag],["supermarket","Supermarket",ShoppingCart],["other","Other",Zap]];
    return <main className="auth-split">
      {heroPanel}
      <section className="auth-panel"><div className="auth-card wide">
        <div className="auth-mobile-brand"><BrandMark/><b>restora</b></div>
        <span className="eyebrow">New workspace</span>
        <h2>Set up your business</h2>
        <p className="lead">Create a private operating space for your team. Your business type shapes the tools and workflows you start with.</p>
        <div className="type-cards" role="group" aria-label="Business type">
          {types.map(([value,label,Icon])=><button type="button" key={value} className={"type-card "+(setup.businessType===value?"selected":"")} onClick={()=>setSetup({...setup,businessType:value,hasTables:value==="restaurant"?setup.hasTables:false})}><Icon size={22}/>{label}</button>)}
        </div>
        <div className="form-grid">
          <label className="full-field">Business name<input value={setup.restaurantName} onChange={e=>setSetup({...setup,restaurantName:e.target.value})} placeholder="e.g. Village Kitchen or Kosi Pharmacy"/></label>
          <label>Your full name<input value={setup.ownerName} onChange={e=>setSetup({...setup,ownerName:e.target.value})} placeholder="Owner / Director name"/></label>
          <label>Owner email<input type="email" value={setup.email} onChange={e=>setSetup({...setup,email:e.target.value})} placeholder="you@example.com"/></label>
          <label>Login username<input autoCapitalize="none" value={setup.username} onChange={e=>setSetup({...setup,username:e.target.value})} placeholder="Choose a unique username"/></label>
          <label>Password<input type="password" value={setup.password} onChange={e=>setSetup({...setup,password:e.target.value})} placeholder="At least 8 characters"/></label>
          <label>Phone number<input value={setup.phone} onChange={e=>setSetup({...setup,phone:e.target.value})} placeholder="Business phone"/></label>
          <label>Business address<input value={setup.address} onChange={e=>setSetup({...setup,address:e.target.value})} placeholder="Business address"/></label>
          {setup.businessType==="restaurant"&&<label className="check-label setup-toggle"><input type="checkbox" checked={setup.hasTables} onChange={e=>setSetup({...setup,hasTables:e.target.checked})}/> This business uses table service</label>}
        </div>
        {error&&<p className="error-line">{error}</p>}
        <Button className="full" onClick={createRestaurant} disabled={busy||!setup.restaurantName||!setup.ownerName||!setup.email||!setup.username||setup.password.length<8}>{busy?"Creating workspace…":"Create workspace"} <ArrowRight size={17}/></Button>
        <p className="fine-print">Your workspace is private. Products, prices, staff and service areas can be configured after setup.</p>
        {!needsSetup&&<p className="auth-alt">Already have a workspace? <button onClick={()=>setShowSignup(false)}>Sign in</button></p>}
      </div></section>
    </main>;
  }

  if(!session){
    return <main className="auth-split">
      {heroPanel}
      <section className="auth-panel"><div className="auth-card">
        <div className="auth-mobile-brand"><BrandMark/><b>restora</b></div>
        <span className="eyebrow">Workspace sign-in</span>
        <h1>Welcome back</h1>
        <p className="lead">Sign in with the account created for your business. Restora opens the tools assigned to your role.</p>
        {pending>0&&<div className="sync-bar" role="status"><CloudUpload size={17}/><span>{pending} offline change{pending===1?"":"s"} saved on this device. Sign in while online to upload {pending===1?"it":"them"}.</span></div>}
        {!installed&&<button type="button" className="btn soft full install-login" onClick={installApp}><Download size={17}/>Install app for offline use</button>}
        <button type="button" className="nfc-btn" onClick={startNfcLogin} disabled={busy||nfcListening}>
          <Nfc size={20}/>
          <span><b>{nfcListening?"Waiting for card…":"Tap staff NFC card"}</b><small>{nfcListening?"Hold the card near the back of this phone":"Sign in without typing a username or PIN"}</small></span>
          <ArrowRight size={17}/>
        </button>
        {nfcMessage&&<p className="nfc-status">{nfcMessage}</p>}
        <div className="divider">or sign in manually</div>
        <div className="auth-fields" style={{marginTop:16}}>
          <label>Username<input autoComplete="username" autoCapitalize="none" value={login.username} onChange={e=>setLogin({...login,username:e.target.value})} placeholder="Enter your username"/></label>
          <label>Sign in with<div className="choice-row"><button type="button" className={login.method==="password"?"selected":""} onClick={()=>setLogin({...login,method:"password",secret:""})}>Password</button><button type="button" className={login.method==="pin"?"selected":""} onClick={()=>setLogin({...login,method:"pin",secret:""})}>Staff PIN</button></div></label>
          <label>{login.method==="pin"?"4–6 digit PIN":"Password"}<input autoComplete={login.method==="pin"?"one-time-code":"current-password"} type="password" inputMode={login.method==="pin"?"numeric":"text"} maxLength={login.method==="pin"?6:undefined} value={login.secret} onKeyDown={e=>{if(e.key==="Enter"&&!busy&&login.username.trim()&&login.secret.trim())signIn()}} onChange={e=>setLogin({...login,secret:login.method==="pin"?e.target.value.replace(/\D/g,"").slice(0,6):e.target.value})} placeholder={login.method==="pin"?"Enter your 4–6 digit PIN":"Enter your password"}/></label>
        </div>
        {error&&<p className="error-line">{error}</p>}
        <Button className="full" onClick={signIn} disabled={busy||!login.username.trim()||!login.secret.trim()||(login.method==="pin"&&login.secret.length<4)}>{busy?"Signing in…":"Enter workspace"} <ArrowRight size={17}/></Button>
        <p className="fine-print" style={{textAlign:"center"}}>Your role determines what you can see and do. Contact your Director if you need access changed.</p>
        <p className="auth-alt">New to Restora? <button onClick={()=>{setError("");setShowSignup(true)}}>Create a business workspace</button></p>
      </div></section>
    </main>;
  }

  /* ---------- Signed-in application ---------- */
  const currentNav=nav.find(n=>n.id===tab);
  const firstName=String(session.name||"there").split(" ")[0];
  const todayLabel=new Date().toLocaleDateString("en-NG",{weekday:"long",day:"numeric",month:"long"});

  type Cmd={id:string;group:string;label:string;hint?:string;icon:any;run:()=>void};
  const commands:Cmd[]=[
    ...nav.map(n=>({id:"go-"+n.id,group:"Go to",label:n.label,icon:n.icon,run:()=>setTab(n.id)})),
    {id:"new-order",group:"Actions",label:isRestaurant?"New takeaway order":"New sale",hint:"Start now",icon:Plus,run:()=>{setTab("pos");startOrder(null,"takeaway")}},
    ...(canManage?[
      {id:"add-product",group:"Actions",label:"Add "+productLabel.toLowerCase(),icon:Package,run:()=>{setTab("manage");openProductForm()}},
      {id:"add-staff",group:"Actions",label:"Add team member",icon:Users,run:()=>{setTab("manage");openStaffForm()}},
      {id:"settings",group:"Actions",label:"Business settings",icon:Settings,run:()=>{setTab("manage");openSettings()}}
    ]:[]),
    ...(hasTableService&&["owner","admin","manager","waiter","cashier"].includes(role)?tables.map(t=>({id:"table-"+t.id,group:"Tables",label:String(t.label),hint:String(t.section||"Main floor"),icon:Table2,run:()=>{setTab("pos");const order=displayOrders.find(o=>o.table_id===t.id);startOrder(t.id,"dine_in",order?.id||null)}})):[]),
    {id:"theme",group:"Preferences",label:"Switch to "+(theme==="dark"?"light":"dark")+" theme",icon:theme==="dark"?Sun:Moon,run:toggleTheme},
    {id:"refresh",group:"Preferences",label:"Refresh workspace",icon:RefreshCw,run:()=>{refresh()}},
    {id:"signout",group:"Preferences",label:"Sign out",icon:LogOut,run:()=>{logout()}}
  ];
  const cmdResults=commands.filter(c=>(c.label+" "+c.group+" "+(c.hint||"")).toLowerCase().includes(cmdQuery.trim().toLowerCase()));
  const runCommand=(c?:Cmd)=>{if(!c)return;setCmdOpen(false);setCmdQuery("");c.run()};

  const baseFor=(ids:string[],discount:string)=>{const sub=activeOrder?activeOrder.items.filter(i=>ids.includes(i.id)&&!i.paid).reduce((s,i)=>s+Number(i.price)*Number(i.qty),0):0;return Math.max(0,sub-Math.max(0,Number(discount)||0))};
  const dueFor=(base:number,tip:string)=>{const tax=Math.round(base*Math.max(0,Number(restaurant.tax_rate)||0))/100;const service=Math.round(base*Math.max(0,Number(restaurant.service_rate)||0))/100;return Math.round((base+tax+service+Math.max(0,Number(tip)||0))*100)/100};
  const cartCount=cart.reduce((n,i)=>n+i.qty,0);
  const cartTotal=cart.reduce((s,i)=>s+i.qty*i.price,0);
  const goAdmin=(id:string)=>{setAdminSection(id);document.getElementById(id)?.scrollIntoView({behavior:"smooth",block:"start"})};
  const firstUnpaidStatus=(o:Order)=>o.items.find(i=>!i.paid)?.status||"pending";

  return <div className={"app-shell"+(collapsed?" collapsed":"")}>
    <aside className="sidebar">
      <div className="nav-brand"><BrandMark/><div><b>restora</b><span>Point of sale</span></div></div>
      <div className="nav-label">Workspace</div>
      <nav className="nav-links" aria-label="Main navigation">{nav.map(item=>{const Icon=item.icon;return <button key={item.id} title={item.label} className={"side-link "+(tab===item.id?"active":"")} onClick={()=>setTab(item.id)}><Icon size={19}/><span className="side-label">{item.label}</span>{item.id==="kitchen"&&readyCount>0&&<em>{readyCount}</em>}</button>})}</nav>
      <div className="nav-bottom">
        <button className="side-link" onClick={toggleSidebar} title={collapsed?"Expand sidebar":"Collapse sidebar"}>{collapsed?<PanelLeftOpen size={19}/>:<PanelLeftClose size={19}/>}<span className="side-label">Collapse</span></button>
        <div className={"connection "+(connectionStatus==="connected"?"":"offline")}><i/><span>{connectionStatus==="connected"?"Connected":"Offline · saving on this device"}</span></div>
        <div className="user-chip"><div className="avatar">{String(session.name||"U").slice(0,1).toUpperCase()}</div><div><b>{session.name}</b><small>{roleLabel} · {restaurant.name||businessTypeLabel}</small></div><button title="Sign out" onClick={logout}><LogOut size={17}/></button></div>
      </div>
    </aside>

    <main className="main-area">
      <header className="topbar">
        <div className="mobile-brand"><BrandMark/><div><b>{restaurant.name||"Restora"}</b><small>{currentNav?.label||"Orders"}</small></div></div>
        <div className="breadcrumb"><span>{restaurant.name||businessTypeLabel}</span><span className="breadcrumb-slash">/</span><b>{currentNav?.label||"Orders"}</b></div>
        <div className="top-actions">
          <button className="cmd-trigger" onClick={()=>{setCmdOpen(true);setCmdQuery("");setCmdIndex(0)}} aria-label="Search and commands"><Search size={16}/><span>Search or jump to…</span><span className="kbd-group"><kbd className="kbd">⌘</kbd><kbd className="kbd">K</kbd></span></button>
          <span className={"live-pill "+(connectionStatus==="connected"&&!pending?"":"offline")}><i/>{syncing?"Syncing…":connectionStatus==="connected"?(pending?pending+" to sync":"Live"):(pending?"Offline · "+pending+" saved":"Offline")}</span>
          {!installed&&<button className="btn soft install-btn" onClick={installApp} title="Install the app to use it offline"><Download size={16}/><span>Install app</span></button>}
          <button className="icon-btn refresh-btn" onClick={refresh} title="Refresh workspace" aria-label="Refresh workspace"><RefreshCw size={17}/></button>
          <button className="icon-btn theme-toggle" onClick={toggleTheme} title="Switch theme" aria-label="Switch theme">{theme==="dark"?<Sun size={17}/>:<Moon size={17}/>}</button>
          <div className="menu-wrap">
            <button className="profile-btn" onClick={()=>setMenuOpen(o=>!o)} aria-haspopup="menu" aria-expanded={menuOpen}><div className="avatar">{String(session.name||"U").slice(0,1).toUpperCase()}</div><span className="profile-name">{firstName}</span><ChevronDown size={15}/></button>
            {menuOpen&&<div className="menu" role="menu">
              <div className="menu-head"><div className="avatar">{String(session.name||"U").slice(0,1).toUpperCase()}</div><div><b>{session.name}</b><small>{roleLabel} · {restaurant.name||businessTypeLabel}</small></div></div>
              <button className="menu-item" role="menuitem" onClick={()=>{toggleTheme();setMenuOpen(false)}}>{theme==="dark"?<Sun size={17}/>:<Moon size={17}/>}{theme==="dark"?"Light theme":"Dark theme"}</button>
              <button className="menu-item" role="menuitem" onClick={()=>{refresh();setMenuOpen(false)}}><RefreshCw size={17}/>Refresh workspace</button>
              {!installed&&<button className="menu-item" role="menuitem" onClick={()=>{setMenuOpen(false);installApp()}}><Download size={17}/>Install app for offline use</button>}
              <button className="menu-item danger" role="menuitem" onClick={()=>{setMenuOpen(false);logout()}}><LogOut size={17}/>Sign out</button>
            </div>}
          </div>
        </div>
      </header>

      {connectionStatus==="offline"&&<div className="sync-bar offline" role="status"><CloudOff size={17}/><span>You're offline. You can keep taking orders, updating the kitchen and collecting payments — everything is saved on this device and uploads automatically when you reconnect.</span></div>}
      {connectionStatus==="connected"&&pending>0&&<div className="sync-bar" role="status"><CloudUpload size={17}/><span>{syncing?"Uploading":"Waiting to upload"} {pending} offline change{pending===1?"":"s"}…</span></div>}
      {failedOps.length>0&&<div className="sync-bar failed" role="alert"><AlertTriangle size={17}/><div><b>{failedOps.length} offline change{failedOps.length===1?" was":"s were"} not accepted by the server</b>{failedOps.slice(0,4).map(f=><p key={f.id}>{f.label}: {f.error}{/must equal/i.test(f.error)?" Prices or tax changed while you were offline — collect this payment again from the Cashier.":""}</p>)}<button className="text-btn" onClick={()=>{try{retryFailed();setPending(getQueue().length);setFailedOps(getFailed());refreshRef.current?.()}catch(e){setError(e instanceof Error?e.message:"Unable to restore failed changes.")}}}>Retry failed changes</button></div><button onClick={()=>dismissFailed()} aria-label="Dismiss"><X size={16}/></button></div>}
      {error&&<div className="alert-bar" role="alert"><span>{error}</span><button onClick={()=>setError("")} aria-label="Dismiss"><X size={16}/></button></div>}

      {tab==="pos"&&<section className="page">
        <div className="page-heading">
          <div><span className="eyebrow">{todayLabel}</span><h1>{greeting()}, {firstName}</h1><p>{displayOrders.length===0?"Everything is quiet. New tickets will appear here the moment service starts.":displayOrders.length+(displayOrders.length===1?" ticket is":" tickets are")+" in progress"+(readyCount>0?" and "+readyCount+(readyCount===1?" item is":" items are")+" ready to serve.":".")}</p></div>
          <div className="page-actions"><Button onClick={()=>startOrder(null,"takeaway")}><Plus size={17}/> {isRestaurant?"New takeaway":"New sale"}</Button></div>
        </div>

        <div className="stat-grid">
          <article className="stat-card"><div className="stat-top"><span className="stat-label">Open orders</span><span className="stat-icon"><ShoppingBag size={18}/></span></div><b className="stat-value">{displayOrders.length}</b><div className="stat-sub">{displayOrders.length===1?"One live ticket":displayOrders.length+" live tickets"}</div></article>
          {hasTableService
            ?<article className="stat-card"><div className="stat-top"><span className="stat-label">Free tables</span><span className="stat-icon info"><Table2 size={18}/></span></div><b className="stat-value">{freeTableCount}<small> / {tables.length}</small></b><div className="stat-sub">{occupiedTableIds.size} currently occupied</div></article>
            :<article className="stat-card"><div className="stat-top"><span className="stat-label">Active items</span><span className="stat-icon info"><Package size={18}/></span></div><b className="stat-value">{products.filter(p=>p.available).length}</b><div className="stat-sub">{lowStockProducts.length} stock {lowStockProducts.length===1?"alert":"alerts"}</div></article>}
          {canViewFinancial
            ?<article className="stat-card"><div className="stat-top"><span className="stat-label">Collected today</span><span className="stat-icon success"><CircleDollarSign size={18}/></span></div><b className="stat-value money">{formatMoney(todaySales)}</b><div className="stat-sub">Recorded payments</div></article>
            :<article className="stat-card"><div className="stat-top"><span className="stat-label">{hasTableService?"Tables in service":"Lines to settle"}</span><span className="stat-icon success"><Wallet size={18}/></span></div><b className="stat-value">{hasTableService?occupiedTableIds.size:displayOrders.reduce((sum,o)=>sum+unpaid(o).length,0)}</b><div className="stat-sub">{hasTableService?"With active orders":"Waiting for checkout"}</div></article>}
          <article className="stat-card"><div className="stat-top"><span className="stat-label">In the kitchen</span><span className="stat-icon warning"><ChefHat size={18}/></span></div><b className="stat-value">{kitchenOrders.length}</b><div className="stat-sub"><span className={"dot "+(readyCount>0?"ok":"free")}/>{readyCount} ready to serve</div></article>
        </div>

        <div className="signals">
          {isRestaurant&&readyOrders.length>0&&<button className="signal tone-success" onClick={()=>setTab(role==="cashier"?"cashier":"kitchen")}><span><ChefHat size={20}/></span><div><b>{readyOrders.length} {readyOrders.length===1?"ticket is":"tickets are"} ready</b><small>{readyCount} items waiting to be served.</small></div><ArrowRight size={17}/></button>}
          {canManage&&lowStockProducts.length>0&&<button className="signal tone-warning" onClick={()=>{setTab("manage")}}><span><AlertTriangle size={20}/></span><div><b>{lowStockProducts.length} {lowStockProducts.length===1?"product needs":"products need"} restocking</b><small>{lowStockProducts.slice(0,2).map(p=>p.name).join(" · ")}{lowStockProducts.length>2?" and more":""}</small></div><ArrowRight size={17}/></button>}
          {canManage&&expiryWatchProducts.length>0&&<button className="signal tone-danger" onClick={()=>{setTab("manage")}}><span><Clock3 size={20}/></span><div><b>{expiryWatchProducts.length} {expiryWatchProducts.length===1?"item needs":"items need"} an expiry check</b><small>Expired or expiring within 30 days.</small></div><ArrowRight size={17}/></button>}
          {!((isRestaurant&&readyOrders.length>0)||(canManage&&lowStockProducts.length>0)||(canManage&&expiryWatchProducts.length>0))&&<div className="signal tone-success clear"><span><Check size={20}/></span><div><b>{canManage?"You’re all caught up":"Your station is clear"}</b><small>{canManage?"No urgent service, stock or expiry alerts right now.":"No service tickets are waiting for action."}</small></div></div>}
        </div>

        {!hasTableService&&<div className="callout"><span><ShoppingBag size={20}/></span><div><b>Keep the line moving</b><p>Open a sale, search your catalogue and collect payment without a table layout.</p></div><Button onClick={()=>startOrder(null,"takeaway")}><Plus size={17}/> Start selling</Button></div>}

        {hasTableService&&<section className="panel">
          <div className="panel-head">
            <div><h2>Dining room</h2><p><span><span className="dot free"/> {freeTableCount} available</span><span><span className="dot busy"/> {occupiedTableIds.size} occupied</span><span><span className="dot ok"/> {readyTableCount} food ready</span></p></div>
            {canManage&&<Button kind="soft" onClick={()=>openTableForm()}><Plus size={16}/> Add table</Button>}
          </div>
          <div className="floor-tools">
            <label className="search-field"><Search size={17}/><input value={tableSearch} onChange={e=>setTableSearch(e.target.value)} placeholder="Find a table or section…"/>{tableSearch&&<button onClick={()=>setTableSearch("")} aria-label="Clear search"><X size={15}/></button>}</label>
            <div className="segmented" role="group" aria-label="Filter tables">
              <button className={tableFilter==="all"?"active":""} onClick={()=>setTableFilter("all")}>All <b>{tables.length}</b></button>
              <button className={tableFilter==="available"?"active":""} onClick={()=>setTableFilter("available")}>Available <b>{freeTableCount}</b></button>
              <button className={tableFilter==="occupied"?"active":""} onClick={()=>setTableFilter("occupied")}>Occupied <b>{occupiedTableIds.size}</b></button>
              <button className={tableFilter==="ready"?"active":""} onClick={()=>setTableFilter("ready")}>Ready <b>{readyTableCount}</b></button>
            </div>
          </div>
          {Array.from(new Set(visibleTables.map(t=>String(t.section||"Main floor")))).map(sectionName=><div className="zone" key={sectionName}>
            <div className="zone-title">{sectionName}<small>{visibleTables.filter(t=>String(t.section||"Main floor")===sectionName).length}</small></div>
            <div className="table-grid">
              {visibleTables.filter(t=>String(t.section||"Main floor")===sectionName).map(t=>{
                const order=displayOrders.find(o=>o.table_id===t.id);
                const count=order?unpaid(order).length:0;
                const isReady=!!order&&order.items.some(i=>!i.paid&&i.status==="ready");
                const cls=order?(isReady?"ready":"busy"):"free";
                return <button key={t.id} className={"table-tile "+cls} onClick={()=>startOrder(t.id,"dine_in",order?.id||null)}>
                  <div className="table-tile-top"><span className={"badge "+(order?(isReady?"success":"info"):"")}><span className={"dot "+(order?(isReady?"ok":"busy"):"free")}/>{order?(isReady?"Ready to serve":"In service"):"Available"}</span></div>
                  <div><span className="table-tile-name">{t.label}</span><span className="table-tile-meta">{order?count+" open "+(count===1?"line":"lines")+" · "+(order.customer_name||"Walk-in guest"):String(t.seats||4)+" seats"}</span></div>
                  <div className="table-tile-foot"><b className={order?"":"muted-b"}>{order?formatMoney(orderTotal(order)):"—"}</b><span>{order?"View ticket":"Start order"} <ArrowRight size={14}/></span></div>
                </button>;
              })}
            </div>
          </div>)}
          {visibleTables.length===0&&<div className="empty-state no-tables"><Table2/><b>No tables in this view</b><span>Change the filter or search for another table.</span></div>}
        </section>}

        <section className="panel">
          <div className="panel-head">
            <div><h2>Live tickets</h2><p>Orders that still need attention.</p></div>
            <button className="text-btn" onClick={()=>setTab(isRestaurant&&role!=="cashier"?"kitchen":canViewFinancial?"cashier":"pos")}>{isRestaurant&&role!=="cashier"?"Open kitchen":canViewFinancial?"Open checkout":"View sales"} <ArrowRight size={15}/></button>
          </div>
          <div className="ticket-rows">
            {displayOrders.slice(0,6).map(order=>{const st=firstUnpaidStatus(order);return <button className="ticket-row" key={order.id} onClick={()=>{setActiveOrder(order);setTab(canViewFinancial?"cashier":isRestaurant?"kitchen":"pos")}}>
              <div className="avatar">{String(order.table_label||"T").slice(0,1).toUpperCase()}</div>
              <span className="ticket-row-main"><b>{order.table_label||"Takeaway"}</b><small>{order.customer_name||"Walk-in"} · {unpaid(order).length} {unpaid(order).length===1?"item":"items"} · {dateTime(order.created_at)}</small></span>
              <span className={"badge st-"+statusTone(st)}>{st}</span>
              <strong>{formatMoney(orderTotal(order))}</strong><ArrowRight size={16}/>
            </button>})}
            {displayOrders.length===0&&<div className="empty-state"><Check/><b>The floor is clear</b><span>New tickets will appear here as soon as your team starts service.</span><Button kind="soft" onClick={()=>startOrder(null,"takeaway")}>Create first order <ArrowRight size={15}/></Button></div>}
          </div>
        </section>
      </section>}

      {tab==="kitchen"&&<section className="page">
        <div className="page-heading"><div><span className="eyebrow">Kitchen display</span><h1>Kitchen tickets</h1><p>Work through the queue. Updates reach waiter and cashier screens instantly.</p></div><span className="live-tag"><i/>{kitchenOrders.length} active</span></div>
        <div className="kanban">
          <div className="kcol"><div className="kcol-head"><span className="dot warn"/>New orders<em>{kitchenOrders.filter(o=>o.items.some(i=>!i.paid&&i.status==="pending")).length}</em></div><div className="kcol-body">
            {kitchenOrders.map(order=>{const items=order.items.filter(i=>!i.paid&&i.status==="pending");if(!items.length)return null;const mins=minutesSince(order.created_at);return <article className={"kcard "+toneFor(mins)} key={order.id}>
              <div className="kcard-top"><div><b>{order.table_label||"Takeaway"}</b><small className={mins>=20?"late":""}><Clock3 size={13}/>{ageLabel(order.created_at)} · {order.order_type.replace("_"," ")}</small></div><span className="badge warning">New</span></div>
              {order.note&&<div className="kcard-note">{order.note}</div>}
              {items.map(item=><div className="kitem" key={item.id}><span className="qty">{item.qty}×</span><div><b>{item.name}</b>{item.note&&<small>{item.note}</small>}</div></div>)}
              <Button className="full" onClick={()=>Promise.all(items.map(i=>updateItem(i.id,"cooking")))}>Start preparing <ArrowRight size={16}/></Button>
            </article>})}
            {!kitchenOrders.some(o=>o.items.some(i=>!i.paid&&i.status==="pending"))&&<div className="kcol-empty">No new orders</div>}
          </div></div>
          <div className="kcol"><div className="kcol-head"><span className="dot busy"/>Cooking<em>{kitchenOrders.filter(o=>o.items.some(i=>!i.paid&&i.status==="cooking")).length}</em></div><div className="kcol-body">
            {kitchenOrders.map(order=>{const items=order.items.filter(i=>!i.paid&&i.status==="cooking");if(!items.length)return null;const mins=minutesSince(order.created_at);return <article className={"kcard "+toneFor(mins)} key={order.id}>
              <div className="kcard-top"><div><b>{order.table_label||"Takeaway"}</b><small className={mins>=20?"late":""}><Clock3 size={13}/>{ageLabel(order.created_at)}</small></div><span className="badge info">Cooking</span></div>
              {items.map(item=><div className="kitem" key={item.id}><span className="qty">{item.qty}×</span><div><b>{item.name}</b>{item.note&&<small>{item.note}</small>}</div></div>)}
              <Button className="full" onClick={()=>Promise.all(items.map(i=>updateItem(i.id,"ready")))}><Check size={16}/> Mark ready</Button>
            </article>})}
            {!kitchenOrders.some(o=>o.items.some(i=>!i.paid&&i.status==="cooking"))&&<div className="kcol-empty">Nothing on the stove</div>}
          </div></div>
          <div className="kcol"><div className="kcol-head"><span className="dot ok"/>Ready to serve<em>{readyCount}</em></div><div className="kcol-body">
            {displayOrders.map(order=>{const items=order.items.filter(i=>!i.paid&&i.status==="ready");if(!items.length)return null;return <article className="kcard" key={order.id}>
              <div className="kcard-top"><div><b>{order.table_label||"Takeaway"}</b><small>Ready for collection</small></div><span className="badge success">Ready</span></div>
              {items.map(item=><div className="kitem" key={item.id}><span className="qty">{item.qty}×</span><div><b>{item.name}</b></div></div>)}
              <Button kind="soft" className="full" onClick={()=>Promise.all(items.map(i=>updateItem(i.id,"served")))}>Mark served <Check size={16}/></Button>
            </article>})}
            {readyCount===0&&<div className="kcol-empty">Nothing waiting to be served</div>}
          </div></div>
        </div>
      </section>}

      {tab==="cashier"&&<section className="page">
        <div className="page-heading"><div><span className="eyebrow">Payments &amp; settlement</span><h1>Cashier desk</h1><p>Settle a full ticket or select plates for separate payments.</p></div><Button kind="soft" onClick={()=>activeShift?setModal("shift"):openShift()} disabled={busy}><Clock3 size={17}/> {activeShift?"Close shift":"Open shift"}</Button></div>
        {!activeShift
          ?<div className="shift-banner"><span><Clock3 size={19}/></span><div><b>No active shift</b><small>Open a shift to track payments for cash-up and reconciliation.</small></div><Button kind="soft" onClick={openShift} disabled={busy}>Open shift</Button></div>
          :<div className="shift-banner open"><span><Check size={19}/></span><div><b>Shift is open</b><small>Payments are being tracked from {new Date(activeShift.opened_at).toLocaleTimeString("en-NG",{hour:"2-digit",minute:"2-digit"})}.</small></div></div>}
        <div className="stat-grid three">
          <article className="stat-card"><div className="stat-top"><span className="stat-label">Collected today</span><span className="stat-icon success"><CircleDollarSign size={18}/></span></div><b className="stat-value money">{formatMoney(todaySales)}</b><div className="stat-sub">All payment methods</div></article>
          <article className="stat-card"><div className="stat-top"><span className="stat-label">Outstanding</span><span className="stat-icon warning"><Wallet size={18}/></span></div><b className="stat-value money">{formatMoney(displayOrders.reduce((n,o)=>n+orderTotal(o),0))}</b><div className="stat-sub">Unpaid open items</div></article>
          <article className="stat-card"><div className="stat-top"><span className="stat-label">Orders to settle</span><span className="stat-icon"><ShoppingBag size={18}/></span></div><b className="stat-value">{displayOrders.length}</b><div className="stat-sub">Waiting for payment</div></article>
        </div>
        <div className="section-head" style={{marginTop:0}}><div><h2>Open bills</h2><p>Select a ticket to settle its unpaid items.</p></div></div>
        <label className="search-field" style={{maxWidth:420,marginBottom:16}}><Search size={17}/><input value={billSearch} onChange={e=>setBillSearch(e.target.value)} placeholder="Search table or customer…"/>{billSearch&&<button onClick={()=>setBillSearch("")} aria-label="Clear search"><X size={15}/></button>}</label>
        <div className="bill-grid">
          {filteredBills.map(order=>{const st=firstUnpaidStatus(order);return <article className="bill-card" key={order.id}>
            <div className="bill-top"><span className="stat-icon"><Printer size={18}/></span><span className={"badge st-"+statusTone(st)}>{st}</span></div>
            <h3>{order.table_label||"Takeaway"}</h3>
            <p>{order.customer_name||"Walk-in customer"} · {unpaid(order).length} unpaid {unpaid(order).length===1?"item":"items"}</p>
            <div className="bill-total">{formatMoney(orderTotal(order))}</div>
            <div className="bill-actions"><Button className="full" onClick={()=>openPayment(order)}>Collect payment <ArrowRight size={16}/></Button><Button kind="danger" className="full" disabled={busy} onClick={()=>cancelOrder(order.id)}>Cancel unpaid items <X size={15}/></Button></div>
          </article>})}
          {filteredBills.length===0&&<div className="empty-state"><Wallet/><b>All settled</b><span>New bills will appear here after orders are sent.</span></div>}
        </div>
      </section>}

      {tab==="reports"&&<ReportsPanel sales={data?.sales||{}} orders={orders} currency={String(restaurant.currency||"NGN")} businessType={businessType} onRefresh={refresh} api={api}/>}

      {tab==="manage"&&<section className="page">
        <div className="page-heading"><div><span className="eyebrow">Business control centre</span><h1>Admin workspace</h1><p>Manage your catalogue, stock, team and business settings from one place.</p></div><Button onClick={openSettings}><Settings size={16}/> Business settings</Button></div>
        <div className="stat-grid three">
          <article className="stat-card"><div className="stat-top"><span className="stat-label">Catalogue items</span><span className="stat-icon"><Package size={18}/></span></div><b className="stat-value">{products.filter(p=>p.available).length}</b><div className="stat-sub">Active for sale</div></article>
          <article className="stat-card"><div className="stat-top"><span className="stat-label">Low stock</span><span className="stat-icon warning"><AlertTriangle size={18}/></span></div><b className="stat-value">{lowStockProducts.length}</b><div className="stat-sub">At or below reorder level</div></article>
          <article className="stat-card"><div className="stat-top"><span className="stat-label">Team members</span><span className="stat-icon success"><Users size={18}/></span></div><b className="stat-value">{users.filter(u=>u.active).length}</b><div className="stat-sub">Active accounts</div></article>
        </div>
        <nav className="segmented admin-nav" aria-label="Admin sections">
          <button className={adminSection==="admin-catalogue"?"active":""} onClick={()=>goAdmin("admin-catalogue")}><Package size={15}/> Catalogue</button>
          {hasTableService&&<button className={adminSection==="admin-floor"?"active":""} onClick={()=>goAdmin("admin-floor")}><Table2 size={15}/> Floor plan</button>}
          <button className={adminSection==="admin-team"?"active":""} onClick={()=>goAdmin("admin-team")}><Users size={15}/> Team &amp; access</button>
          <button className={adminSection==="admin-profile"?"active":""} onClick={()=>goAdmin("admin-profile")}><Settings size={15}/> Business profile</button>
        </nav>

        <section className="panel admin-section" id="admin-catalogue">
          <div className="panel-head"><div><h2>{productPlural}</h2><p>Add, edit, archive, price and track stock for every item.</p></div>
            <div className="admin-actions"><Button kind="soft" onClick={()=>{setStockForm({productId:products.find(p=>p.available)?.id||"",quantity:"",costPrice:"",supplier:"",reason:"Stock received"});setModal("stock")}} disabled={!products.some(p=>p.available)}><Package size={16}/> Receive stock</Button><Button onClick={()=>openProductForm()}><Plus size={16}/> Add {productLabel.toLowerCase()}</Button></div></div>
          <div className="sub-block">
            <div className="sub-block-head"><b>Categories</b><button className="text-btn" onClick={()=>openCategoryForm()}><Plus size={14}/> Add category</button></div>
            <div className="cat-chips">{categories.map(cat=><div className="cat-chip" key={cat.id}><span>{cat.name}</span><small>{products.filter(p=>p.category_id===cat.id&&p.available).length}</small><button title="Edit category" aria-label={"Edit "+cat.name} onClick={()=>openCategoryForm(cat)}><Pencil size={14}/></button><button title="Archive category" aria-label={"Archive "+cat.name} onClick={()=>archiveCategory(cat.id)}><Trash2 size={14}/></button></div>)}{categories.length===0&&<small style={{color:"var(--text-3)"}}>No categories yet. Add one to organise your catalogue.</small>}</div>
          </div>
          <div className="row-list">
            {products.map(product=>{
              const low=product.available&&product.track_stock&&Number(product.stock_qty)<=Number(restaurant.low_stock_threshold??5);
              const expires=product.expires_on?new Date(String(product.expires_on).slice(0,10)+"T00:00:00"):null;
              const daysToExpiry=expires?Math.ceil((expires.getTime()-new Date().setHours(0,0,0,0))/86400000):null;
              const expired=daysToExpiry!==null&&daysToExpiry<0;
              const expiring=daysToExpiry!==null&&daysToExpiry>=0&&daysToExpiry<=30;
              return <article className={"row-item "+(!product.available?"archived":"")} key={product.id}>
                <div className="row-icon"><Package size={18}/></div>
                <div className="row-main"><b>{product.name}</b><small>{product.sku||"No SKU"} · {categories.find(cat=>cat.id===product.category_id)?.name||"Uncategorised"}{product.batch_number?" · Batch "+product.batch_number:""}</small>{product.expires_on&&<small className={expired?"expiry-danger":expiring?"expiry-warning":""}>Expires {String(product.expires_on).slice(0,10)}</small>}</div>
                <div className="row-values"><b>{formatMoney(product.price)}</b><small>{product.track_stock?Number(product.stock_qty)+" in stock":"Stock not tracked"}</small><div className="row-badges">{low&&<span className="badge warning">Low stock</span>}{expired&&<span className="badge danger">Expired</span>}{expiring&&<span className="badge warning">Expiring soon</span>}{!product.available&&<span className="badge">Archived</span>}</div></div>
                <div className="row-actions"><button className="icon-btn" title="Edit item" aria-label={"Edit "+product.name} onClick={()=>openProductForm(product)}><Pencil size={15}/></button>{product.available?<button className="icon-btn danger" title="Archive item" aria-label={"Archive "+product.name} onClick={()=>archiveProduct(product.id)}><Trash2 size={15}/></button>:<button className="icon-btn" title="Restore item" aria-label={"Restore "+product.name} onClick={async()=>{try{await api("products/"+product.id,{method:"PATCH",body:JSON.stringify({available:true})});await refresh();notify("Product restored.")}catch(e){setError(e instanceof Error?e.message:"Could not restore product.")}}}><RefreshCw size={15}/></button>}</div>
              </article>;
            })}
            {products.length===0&&<div className="empty-state"><Package/><b>Your catalogue is ready</b><span>Add your first product or service to start selling.</span><Button onClick={()=>openProductForm()}><Plus size={15}/> Add first item</Button></div>}
          </div>
          {stockMovements.length>0&&<div className="sub-block" style={{marginTop:18,marginBottom:0}}>
            <div className="sub-block-head"><b>Recent stock movements</b><small>Latest adjustments and sales</small></div>
            <div className="row-list">{stockMovements.slice(0,8).map(move=><div className="row-item" key={move.id}><div className="row-main"><b>{move.product_name||"Removed item"}</b><small>{String(move.movement_type).replace("_"," ")} · {move.reason||"Stock update"}{move.reference?" · "+move.reference:""} · {move.staff_name||"System"}</small></div><strong className={"stock-delta "+(Number(move.quantity)>=0?"stock-in":"stock-out")}>{Number(move.quantity)>0?"+":""}{Number(move.quantity)}</strong></div>)}</div>
          </div>}
        </section>

        {hasTableService&&<section className="panel admin-section" id="admin-floor">
          <div className="panel-head"><div><h2>Tables and service areas</h2><p>Only create the tables and sections your business actually uses.</p></div><Button onClick={()=>openTableForm()}><Plus size={16}/> Add table</Button></div>
          <div className="row-list">{tables.map(table=><div className="row-item" key={table.id}><div className="row-icon"><Table2 size={18}/></div><div className="row-main"><b>{table.label}</b><small>{table.section||"Main floor"} · {table.seats||4} seats</small></div><div className="row-actions"><button className="icon-btn" title="Edit table" aria-label={"Edit "+table.label} onClick={()=>openTableForm(table)}><Pencil size={15}/></button><button className="icon-btn danger" title="Remove table" aria-label={"Remove "+table.label} onClick={()=>archiveTable(table.id)}><Trash2 size={15}/></button></div></div>)}{tables.length===0&&<div className="empty-state"><Table2/><b>No tables or service areas yet</b><span>Add only the locations you actually use.</span></div>}</div>
        </section>}

        <section className="panel admin-section" id="admin-team">
          <div className="panel-head"><div><h2>Team and permissions</h2><p>Create staff logins, assign roles, change PINs and disable or restore access.</p></div><Button onClick={()=>openStaffForm()}><Plus size={16}/> Add team member</Button></div>
          <div className="callout"><span><Users size={20}/></span><div><b>Set up your team in minutes</b><p>Add each employee, choose their job and create a private PIN. They sign in with their own username and PIN.</p></div><Button kind="soft" onClick={()=>openStaffForm()}><Plus size={15}/> Add staff</Button></div>
          <div className="role-guide">
            <div><b>Waiter</b><span>Take orders and serve food</span></div>
            <div><b>Cashier</b><span>Collect payments and print receipts</span></div>
            {isRestaurant&&<div><b>Kitchen</b><span>Prepare and update tickets</span></div>}
            <div><b>Manager</b><span>Supervise daily operations</span></div>
            <div><b>Admin</b><span>Manage business operations</span></div>
          </div>
          <div className="role-summary">{[["admin","Admins"],["manager","Managers"],["waiter",isRestaurant?"Waiters":"Sales"],["kitchen","Kitchen"],["cashier","Cashiers"]].filter(([r])=>isRestaurant||r!=="kitchen").map(([r,label])=><div key={r}><b>{users.filter(u=>u.role===r&&u.active).length}</b><span>{label}</span></div>)}</div>
          <div className="row-list" style={{marginTop:12}}>{users.map(u=><div className={"row-item "+(!u.active?"archived":"")} key={u.id}>
            <div className="team-avatar">{String(u.name||"?").slice(0,1).toUpperCase()}</div>
            <div className="row-main"><b>{u.name}</b><small>@{u.username} · {u.active?"Active":"Disabled"}</small></div>
            <span className={"role-chip "+(u.role==="owner"?"owner-chip":u.role==="admin"?"admin-chip":"")}>{roleName(u.role)}</span>
            {u.role!=="owner"&&<button className={"nfc-chip "+(u.nfc_enabled?"linked":"")} title={u.nfc_enabled?"Revoke NFC card":"Issue NFC card"} onClick={()=>manageNfcCard(u)} disabled={busy}><Nfc size={15}/>{u.nfc_enabled?"Card linked":"NFC card"}</button>}
            <div className="row-actions">{u.role!=="owner"&&<>{(role==="owner"||!["admin","manager"].includes(u.role))&&<button className="icon-btn" title="Edit staff account" aria-label={"Edit "+u.name} onClick={()=>openStaffForm(u)}><Pencil size={15}/></button>}{u.active?<button className="icon-btn danger" title="Disable staff account" aria-label={"Disable "+u.name} onClick={async()=>{if(!window.confirm("Disable this staff login?"))return;try{await api("staff/"+u.id,{method:"DELETE"});await refresh();notify("Staff access disabled.")}catch(e){setError(e instanceof Error?e.message:"Could not disable staff.")}}}><Trash2 size={15}/></button>:<button className="icon-btn" title="Restore staff access" aria-label={"Restore "+u.name} onClick={()=>updateStaff(u.id,{active:true})}><RefreshCw size={15}/></button>}</>}</div>
          </div>)}</div>
          <div className="team-hint"><ShieldCheck size={16}/><span>Director controls Admin and Manager appointments. Admins can manage day-to-day staff, catalogue and stock without owning the business.</span></div>
        </section>

        <section className="panel admin-section" id="admin-profile">
          <div className="panel-head"><div><h2>{restaurant.name||"Your business"}</h2><p>{businessTypeLabel} · {restaurant.currency||"NGN"} currency · {hasTableService?"Table service enabled":"No table service"}</p></div><Button kind="soft" onClick={openSettings}><Pencil size={15}/> Edit profile</Button></div>
          <div className="profile-summary"><span>{restaurant.phone||"No phone added"}</span><span>{restaurant.address||"No address added"}</span><span>Low-stock alert at {restaurant.low_stock_threshold??5} units</span></div>
        </section>
      </section>}

      <footer className="app-footer"><span>RESTORA POS</span><span>{businessTypeLabel} operations · {restaurant.currency||"NGN"}</span></footer>
    </main>

    <nav className="mobile-nav" aria-label="Main navigation">{nav.map(item=>{const Icon=item.icon;return <button key={item.id} className={tab===item.id?"active":""} onClick={()=>setTab(item.id)}><span className="mobile-nav-icon"><Icon size={21}/>{item.id==="kitchen"&&readyCount>0&&<i>{readyCount}</i>}</span><span className="mobile-nav-label">{item.label}</span></button>})}</nav>

    {notice&&<div className="toast" role="status"><Check size={16}/>{notice}</div>}
    {installHelp&&<InstallHelp onClose={()=>setInstallHelp(false)}/>}

    {cmdOpen&&<div className="cmdk-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setCmdOpen(false)}}>
      <div className="cmdk" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="cmdk-input"><Search size={19}/><input autoFocus value={cmdQuery} placeholder="Search tables, pages and actions…" onChange={e=>{setCmdQuery(e.target.value);setCmdIndex(0)}} onKeyDown={e=>{
          if(e.key==="ArrowDown"){e.preventDefault();setCmdIndex(i=>Math.min(i+1,Math.max(0,cmdResults.length-1)))}
          else if(e.key==="ArrowUp"){e.preventDefault();setCmdIndex(i=>Math.max(0,i-1))}
          else if(e.key==="Enter"){e.preventDefault();runCommand(cmdResults[cmdIndex])}
        }}/><kbd className="kbd">esc</kbd></div>
        <div className="cmdk-list">
          {cmdResults.map((c,i)=>{const Icon=c.icon;return <div key={c.id}>
            {(i===0||cmdResults[i-1].group!==c.group)&&<div className="cmdk-group">{c.group}</div>}
            <button className={"cmdk-item "+(i===cmdIndex?"active":"")} onMouseEnter={()=>setCmdIndex(i)} onClick={()=>runCommand(c)}><span className="cmdk-icon"><Icon size={16}/></span><span className="cmdk-label">{c.label}</span>{c.hint&&<small>{c.hint}</small>}</button>
          </div>})}
          {cmdResults.length===0&&<div className="cmdk-empty">No results for “{cmdQuery}”</div>}
        </div>
        <div className="cmdk-foot"><span><kbd className="kbd">↑</kbd><kbd className="kbd">↓</kbd> Navigate</span><span><CornerDownLeft size={14}/> Select</span><span><Command size={14}/>K Toggle</span></div>
      </div>
    </div>}

    {modal==="order"&&<Modal size="lg" flush title={!isRestaurant?"New sale":editingOrderId?"Add items to open order":selectedTable?"New table order":"New takeaway order"} subtitle={isRestaurant?"Select menu items and send the ticket to the kitchen.":"Select products or services and continue to checkout."} onClose={()=>setModal(null)}>
      <div className="pos">
        <div className="pos-catalog">
          <div className="pos-fields"><input placeholder="Customer name (optional)" value={customer} onChange={e=>setCustomer(e.target.value)}/><input placeholder={isRestaurant?"Order note for kitchen":"Sale note (optional)"} value={orderNote} onChange={e=>setOrderNote(e.target.value)}/></div>
          <div className="pos-toolbar">
            <label className="search-field"><Search size={17}/><input value={queryText} onChange={e=>setQueryText(e.target.value)} placeholder={isRestaurant?"Search menu items":"Search products and services"}/>{queryText&&<button onClick={()=>setQueryText("")} aria-label="Clear search"><X size={15}/></button>}</label>
            <div className="category-pills"><button className={category==="all"?"active":""} onClick={()=>setCategory("all")}>All</button>{categories.map(c=><button key={c.id} className={category===c.id?"active":""} onClick={()=>setCategory(c.id)}>{c.name}</button>)}</div>
          </div>
          <div className="pos-scroll"><div className="product-grid">
            {selectedProducts.map(p=>{const inBasket=cart.find(i=>i.productId===p.id)?.qty||0;const low=p.track_stock&&Number(p.stock_qty)<=Number(restaurant.low_stock_threshold??5);return <button className={"product-tile "+(inBasket?"in-basket":"")} key={p.id} onClick={()=>addToCart(p)}>
              <span>{isRestaurant?(p.station==="Bar"?<Coffee size={17}/>:<Utensils size={17}/>):<Package size={17}/>}</span>
              <b>{p.name}</b>{low&&<span className="product-low">{Number(p.stock_qty)} left</span>}<small>{formatMoney(p.price)}</small>
              {inBasket>0&&<i className="product-qty">{inBasket}</i>}
            </button>})}
            {selectedProducts.length===0&&<div className="empty-state"><Package/><b>No sellable items found</b><span>Try another search or category. Expired products are blocked from checkout.</span></div>}
          </div></div>
        </div>
        <aside className={"pos-cart "+(cartOpen?"open":"")}>
          <button className="cart-toggle" onClick={()=>setCartOpen(o=>!o)} aria-expanded={cartOpen}><span><small>{cartCount} {cartCount===1?"item":"items"} in order</small><b>{formatMoney(cartTotal)}</b></span><span className="btn soft">{cartOpen?"Hide":"Review"} <ChevronDown size={15} style={{transform:cartOpen?"none":"rotate(180deg)"}}/></span></button>
          <div className="pos-cart-head"><b>Order summary</b><span>{cartCount} {cartCount===1?"item":"items"}</span></div>
          <div className="cart-lines">
            {cart.map(item=><div className="cart-line" key={item.productId}>
              <div><b>{item.name}</b><small>{formatMoney(item.price)} each</small></div>
              <div className="qty-control"><button onClick={()=>changeQty(item.productId,-1)} aria-label={"Remove one "+item.name}><Minus size={14}/></button><b>{item.qty}</b><button onClick={()=>changeQty(item.productId,1)} aria-label={"Add one "+item.name}><Plus size={14}/></button></div>
              <input aria-label={"Note for "+item.name} placeholder={isRestaurant?"Kitchen note":"Item note"} value={item.note} onChange={e=>setCart(items=>items.map(x=>x.productId===item.productId?{...x,note:e.target.value}:x))}/>
              <strong>{formatMoney(item.qty*item.price)}</strong>
            </div>)}
            {cart.length===0&&<div className="cart-empty"><ShoppingCart/>Tap an item to add it to this order.</div>}
          </div>
          <div className="cart-foot">
            <div className="cart-total"><span>Total</span><b>{formatMoney(cartTotal)}</b></div>
            <Button className="full" onClick={sendOrder} disabled={!cart.length||busy}>{busy?(isRestaurant?"Sending order…":"Saving sale…"):(isRestaurant?"Send to kitchen":editingOrderId?"Add items to sale":"Save sale")} <ArrowRight size={17}/></Button>
          </div>
        </aside>
      </div>
    </Modal>}

    {modal==="payment"&&activeOrder&&<Modal title="Collect payment" subtitle={(activeOrder.table_label||"Takeaway")+" · select the items being paid now"} onClose={()=>setModal(null)}>
      <div className="pay-lines">{activeOrder.items.filter(i=>!i.paid).map(item=><label key={item.id} className="pay-line"><input type="checkbox" checked={payItems.includes(item.id)} onChange={e=>{const next=e.target.checked?[...payItems,item.id]:payItems.filter(id=>id!==item.id);setPayItems(next);setPayValues(v=>({...v,cash:String(dueFor(baseFor(next,v.discount),v.tip)),transfer:"0",pos:"0"}))}}/><span><b>{item.qty}× {item.name}</b><small>{isRestaurant?"Plate "+item.plate:"Quantity "+item.qty} · {formatMoney(Number(item.price)*Number(item.qty))}</small></span><strong>{formatMoney(Number(item.price)*Number(item.qty))}</strong></label>)}</div>
      <div className="form-grid">
        <label>Discount ({restaurant.currency||"NGN"})<input type="number" min="0" value={payValues.discount} onChange={e=>{const discount=e.target.value;setPayValues(v=>({...v,discount,cash:v.transfer==="0"&&v.pos==="0"?String(dueFor(baseFor(payItems,discount),v.tip)):v.cash}))}}/></label>
        <label>Tip ({restaurant.currency||"NGN"})<input type="number" min="0" value={payValues.tip} onChange={e=>{const tip=e.target.value;setPayValues(v=>({...v,tip,cash:v.transfer==="0"&&v.pos==="0"?String(dueFor(baseFor(payItems,v.discount),tip)):v.cash}))}}/></label>
      </div>
      <div className="pay-methods">
        <label><span><Wallet size={15}/> Cash</span><input type="number" min="0" value={payValues.cash} onChange={e=>setPayValues({...payValues,cash:e.target.value})}/></label>
        <label><span><Activity size={15}/> Transfer</span><input type="number" min="0" value={payValues.transfer} onChange={e=>setPayValues({...payValues,transfer:e.target.value})}/></label>
        <label><span><CreditCard size={15}/> POS</span><input type="number" min="0" value={payValues.pos} onChange={e=>setPayValues({...payValues,pos:e.target.value})}/></label>
      </div>
      <div className="summary-box">
        <div className="summary-row"><span>Subtotal</span><b>{formatMoney(selectedPaymentSubtotal)}</b></div>
        {paymentDiscount>0&&<div className="summary-row"><span>Discount</span><b>-{formatMoney(paymentDiscount)}</b></div>}
        {paymentTax>0&&<div className="summary-row"><span>Tax ({Number(restaurant.tax_rate)||0}%)</span><b>{formatMoney(paymentTax)}</b></div>}
        {paymentService>0&&<div className="summary-row"><span>Service ({Number(restaurant.service_rate)||0}%)</span><b>{formatMoney(paymentService)}</b></div>}
        {paymentTip>0&&<div className="summary-row"><span>Tip</span><b>{formatMoney(paymentTip)}</b></div>}
        <div className="summary-row due"><span>Amount due</span><b>{formatMoney(paymentDue)}</b></div>
        <div className="summary-row"><span>Payment entered</span><b>{formatMoney(payTotal)}</b></div>
        <div className={"summary-row "+(Math.abs(paymentDue-payTotal)>0.009?"balance-error":"balance-ok")}><span>{payTotal>paymentDue?"Overpaid":payTotal<paymentDue?"Balance remaining":"Payment balanced"}</span><b>{formatMoney(Math.abs(paymentDue-payTotal))}</b></div>
      </div>
      <Button className="full" onClick={collectPayment} disabled={busy||payItems.length===0||Math.abs(paymentDue-payTotal)>0.009}>{busy?"Recording payment…":"Confirm payment"} <Check size={17}/></Button>
    </Modal>}

    {modal==="receipt"&&payReceipt&&<Modal title="Payment receipt" subtitle="Payment has been saved to the ledger." onClose={()=>setModal(null)}>
      <div className="receipt" id="receipt">
        <div className="receipt-brand"><BrandMark/><div><b>{payReceipt.restaurant.name||"Business"}</b>{payReceipt.restaurant.address&&<small>{payReceipt.restaurant.address}</small>}{payReceipt.restaurant.phone&&<small>{payReceipt.restaurant.phone}</small>}</div></div>
        <div className="receipt-meta"><span>{payReceipt.order.table_label||(payReceipt.restaurant.business_type==="restaurant"?"Takeaway order":"Sale receipt")}</span><span>{new Date(payReceipt.payment.createdAt||Date.now()).toLocaleString("en-NG")}</span></div>
        <div className="receipt-reference">RECEIPT #{String(payReceipt.payment.id||"").slice(0,8).toUpperCase()}</div>
        {payReceipt.items.map((i:Item)=><div className="receipt-line" key={i.id}><span>{i.qty}× {i.name}</span><b>{formatMoney(Number(i.price)*Number(i.qty))}</b></div>)}
        {Number(payReceipt.payment.discount)>0&&<div className="receipt-line"><span>Discount</span><b>-{formatMoney(payReceipt.payment.discount)}</b></div>}
        {Number(payReceipt.payment.tax)>0&&<div className="receipt-line"><span>Tax</span><b>{formatMoney(payReceipt.payment.tax)}</b></div>}
        {Number(payReceipt.payment.service)>0&&<div className="receipt-line"><span>Service charge</span><b>{formatMoney(payReceipt.payment.service)}</b></div>}
        {Number(payReceipt.payment.tip)>0&&<div className="receipt-line"><span>Tip</span><b>{formatMoney(payReceipt.payment.tip)}</b></div>}
        <div className="receipt-line total"><span>Paid</span><b>{formatMoney(payReceipt.payment.due)}</b></div>
        <div className="receipt-line"><span>Cash</span><b>{formatMoney(payReceipt.payment.breakdown.Cash)}</b></div>
        <div className="receipt-line"><span>Transfer</span><b>{formatMoney(payReceipt.payment.breakdown.Transfer)}</b></div>
        <div className="receipt-line"><span>POS</span><b>{formatMoney(payReceipt.payment.breakdown.POS)}</b></div>
        <p className="receipt-thanks">{payReceipt.restaurant.receipt_footer||"Thank you. Please come again."}</p>
      </div>
      <div className="receipt-actions"><Button kind="soft" onClick={()=>window.print()}><Printer size={16}/> Print receipt</Button><Button onClick={()=>{setModal(null);setPayReceipt(null)}}>Done</Button></div>
    </Modal>}

    {modal==="product"&&<Modal title={editingProductId?"Edit "+productLabel.toLowerCase():"Add "+productLabel.toLowerCase()} subtitle="Update its name, price, category and stock settings." onClose={()=>{setModal(null);setEditingProductId(null)}}>
      <div className="form-grid">
        <label className="full-field">{isRestaurant?"Item / dish name":"Product or service name"}<input value={newProduct.name} onChange={e=>setNewProduct({...newProduct,name:e.target.value})} placeholder={isRestaurant?"e.g. Jollof rice":"e.g. Paracetamol / T-shirt / Service"}/></label>
        <label>SKU / barcode<input value={newProduct.sku} onChange={e=>setNewProduct({...newProduct,sku:e.target.value})} placeholder="Optional item code"/></label>
        <label>Category<select value={newProduct.categoryId} onChange={e=>setNewProduct({...newProduct,categoryId:e.target.value})}><option value="">Uncategorised</option>{categories.map(cat=><option value={cat.id} key={cat.id}>{cat.name}</option>)}</select></label>
        <label>Price ({restaurant.currency||"NGN"})<input type="number" min="0" value={newProduct.price} onChange={e=>setNewProduct({...newProduct,price:e.target.value})}/></label>
        <label>Cost price ({restaurant.currency||"NGN"})<input type="number" min="0" value={newProduct.costPrice} onChange={e=>setNewProduct({...newProduct,costPrice:e.target.value})}/></label>
        {isRestaurant&&<label>Preparation station<select value={newProduct.station} onChange={e=>setNewProduct({...newProduct,station:e.target.value})}><option>Kitchen</option><option>Bar</option></select></label>}
        {businessType==="pharmacy"&&<><label>Batch / lot number<input value={newProduct.batchNumber} onChange={e=>setNewProduct({...newProduct,batchNumber:e.target.value})} placeholder="Batch or lot reference"/></label><label>Expiry date<input type="date" value={newProduct.expiresOn} onChange={e=>setNewProduct({...newProduct,expiresOn:e.target.value})}/></label></>}
        <label className="check-label full-field"><input type="checkbox" checked={newProduct.trackStock} onChange={e=>setNewProduct({...newProduct,trackStock:e.target.checked})}/> Track stock quantity</label>
        {newProduct.trackStock&&<label>Current stock<input type="number" min="0" value={newProduct.stockQty} onChange={e=>setNewProduct({...newProduct,stockQty:e.target.value})}/></label>}
      </div>
      {error&&<p className="error-line">{error}</p>}
      <Button className="full" onClick={addProduct} disabled={busy||!newProduct.name.trim()||newProduct.price===""||!Number.isFinite(Number(newProduct.price))}>{busy?"Saving…":editingProductId?"Save changes":"Add to catalogue"} <Check size={16}/></Button>
    </Modal>}

    {modal==="category"&&<Modal title={editingCategoryId?"Edit category":"Add category"} subtitle="Use categories to organise products and services." onClose={()=>setModal(null)}>
      <label>Category name<input value={categoryForm.name} onChange={e=>setCategoryForm({name:e.target.value})} placeholder="e.g. Cold drinks, OTC, Groceries"/></label>
      {error&&<p className="error-line">{error}</p>}
      <Button className="full" onClick={saveCategory} disabled={busy||!categoryForm.name.trim()}>{editingCategoryId?"Save category":"Create category"}</Button>
    </Modal>}

    {modal==="table"&&<Modal title={editingTableId?"Edit table":"Add table or service area"} subtitle="Give this location the name your staff use." onClose={()=>setModal(null)}>
      <div className="form-grid">
        <label>Table / area name<input value={tableForm.label} onChange={e=>setTableForm({...tableForm,label:e.target.value})} placeholder="e.g. Patio 1, VIP 2"/></label>
        <label>Section<input value={tableForm.section} onChange={e=>setTableForm({...tableForm,section:e.target.value})} placeholder="e.g. Main floor, Patio"/></label>
        <label>Number of seats<input type="number" min="1" max="100" value={tableForm.seats} onChange={e=>setTableForm({...tableForm,seats:e.target.value})}/></label>
      </div>
      {error&&<p className="error-line">{error}</p>}
      <Button className="full" onClick={saveTable} disabled={busy||!tableForm.label.trim()}>{editingTableId?"Save table":"Add to floor plan"}</Button>
    </Modal>}

    {modal==="staff"&&<Modal title={editingStaffId?"Edit staff account":"Add team member"} subtitle="Give each person an individual username, role and private PIN." onClose={()=>{setModal(null);setEditingStaffId(null)}}>
      <div className="form-grid">
        <label>Full name<input value={newStaff.name} onChange={e=>setNewStaff({...newStaff,name:e.target.value})} placeholder="Staff name"/></label>
        <label>Username<input autoCapitalize="none" value={newStaff.username} onChange={e=>setNewStaff({...newStaff,username:e.target.value.toLowerCase().replace(/\s/g,"")})} placeholder="Unique staff username"/></label>
        <label>Role<select value={newStaff.role} onChange={e=>setNewStaff({...newStaff,role:e.target.value})}>
          {role==="owner"&&<><option value="admin">Admin</option><option value="manager">Manager</option></>}
          <option value="cashier">Cashier</option><option value="waiter">{isRestaurant?"Waiter":"Sales assistant"}</option>
          {isRestaurant&&<option value="kitchen">Kitchen</option>}
        </select></label>
        <label>{editingStaffId?"New PIN (leave blank to keep current)":"Staff PIN"}<input inputMode="numeric" maxLength={6} value={newStaff.pin} onChange={e=>setNewStaff({...newStaff,pin:e.target.value.replace(/\D/g,"")})} placeholder={editingStaffId?"Optional 4–6 digits":"4–6 digits"}/></label>
      </div>
      {error&&<p className="error-line">{error}</p>}
      <Button className="full" onClick={addStaff} disabled={busy||!newStaff.name.trim()||!newStaff.username.trim()||(!editingStaffId&&newStaff.pin.length<4)||(!!newStaff.pin&&newStaff.pin.length<4)}>{editingStaffId?"Save staff changes":"Create staff account"}</Button>
    </Modal>}

    {modal==="settings"&&<Modal title="Business settings" subtitle="Your business identity, operations, money and receipts." onClose={()=>setModal(null)}>
      <div className="settings-stack">
        <section className="settings-block"><div className="settings-block-head"><span>Business profile</span><b>Identity and contact</b><small>These details identify your business across the workspace and on receipts.</small></div><div className="form-grid">
          <label>Business name<input value={settingsForm.name} onChange={e=>setSettingsForm({...settingsForm,name:e.target.value})} placeholder="Your registered or trading name"/></label>
          <label>Business type<select disabled={role!=="owner"} value={settingsForm.businessType} onChange={e=>setSettingsForm({...settingsForm,businessType:e.target.value,hasTables:e.target.value==="restaurant"?settingsForm.hasTables:false})}><option value="restaurant">Restaurant / food service</option><option value="pharmacy">Pharmacy</option><option value="retail">Retail store</option><option value="supermarket">Supermarket / mini-mart</option><option value="other">Other business</option></select></label>
          <label>Business phone<input value={settingsForm.phone} onChange={e=>setSettingsForm({...settingsForm,phone:e.target.value})} placeholder="Phone number shown on receipt"/></label>
          <label>Business address<input value={settingsForm.address} onChange={e=>setSettingsForm({...settingsForm,address:e.target.value})} placeholder="Street, city and state"/></label>
        </div></section>
        <section className="settings-block"><div className="settings-block-head"><span>Regional &amp; financial</span><b>Currency, tax and service</b><small>These settings affect new transactions. Previously saved payment amounts remain unchanged.</small></div><div className="form-grid">
          <label>Operating currency<select disabled={role!=="owner"} value={settingsForm.currency} onChange={e=>setSettingsForm({...settingsForm,currency:e.target.value})}><option value="NGN">NGN · Nigerian naira</option><option value="USD">USD · US dollar</option><option value="GBP">GBP · Pound sterling</option><option value="EUR">EUR · Euro</option></select><small className="field-hint">Currency is locked after the first payment is recorded.</small></label>
          <label>Tax rate (%)<input disabled={role!=="owner"} type="number" min="0" max="100" step="0.1" value={settingsForm.taxRate} onChange={e=>setSettingsForm({...settingsForm,taxRate:e.target.value})}/></label>
          <label>Service charge (%)<input disabled={role!=="owner"} type="number" min="0" max="100" step="0.1" value={settingsForm.serviceRate} onChange={e=>setSettingsForm({...settingsForm,serviceRate:e.target.value})}/></label>
          <label>Low-stock alert threshold<input type="number" min="0" step="any" value={settingsForm.lowStockThreshold} onChange={e=>setSettingsForm({...settingsForm,lowStockThreshold:e.target.value})}/><small className="field-hint">Warn when tracked stock reaches this quantity or lower.</small></label>
        </div></section>
        <section className="settings-block"><div className="settings-block-head"><span>Service operations</span><b>How your team works</b><small>Keep the workspace aligned with the service model you actually use.</small></div>
          {settingsForm.businessType==="restaurant"?<label className="settings-toggle"><input disabled={role!=="owner"} type="checkbox" checked={settingsForm.hasTables} onChange={e=>setSettingsForm({...settingsForm,hasTables:e.target.checked})}/><span><b>Enable table service and floor plan</b><small>Show dining tables, table orders and floor occupancy.</small></span></label>:<div className="settings-info"><ShieldCheck size={16}/><span>Table service is available only for restaurant workspaces.</span></div>}
          {role!=="owner"&&<div className="settings-info"><ShieldCheck size={16}/><span>Only the Director can change business type, currency, tax, service charge or table-service configuration.</span></div>}
        </section>
        <section className="settings-block"><div className="settings-block-head"><span>Receipts</span><b>Customer-facing message</b><small>Shown at the bottom of printed receipts.</small></div><label>Receipt footer<input value={settingsForm.receiptFooter} onChange={e=>setSettingsForm({...settingsForm,receiptFooter:e.target.value})} placeholder="Thank you. Please come again."/></label></section>
      </div>
      {error&&<p className="error-line">{error}</p>}
      <p className="fine-print">Changing business type or turning off table service may alter the tools shown to your staff. Open table orders must be completed first. Existing table and sales history is retained.</p>
      <Button className="full" onClick={saveSettings} disabled={busy||!settingsForm.name.trim()}>Save business settings <Check size={16}/></Button>
    </Modal>}

    {modal==="stock"&&<Modal title="Receive or adjust stock" subtitle="Record stock received from a supplier or correct a stock count." onClose={()=>setModal(null)}>
      <div className="form-grid">
        <label className="full-field">Product<select value={stockForm.productId} onChange={e=>setStockForm({...stockForm,productId:e.target.value})}><option value="">Select a product</option>{products.filter(p=>p.available).map(p=><option key={p.id} value={p.id}>{p.name} · {Number(p.stock_qty)||0} in stock</option>)}</select></label>
        <label>Quantity change<input type="number" step="any" value={stockForm.quantity} onChange={e=>setStockForm({...stockForm,quantity:e.target.value})} placeholder="Positive adds, negative corrects"/></label>
        <label>Unit cost ({restaurant.currency||"NGN"})<input type="number" min="0" value={stockForm.costPrice} onChange={e=>setStockForm({...stockForm,costPrice:e.target.value})} placeholder="Optional new cost"/></label>
        <label>Supplier / reference<input value={stockForm.supplier} onChange={e=>setStockForm({...stockForm,supplier:e.target.value})} placeholder="Supplier name or invoice number"/></label>
        <label>Reason<input value={stockForm.reason} onChange={e=>setStockForm({...stockForm,reason:e.target.value})} placeholder="Stock received, damaged, correction…"/></label>
      </div>
      {error&&<p className="error-line">{error}</p>}
      <p className="fine-print">Positive quantity adds stock. Negative quantity reduces it. Every movement is saved in the inventory history.</p>
      <Button className="full" onClick={adjustStock} disabled={busy||!stockForm.productId||!stockForm.quantity||Number(stockForm.quantity)===0}>{busy?"Saving…":"Record stock movement"}</Button>
    </Modal>}

    {modal==="shift"&&<Modal title="Close shift" subtitle="Count each payment method and review the variance before closing." onClose={()=>setModal(null)}>
      <div className="reconcile">
        <div className="reconcile-head"><span>Expected from recorded sales</span><b>{activeShift?.opened_at?new Date(activeShift.opened_at).toLocaleString("en-NG",{dateStyle:"medium",timeStyle:"short"}):"Current shift"}</b></div>
        {(["cash","transfer","pos"] as const).map(method=>{const title=method==="cash"?"Cash":method==="transfer"?"Transfer":"POS";const variance=shiftVariance(method);return <div className="reconcile-row" key={method}><span>{title}</span><b>{formatMoney(shiftExpected[method])}</b><strong className={variance===0?"balanced":variance<0?"short":"over"}>{variance===0?"Balanced":(variance>0?"Over ":"Short ")+formatMoney(Math.abs(variance))}</strong></div>})}
      </div>
      <div className="form-grid">
        <label>Cash counted ({restaurant.currency||"NGN"})<input type="number" min="0" value={shiftCounts.cash} onChange={e=>setShiftCounts({...shiftCounts,cash:e.target.value})}/></label>
        <label>Transfer counted ({restaurant.currency||"NGN"})<input type="number" min="0" value={shiftCounts.transfer} onChange={e=>setShiftCounts({...shiftCounts,transfer:e.target.value})}/></label>
        <label>POS counted ({restaurant.currency||"NGN"})<input type="number" min="0" value={shiftCounts.pos} onChange={e=>setShiftCounts({...shiftCounts,pos:e.target.value})}/></label>
        <label>Shift note<input value={shiftCounts.note} onChange={e=>setShiftCounts({...shiftCounts,note:e.target.value})} placeholder="Explain any difference (optional)"/></label>
      </div>
      <div className="notice"><ShieldCheck size={18}/><p>Expected totals include payments recorded since this shift was opened. Any overage or shortage is saved in the shift record.</p></div>
      <Button className="full" onClick={closeShift} disabled={busy}>Close shift and save reconciliation <Check size={17}/></Button>
    </Modal>}
  </div>;
}

function ReportsPanel({sales,orders,currency="NGN",businessType="restaurant",onRefresh,api}:{sales:AnyRow;orders:Order[];currency?:string;businessType?:string;onRefresh:()=>void;api:(path:string,options?:RequestInit)=>Promise<any>}){
  const [report,setReport]=useState<AnyRow|null>(null);
  const reloadReport=useCallback(()=>{api("reports").then(setReport).catch(()=>{})},[api]);
  useEffect(()=>{reloadReport()},[reloadReport]);
  const paidItems=orders.reduce((n,o)=>n+o.items.filter(i=>i.paid).length,0);
  const noun=businessType==="restaurant"?"menu items":"products";
  const cash=Number(sales.cash||0),transfer=Number(sales.transfer||0),pos=Number(sales.pos||0);
  const methodTotal=cash+transfer+pos;
  const pct=(n:number)=>methodTotal>0?(n/methodTotal)*100:0;
  const popular:AnyRow[]=report?.popular||[];
  const topRevenue=popular.reduce((m,i)=>Math.max(m,Number(i.revenue)||0),0);
  return <section className="page">
    <div className="page-heading"><div><span className="eyebrow">Business performance</span><h1>Sales overview</h1><p>See what’s coming through the till and which {noun} are selling.</p></div><Button kind="soft" onClick={()=>{onRefresh();reloadReport()}}><RefreshCw size={16}/> Refresh</Button></div>
    <div className="stat-grid">
      <article className="stat-card"><div className="stat-top"><span className="stat-label">Today’s sales</span><span className="stat-icon success"><CircleDollarSign size={18}/></span></div><b className="stat-value money">{money(sales.total,currency)}</b><div className="stat-sub">{sales.count||0} successful payments</div></article>
      <article className="stat-card"><div className="stat-top"><span className="stat-label">Cash</span><span className="stat-icon"><Wallet size={18}/></span></div><b className="stat-value money">{money(sales.cash,currency)}</b><div className="stat-sub">Cash payments</div></article>
      <article className="stat-card"><div className="stat-top"><span className="stat-label">Bank transfer</span><span className="stat-icon info"><Activity size={18}/></span></div><b className="stat-value money">{money(sales.transfer,currency)}</b><div className="stat-sub">Transfer payments</div></article>
      <article className="stat-card"><div className="stat-top"><span className="stat-label">POS terminal</span><span className="stat-icon warning"><CreditCard size={18}/></span></div><b className="stat-value money">{money(sales.pos,currency)}</b><div className="stat-sub">Card terminal payments</div></article>
    </div>
    <section className="panel">
      <div className="panel-head"><div><h2>Payment mix</h2><p>How customers paid today.</p></div></div>
      <div className="method-bar" role="img" aria-label="Payment method split"><i style={{width:pct(cash)+"%"}}/><i style={{width:pct(transfer)+"%"}}/><i style={{width:pct(pos)+"%"}}/></div>
      <div className="method-legend"><span><i className="legend-dot c1"/>Cash <b>{Math.round(pct(cash))}%</b></span><span><i className="legend-dot c2"/>Transfer <b>{Math.round(pct(transfer))}%</b></span><span><i className="legend-dot c3"/>POS <b>{Math.round(pct(pos))}%</b></span></div>
    </section>
    <section className="panel">
      <div className="panel-head"><div><h2>Top-selling {noun}</h2><p>Last 30 days</p></div></div>
      <div className="rank-list">
        {popular.map((item:AnyRow,i:number)=><div className="rank-row" key={item.name}><span className="rank">{i+1}</span><div className="rank-name"><b>{item.name}</b><small>{Number(item.quantity)} items sold</small><div className="rank-bar"><i style={{width:(topRevenue>0?Math.max(4,(Number(item.revenue)/topRevenue)*100):0)+"%"}}/></div></div><b>{money(item.revenue,currency)}</b></div>)}
        {!popular.length&&<div className="empty-state"><BarChart3/><b>Your sales story starts here</b><span>Your best-selling {businessType==="restaurant"?"items":"products"} will appear after completed payments.</span></div>}
      </div>
      <div className="report-foot"><span>{paidItems} paid order lines in currently open tickets.</span><span>Amounts shown in {currency}.</span></div>
    </section>
  </section>
}
