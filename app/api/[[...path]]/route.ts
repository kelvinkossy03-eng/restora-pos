import { NextRequest } from "next/server";
import { createHash, randomBytes } from "node:crypto";
import { compareSecret, hashSecret, initSchema, issueSession, query, readSession, sessionCookie, transaction } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Auth = { id: string; restaurantId: string; role: string; name: string };
const json = (data: unknown, status = 200, headers?: HeadersInit) =>
  Response.json(data, { status, headers });
const body = async (request: Request) => request.json().catch(() => ({}));
const fail = (message: string, status = 400) => json({ error: message }, status);
const allowed = (auth: Auth, roles: string[]) => roles.includes(auth.role);

// Cookie-authenticated mutations must originate from this app. SameSite cookies
// are useful defense-in-depth, but checking Origin also protects deployments where
// browsers or embedded clients send cookies in unexpected cross-site contexts.
const rejectCrossSiteMutation = (request: Request) => {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  if (origin && origin !== new URL(request.url).origin) {
    return fail("Cross-site requests are not allowed.", 403);
  }
  if (!origin && fetchSite === "cross-site") {
    return fail("Cross-site requests are not allowed.", 403);
  }
  return null;
};
const audit = async (auth: Auth, action: string, entity: string, entityId = "", details: unknown = {}) => {
  try {
    await query("INSERT INTO restora_audit_events (restaurant_id,user_id,action,entity,entity_id,details) VALUES ($1,$2,$3,$4,$5,$6)", [auth.restaurantId, auth.id, action, entity, entityId, JSON.stringify(details)]);
  } catch (error) {
    console.error("Restora audit write failed after the business action completed.", error);
  }
};

async function requireAuth(request: Request, roles?: string[]) {
  const session = await readSession(request) as Auth | null;
  if (!session) throw Object.assign(new Error("Sign in to continue."), { status: 401 });
  const current = await query("SELECT id,restaurant_id,name,role FROM restora_users WHERE id=$1 AND restaurant_id=$2 AND active=true",[session.id,session.restaurantId]);
  if (!current.rowCount) throw Object.assign(new Error("Your staff access has been disabled. Sign in again or contact your Director."), { status: 401 });
  const auth:Auth={id:current.rows[0].id,restaurantId:current.rows[0].restaurant_id,name:current.rows[0].name,role:current.rows[0].role};
  if (roles && !allowed(auth, roles)) throw Object.assign(new Error("Your staff role does not have permission for this action."), { status: 403 });
  return auth;
}

async function snapshot(auth: Auth) {
  const canManage=["owner","admin","manager"].includes(auth.role);
  const canViewFinancial=["owner","admin","manager","cashier"].includes(auth.role);
  const [restaurant, users, tables, categories, products, orders, sales, shifts, shiftTotals, stockMovements] = await Promise.all([
    query("SELECT id,name,phone,address,currency,business_type,has_tables,prep_mode,kitchen_output,low_stock_threshold,tax_rate,service_rate,receipt_footer FROM restora_restaurants WHERE id=$1", [auth.restaurantId]),
    canManage?query("SELECT u.id,u.name,u.username,u.role,u.active,u.created_at,EXISTS(SELECT 1 FROM restora_nfc_cards n WHERE n.user_id=u.id AND n.restaurant_id=u.restaurant_id AND n.active=true) AS nfc_enabled FROM restora_users u WHERE u.restaurant_id=$1 ORDER BY u.created_at", [auth.restaurantId]):Promise.resolve({rows:[] as any[]}),
    query("SELECT id,label,section,seats,sort_order,active FROM restora_tables WHERE restaurant_id=$1 AND active=true ORDER BY sort_order,label", [auth.restaurantId]),
    query("SELECT id,name,sort_order FROM restora_categories WHERE restaurant_id=$1 AND active=true ORDER BY sort_order,name", [auth.restaurantId]),
    canManage?query("SELECT id,category_id,name,sku,price,cost_price,batch_number,expires_on,(expires_on IS NOT NULL AND expires_on < (now() AT TIME ZONE 'Africa/Lagos')::date) AS expired,station,track_stock,stock_qty,available FROM restora_products WHERE restaurant_id=$1 ORDER BY name", [auth.restaurantId]):query("SELECT id,category_id,name,sku,price,expires_on,(expires_on IS NOT NULL AND expires_on < (now() AT TIME ZONE 'Africa/Lagos')::date) AS expired,station,track_stock,stock_qty,available FROM restora_products WHERE restaurant_id=$1 ORDER BY name", [auth.restaurantId]),
    query("SELECT o.id,o.table_id,o.order_type,o.customer_name,o.note,o.status,o.created_at,o.updated_at,t.label AS table_label, COALESCE(json_agg(json_build_object('id',i.id,'productId',i.product_id,'name',i.name,'price',i.price,'qty',i.qty,'note',i.note,'status',i.status,'plate',i.plate,'paid',i.paid) ORDER BY i.created_at) FILTER (WHERE i.id IS NOT NULL),'[]') AS items FROM restora_orders o LEFT JOIN restora_tables t ON t.id=o.table_id LEFT JOIN restora_order_items i ON i.order_id=o.id WHERE o.restaurant_id=$1 AND o.closed_at IS NULL GROUP BY o.id,t.label ORDER BY o.created_at DESC", [auth.restaurantId]),
    canViewFinancial?query("SELECT COALESCE(sum(amount),0) AS total, count(*)::int AS count, COALESCE(sum((breakdown->>'Cash')::numeric),0) AS cash, COALESCE(sum((breakdown->>'Transfer')::numeric),0) AS transfer, COALESCE(sum((breakdown->>'POS')::numeric),0) AS pos FROM restora_payments WHERE restaurant_id=$1 AND (created_at AT TIME ZONE 'Africa/Lagos')::date=(now() AT TIME ZONE 'Africa/Lagos')::date", [auth.restaurantId]):Promise.resolve({rows:[{total:0,count:0,cash:0,transfer:0,pos:0}]}),
    canViewFinancial?query("SELECT id,opened_at,closed_at,expected_cash,counted_cash,expected_transfer,counted_transfer,expected_pos,counted_pos FROM restora_shifts WHERE restaurant_id=$1 ORDER BY opened_at DESC LIMIT 10", [auth.restaurantId]):Promise.resolve({rows:[] as any[]}),
    canViewFinancial?query("SELECT s.id,s.opened_at,COALESCE(sum((p.breakdown->>'Cash')::numeric),0) AS cash,COALESCE(sum((p.breakdown->>'Transfer')::numeric),0) AS transfer,COALESCE(sum((p.breakdown->>'POS')::numeric),0) AS pos FROM restora_shifts s LEFT JOIN restora_payments p ON p.restaurant_id=s.restaurant_id AND p.created_at>=s.opened_at WHERE s.restaurant_id=$1 AND s.closed_at IS NULL GROUP BY s.id,s.opened_at ORDER BY s.opened_at DESC LIMIT 1",[auth.restaurantId]):Promise.resolve({rows:[] as any[]}),
    canManage?query("SELECT m.id,m.movement_type,m.quantity,m.reason,m.reference,m.created_at,p.name AS product_name,u.name AS staff_name FROM restora_stock_movements m LEFT JOIN restora_products p ON p.id=m.product_id LEFT JOIN restora_users u ON u.id=m.user_id WHERE m.restaurant_id=$1 ORDER BY m.created_at DESC LIMIT 30",[auth.restaurantId]):Promise.resolve({rows:[] as any[]})
  ]);
  return {
    user: { id: auth.id, name: auth.name, role: auth.role },
    restaurant: restaurant.rows[0],
    users: users.rows,
    tables: tables.rows,
    categories: categories.rows,
    products: products.rows,
    orders: orders.rows,
    sales: sales.rows[0],
    shifts: shifts.rows,
    shiftTotals: shiftTotals.rows[0]||null,
    stockMovements: stockMovements.rows
  };
}

async function getHandler(request: NextRequest, path: string[]) {
  const endpoint = path.join("/");
  if (endpoint === "health" || endpoint === "bootstrap") {
    await initSchema();
    const result = await query("SELECT count(*)::int AS count FROM restora_restaurants");
    return json({ configured: true, needsSetup: result.rows[0].count === 0, restaurants: result.rows[0].count });
  }
  if (endpoint === "me") {
    const session = await readSession(request) as Auth | null;
    if (!session) return json({ user: null });
    const current = await query("SELECT id,name,role FROM restora_users WHERE id=$1 AND restaurant_id=$2 AND active=true",[session.id,session.restaurantId]);
    if (!current.rowCount) return json({ user: null },200,{"Set-Cookie":sessionCookie("",true)});
    return json({ user: { id: current.rows[0].id, name: current.rows[0].name, role: current.rows[0].role } });
  }
  const auth = await requireAuth(request);
  if (endpoint === "devices") {
    if (!allowed(auth,["owner","admin","manager"])) return fail("Not allowed.",403);
    const result=await query("SELECT d.id,d.label,d.device_type,d.status,d.created_at,d.approved_at,d.last_seen_at,u.name AS registered_by_name,a.name AS approved_by_name FROM restora_devices d LEFT JOIN restora_users u ON u.id=d.registered_by LEFT JOIN restora_users a ON a.id=d.approved_by WHERE d.restaurant_id=$1 ORDER BY d.created_at DESC",[auth.restaurantId]);
    return json({devices:result.rows});
  }
  if (endpoint === "device-config") {
    if (!allowed(auth,["owner","admin","manager"])) return fail("Not allowed.",403);
    const result=await query("SELECT access_mode,allow_personal_devices,allow_shared_devices,require_pin_on_shared,nfc_enabled,idle_lock_minutes,session_timeout_minutes,device_profiles,role_preferences,updated_at FROM restora_device_policies WHERE restaurant_id=$1",[auth.restaurantId]);
    return json({policy:result.rows[0]||{access_mode:"hybrid",allow_personal_devices:true,allow_shared_devices:true,require_pin_on_shared:true,nfc_enabled:true,idle_lock_minutes:5,session_timeout_minutes:480,device_profiles:[],role_preferences:{}}});
  }
  if (endpoint === "snapshot") {
    await initSchema();
    return json(await snapshot(auth));
  }
  if (endpoint === "reports") {
    if (!allowed(auth, ["owner", "admin", "manager", "cashier"])) return fail("Not allowed.", 403);
    const totals = await query("SELECT COALESCE(sum(amount),0) AS total,count(*)::int AS transactions,COALESCE(sum((breakdown->>'Cash')::numeric),0) AS cash,COALESCE(sum((breakdown->>'Transfer')::numeric),0) AS transfer,COALESCE(sum((breakdown->>'POS')::numeric),0) AS pos FROM restora_payments WHERE restaurant_id=$1 AND created_at >= now()-interval '30 days'", [auth.restaurantId]);
    const popular = await query("SELECT i.name,sum(i.qty)::numeric AS quantity,sum(i.qty*i.price)::numeric AS revenue FROM restora_order_items i JOIN restora_orders o ON o.id=i.order_id WHERE o.restaurant_id=$1 AND i.paid=true AND o.created_at >= now()-interval '30 days' GROUP BY i.name ORDER BY quantity DESC LIMIT 8", [auth.restaurantId]);
    return json({ totals: totals.rows[0], popular: popular.rows });
  }
  return fail("Endpoint not found.", 404);
}

async function postHandler(request: NextRequest, path: string[]) {
  const endpoint = path.join("/");
  const data = await body(request);
  if (endpoint === "auth/nfc-login") {
    const token=String(data.token||"").trim();
    if(!/^[A-Za-z0-9_-]{40,100}$/.test(token))return fail("This NFC card is not a valid Restora staff card.",401);
    const tokenHash=createHash("sha256").update(token).digest("hex");
    const card=await query("SELECT n.id AS card_id,u.id,u.restaurant_id,u.name,u.role,u.username FROM restora_nfc_cards n JOIN restora_users u ON u.id=n.user_id AND u.restaurant_id=n.restaurant_id WHERE n.token_hash=$1 AND n.active=true AND u.active=true LIMIT 1",[tokenHash]);
    if(!card.rowCount)return fail("This staff card is not active. Ask your Director to issue or reactivate a card.",401);
    await query("UPDATE restora_nfc_cards SET last_used_at=now() WHERE id=$1",[card.rows[0].card_id]);
    const user=card.rows[0];
    await query("DELETE FROM restora_login_attempts WHERE username=$1",[user.username]);
    const sessionUser={id:user.id,restaurant_id:user.restaurant_id,name:user.name,role:user.role};
    const signed=await issueSession(sessionUser);
    await audit({id:user.id,restaurantId:user.restaurant_id,name:user.name,role:user.role},"nfc_login","nfc_card",user.card_id,{});
    return json({ok:true,user:{id:user.id,name:user.name,role:user.role}},200,{"Set-Cookie":sessionCookie(signed)});
  }
  if (endpoint === "setup") {
    await initSchema();
    const restaurantName = String(data.restaurantName || "").trim();
    const ownerName = String(data.ownerName || "").trim();
    const username = String(data.username || "").trim().toLowerCase();
    const password = String(data.password || "");
    const email = String(data.email || "").trim().toLowerCase();
    if (!restaurantName || !ownerName || !username || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8) return fail("Enter your business name, your name, a valid email, a username and a password of at least 8 characters.");
    const allowedTypes = ["restaurant","pharmacy","retail","supermarket","other"];
    const businessType = allowedTypes.includes(String(data.businessType)) ? String(data.businessType) : "other";
    const hasTables = businessType === "restaurant" && data.hasTables === true;
    const currency=["NGN","USD","GBP","EUR"].includes(String(data.currency))?String(data.currency):"NGN";
    const duplicate = await query("SELECT id FROM restora_users WHERE lower(username)=lower($1) OR lower(email)=lower($2) LIMIT 1", [username,email]);
    if (duplicate.rowCount) return fail("That username or email is already registered. Choose another.", 409);
    const passwordHash = await hashSecret(password);
    const result = await transaction(async (client) => {
      // Serialize first-time setup attempts across serverless instances. The lock is
      // transaction-scoped, so it is automatically released on commit or rollback.
      await client.query("SELECT pg_advisory_xact_lock(72657374, 6)");
      const existing = await client.query("SELECT 1 FROM restora_restaurants LIMIT 1");
      if (existing.rowCount) return null;

      const r = await client.query("INSERT INTO restora_restaurants (name,phone,address,currency,business_type,has_tables) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [restaurantName, String(data.phone || ""), String(data.address || ""), currency, businessType, hasTables]);
      const rid = r.rows[0].id;
      const u = await client.query("INSERT INTO restora_users (restaurant_id,name,email,username,role,password_hash) VALUES ($1,$2,$3,$4,'owner',$5) RETURNING id,restaurant_id,name,role", [rid, ownerName, email, username, passwordHash]);
      const starterCategories: Record<string,string[]> = {
        restaurant:["Food","Drinks","Sides","Proteins"],
        pharmacy:["Medicines","Over the counter","Personal care","Wellness"],
        retail:["General goods","Clothing","Home","Accessories"],
        supermarket:["Groceries","Drinks","Household","Personal care"],
        other:["Products","Services","Other"]
      };
      for (const [index,name] of starterCategories[businessType].entries()) {
        await client.query("INSERT INTO restora_categories (restaurant_id,name,sort_order) VALUES ($1,$2,$3)",[rid,name,index]);
      }
      await client.query("INSERT INTO restora_audit_events (restaurant_id,user_id,action,entity,details) VALUES ($1,$2,'setup','restaurant',$3)", [rid,u.rows[0].id,JSON.stringify({restaurantName})]);
      return u.rows[0];
    });
    if (!result) return fail("Restora has already been set up. Ask an existing Director to create staff accounts.", 409);
    const token = await issueSession(result);
    return json({ ok: true, user: result }, 201, { "Set-Cookie": sessionCookie(token) });
  }
  if (endpoint === "auth/forgot-password") {
    const email=String(data.email||"").trim().toLowerCase();
    if(!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email))return fail("Enter the email address registered to your Director account.");
    const apiKey=process.env.RESEND_API_KEY;
    const from=process.env.RESEND_FROM_EMAIL;
    // Keep the response generic whether or not an account exists.
    const user=await query("SELECT id,name,email FROM restora_users WHERE lower(email)=lower($1) AND role='owner' AND active=true LIMIT 1",[email]);
    if(user.rowCount){
      if(!apiKey||!from){console.error("Password reset email is not configured: set RESEND_API_KEY and RESEND_FROM_EMAIL.");return fail("Password recovery email is not configured yet. Please contact the system administrator.",503);}
      const rawToken=randomBytes(32).toString("hex");
      const tokenHash=createHash("sha256").update(rawToken).digest("hex");
      await query("CREATE TABLE IF NOT EXISTS restora_password_resets (id bigserial PRIMARY KEY,user_id uuid NOT NULL REFERENCES restora_users(id) ON DELETE CASCADE,token_hash text NOT NULL UNIQUE,expires_at timestamptz NOT NULL,used_at timestamptz,created_at timestamptz NOT NULL DEFAULT now())");
      await query("UPDATE restora_password_resets SET used_at=now() WHERE user_id=$1 AND used_at IS NULL",[user.rows[0].id]);
      await query("INSERT INTO restora_password_resets(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '15 minutes')",[user.rows[0].id,tokenHash]);
      const resetUrl=new URL("/",request.url);resetUrl.searchParams.set("reset",rawToken);
      const emailResponse=await fetch("https://api.resend.com/emails",{method:"POST",headers:{"Authorization":"Bearer "+apiKey,"Content-Type":"application/json"},body:JSON.stringify({from,to:[email],subject:"Reset your Restora Director password",html:`<div style="font-family:Arial,sans-serif;background:#07100a;color:#f4f8f5;padding:32px;border-radius:16px"><h1>Reset your Restora password</h1><p>Hello ${String(user.rows[0].name||"there").replace(/[&<>"]/g,"")},</p><p>We received a request to reset the password for your Restora Director account.</p><p><a href="${resetUrl.toString()}" style="display:inline-block;background:#65e49a;color:#07150c;text-decoration:none;padding:14px 22px;border-radius:10px;font-weight:bold">Create a new password</a></p><p>This link expires in 15 minutes and can only be used once. If you did not request this, you can ignore this email.</p></div>`})});
      if(!emailResponse.ok){const detail=await emailResponse.text();console.error("Restora reset email delivery failed",detail);return fail("We couldn't send the recovery email. Please try again later or contact support.",502);}
    }
    return json({ok:true,message:"If a Director account exists for that email, a password reset link has been sent."});
  }
  if (endpoint === "auth/reset-password") {
    const token=String(data.token||"");
    const password=String(data.password||"");
    if(!/^[a-f0-9]{64}$/.test(token))return fail("This password reset link is invalid or expired.");
    if(password.length<8)return fail("Your new password must be at least 8 characters.");
    await query("CREATE TABLE IF NOT EXISTS restora_password_resets (id bigserial PRIMARY KEY,user_id uuid NOT NULL REFERENCES restora_users(id) ON DELETE CASCADE,token_hash text NOT NULL UNIQUE,expires_at timestamptz NOT NULL,used_at timestamptz,created_at timestamptz NOT NULL DEFAULT now())");
    const tokenHash=createHash("sha256").update(token).digest("hex");
    const passwordHash=await hashSecret(password);
    const changed=await transaction(async(client)=>{
      const reset=await client.query("SELECT id,user_id FROM restora_password_resets WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now() FOR UPDATE",[tokenHash]);
      if(!reset.rowCount)return false;
      await client.query("UPDATE restora_users SET password_hash=$1 WHERE id=$2 AND active=true",[passwordHash,reset.rows[0].user_id]);
      await client.query("UPDATE restora_password_resets SET used_at=now() WHERE user_id=$1 AND used_at IS NULL",[reset.rows[0].user_id]);
      return true;
    });
    if(!changed)return fail("This password reset link is invalid, expired or already used.",400);
    return json({ok:true,message:"Your password has been updated. You can now sign in."});
  }
  if (endpoint === "auth/login") {
    await initSchema();
    const username = String(data.username || "").trim().toLowerCase();
    const value = String(data.secret || "");
    const method = data.method === "pin" ? "pin" : "password";
    if (!username || !value) return fail("Enter your staff username and sign-in code.");
    const attempts=await query("SELECT locked_until FROM restora_login_attempts WHERE username=$1",[username]);
    if(attempts.rows[0]?.locked_until&&new Date(attempts.rows[0].locked_until).getTime()>Date.now())return fail("Too many sign-in attempts. Wait 15 minutes or contact your Director.",429);
    const result = await query("SELECT id,restaurant_id,name,role,username,password_hash,pin_hash FROM restora_users WHERE lower(username)=lower($1) AND active=true LIMIT 1", [username]);
    const user = result.rows[0];
    const hash = method === "pin" ? user?.pin_hash : user?.password_hash;
    if (!user || !hash || !(await compareSecret(value, hash))) {
      await query("INSERT INTO restora_login_attempts (username,attempts,window_started_at,locked_until) VALUES ($1,1,now(),NULL) ON CONFLICT(username) DO UPDATE SET attempts=CASE WHEN restora_login_attempts.window_started_at<now()-interval '15 minutes' THEN 1 ELSE restora_login_attempts.attempts+1 END,window_started_at=CASE WHEN restora_login_attempts.window_started_at<now()-interval '15 minutes' THEN now() ELSE restora_login_attempts.window_started_at END,locked_until=CASE WHEN (CASE WHEN restora_login_attempts.window_started_at<now()-interval '15 minutes' THEN 1 ELSE restora_login_attempts.attempts+1 END)>=5 THEN now()+interval '15 minutes' ELSE restora_login_attempts.locked_until END",[username]);
      return fail("The username or sign-in code is incorrect.", 401);
    }
    await query("DELETE FROM restora_login_attempts WHERE username=$1",[username]);
    const token = await issueSession(user as { id: string; restaurant_id: string; role: string; name: string });
    await audit({id:user.id,restaurantId:user.restaurant_id,name:user.name,role:user.role},"login","session");
    return json({ ok: true, user: { id:user.id,name:user.name,role:user.role } }, 200, { "Set-Cookie": sessionCookie(token) });
  }
  if (endpoint === "auth/logout") return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("",true) });

  const auth = await requireAuth(request);
  if (endpoint === "offline-sync") {
    const operation=data.operation||{};
    const operationId=String(operation.id||"");
    const kind=String(operation.kind||"");
    const payload=operation.payload||{};
    const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if(!uuidPattern.test(operationId))return fail("Offline action has an invalid identifier.");
    if(kind==="order_create"||kind==="order_add_items"){
      if(!allowed(auth,["owner","admin","manager","waiter","cashier"]))return fail("Not allowed.",403);
      const orderId=String(payload.orderId||"");
      const items=Array.isArray(payload.items)?payload.items:[];
      if(!uuidPattern.test(orderId)||!items.length||items.length>100)return fail("The offline order is incomplete or invalid.");
      for(const item of items){if(!uuidPattern.test(String(item.id||""))||!uuidPattern.test(String(item.productId||""))||!Number.isFinite(Number(item.qty))||Number(item.qty)<=0)return fail("An offline order item is invalid.");}
      const orderType=String(payload.orderType||"takeaway");
      const tableId=payload.tableId?String(payload.tableId):null;
      if(kind==="order_create"&&(!["dine_in","takeaway","delivery"].includes(orderType)||(orderType==="dine_in"&&!tableId)||(tableId&&!uuidPattern.test(tableId))))return fail("The offline order type or table is invalid.");
      if(kind==="order_add_items"&&tableId)return fail("Additional offline items cannot change the order table.");
      const workflow=await query("SELECT prep_mode,business_type,has_tables FROM restora_restaurants WHERE id=$1",[auth.restaurantId]);
      if(!workflow.rowCount)return fail("Business workspace not found.",404);
      if(kind==="order_create"&&tableId&&(workflow.rows[0].business_type!=="restaurant"||!workflow.rows[0].has_tables))return fail("Table service is not enabled for this workspace.",400);
      const initialItemStatus=workflow.rows[0].prep_mode==="pre_prepared"?"ready":"pending";
      const result=await transaction(async(client)=>{
        let order=await client.query("SELECT id FROM restora_orders WHERE id=$1 AND restaurant_id=$2 FOR UPDATE",[orderId,auth.restaurantId]);
        if(kind==="order_create"&&!order.rowCount){
          if(tableId){
            const locked=await client.query("SELECT id FROM restora_tables WHERE id=$1 AND restaurant_id=$2 AND active=true FOR UPDATE",[tableId,auth.restaurantId]);
            if(!locked.rowCount)throw Object.assign(new Error("That table is no longer active. Refresh after reconnecting."),{status:409});
            const existing=await client.query("SELECT id FROM restora_orders WHERE restaurant_id=$1 AND table_id=$2 AND closed_at IS NULL LIMIT 1 FOR UPDATE",[auth.restaurantId,tableId]);
            if(existing.rowCount)throw Object.assign(new Error("That table already has an open order. Sync the other device before continuing."),{status:409});
          }
          await client.query("INSERT INTO restora_orders (id,restaurant_id,table_id,order_type,customer_name,note,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)",[orderId,auth.restaurantId,tableId,orderType,String(payload.customerName||""),String(payload.note||""),auth.id]);
          order={rowCount:1,rows:[{id:orderId}]} as any;
        }
        if(!order.rowCount)throw Object.assign(new Error("The order to update could not be found. Sync the first offline order before adding items."),{status:404});
        const open=await client.query("SELECT id FROM restora_orders WHERE id=$1 AND restaurant_id=$2 AND closed_at IS NULL",[orderId,auth.restaurantId]);
        if(!open.rowCount)throw Object.assign(new Error("This order has already been closed."),{status:409});
        for(const item of items){
          const prior=await client.query("SELECT id FROM restora_order_items WHERE id=$1 AND order_id=$2",[item.id,orderId]);
          if(prior.rowCount)continue;
          const collision=await client.query("SELECT id FROM restora_order_items WHERE id=$1",[item.id]);
          if(collision.rowCount)throw Object.assign(new Error("An offline item identifier is already in use."),{status:409});
          const product=await client.query("SELECT p.id,p.name,p.price,p.available,p.track_stock,p.stock_qty,p.expires_on,(p.expires_on IS NOT NULL AND p.expires_on < (now() AT TIME ZONE 'Africa/Lagos')::date) AS expired,COALESCE((SELECT sum(i.qty) FROM restora_order_items i JOIN restora_orders o ON o.id=i.order_id WHERE i.product_id=p.id AND o.restaurant_id=$2 AND o.closed_at IS NULL AND i.paid=false),0) AS reserved_qty FROM restora_products p WHERE p.id=$1 AND p.restaurant_id=$2 FOR UPDATE OF p",[item.productId,auth.restaurantId]);
          if(!product.rowCount||!product.rows[0].available)throw Object.assign(new Error("A menu item is no longer available: "+String(item.name||"item")),{status:409});
          if(product.rows[0].expired)throw Object.assign(new Error(String(product.rows[0].name)+" is past its expiry date and cannot be sold."),{status:409});
          const quantity=Number(item.qty);
          if(product.rows[0].track_stock&&Number(product.rows[0].stock_qty)-Number(product.rows[0].reserved_qty)<quantity)throw Object.assign(new Error(String(product.rows[0].name)+" does not have enough available stock."),{status:409});
          await client.query("INSERT INTO restora_order_items (id,order_id,product_id,name,price,qty,note,plate,status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",[item.id,orderId,product.rows[0].id,product.rows[0].name,product.rows[0].price,quantity,String(item.note||""),Math.max(1,Number(item.plate)||1),initialItemStatus]);
        }
        if(kind==="order_add_items"&&String(payload.note||""))await client.query("UPDATE restora_orders SET note=$2,updated_at=now() WHERE id=$1",[orderId,String(payload.note)]);
        return {id:orderId};
      });
      await audit(auth,kind==="order_create"?"offline_order_synced":"offline_order_items_synced","order",result.id,{itemCount:items.length,operationId});
      return json({ok:true,synced:true,order:result});
    }
    if(kind==="payment_create"){
      if(!allowed(auth,["owner","admin","manager","cashier"]))return fail("Not allowed.",403);
      const paymentId=String(payload.paymentId||"");
      const orderId=String(payload.orderId||"");
      const itemIds=Array.isArray(payload.itemIds)?payload.itemIds.map(String):[];
      if(!uuidPattern.test(paymentId)||!uuidPattern.test(orderId)||!itemIds.length||itemIds.some((id:string)=>!uuidPattern.test(id)))return fail("The offline payment is incomplete or invalid.");
      const breakdown={Cash:Math.max(0,Number(payload.cash)||0),Transfer:Math.max(0,Number(payload.transfer)||0),POS:Math.max(0,Number(payload.pos)||0)};
      const tendered=breakdown.Cash+breakdown.Transfer+breakdown.POS;
      if(!Number.isFinite(tendered)||tendered<=0)return fail("Enter a valid offline payment amount.");
      const result=await transaction(async(client)=>{
        const existing=await client.query("SELECT p.id,p.order_id,p.amount,p.breakdown,p.discount,p.tip,p.tax_amount,p.service_amount,p.created_at FROM restora_payments p WHERE p.id=$1 AND p.restaurant_id=$2",[paymentId,auth.restaurantId]);
        if(existing.rowCount){
          if(existing.rows[0].order_id!==orderId)throw Object.assign(new Error("This offline payment identifier belongs to another transaction."),{status:409});
          const p=existing.rows[0];
          return {id:p.id,createdAt:p.created_at,subtotal:0,discount:Number(p.discount),tip:Number(p.tip),tax:Number(p.tax_amount),service:Number(p.service_amount),due:Number(p.amount),breakdown:p.breakdown,alreadySynced:true};
        }
        const found=await client.query("SELECT i.*,p.expires_on,(p.expires_on IS NOT NULL AND p.expires_on < (now() AT TIME ZONE 'Africa/Lagos')::date) AS expired FROM restora_order_items i JOIN restora_orders o ON o.id=i.order_id LEFT JOIN restora_products p ON p.id=i.product_id AND p.restaurant_id=o.restaurant_id WHERE o.id=$1 AND o.restaurant_id=$2 AND o.closed_at IS NULL AND i.id=ANY($3::uuid[]) AND i.paid=false FOR UPDATE OF i",[orderId,auth.restaurantId,itemIds]);
        if(found.rowCount!==itemIds.length)throw Object.assign(new Error("Some selected items were already paid or are not available to sync."),{status:409});
        const expiredItem=found.rows.find((item:any)=>item.expired===true);
        if(expiredItem)throw Object.assign(new Error(String(expiredItem.name)+" is past its expiry date and cannot be sold. Remove it from the bill and review the stock."),{status:409});
        const subtotal=found.rows.reduce((sum:number,item:any)=>sum+Number(item.price)*Number(item.qty),0);
        const discount=Math.max(0,Math.min(subtotal,Number(payload.discount)||0));
        const tip=Math.max(0,Number(payload.tip)||0);
        const rates=await client.query("SELECT tax_rate,service_rate FROM restora_restaurants WHERE id=$1",[auth.restaurantId]);
        const taxableBase=Math.max(0,subtotal-discount);
        const tax=Math.round(taxableBase*Math.max(0,Number(rates.rows[0]?.tax_rate)||0))/100;
        const service=Math.round(taxableBase*Math.max(0,Number(rates.rows[0]?.service_rate)||0))/100;
        const due=Math.round((taxableBase+tax+service+tip)*100)/100;
        if(Math.abs(tendered-due)>0.009)throw Object.assign(new Error("The offline payment does not match the current amount due. Review the bill after reconnecting. Amount due: "+due),{status:409});
        const payment=await client.query("INSERT INTO restora_payments (id,restaurant_id,order_id,amount,method,breakdown,discount,tip,tax_amount,service_amount,reference,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id,created_at",[
          paymentId,auth.restaurantId,orderId,due,Object.entries(breakdown).filter((entry)=>entry[1]>0).map((entry)=>entry[0]).join("+"),JSON.stringify(breakdown),discount,tip,tax,service,"OFFLINE-"+paymentId,auth.id
        ]);
        let allocated=0;
        for(let index=0;index<found.rows.length;index++){
          const item=found.rows[index];
          const gross=Number(item.price)*Number(item.qty);
          const allocation=index===found.rows.length-1?Math.round((due-allocated)*100)/100:(subtotal>0?Math.round((due*gross/subtotal)*100)/100:0);
          allocated+=allocation;
          await client.query("INSERT INTO restora_payment_allocations (payment_id,order_item_id,amount) VALUES ($1,$2,$3)",[payment.rows[0].id,item.id,allocation]);
          await client.query("UPDATE restora_order_items SET paid=true WHERE id=$1",[item.id]);
          if(item.product_id){
            const stock=await client.query("UPDATE restora_products SET stock_qty=GREATEST(0,stock_qty-$1) WHERE id=$2 AND restaurant_id=$3 AND track_stock=true RETURNING id",[Number(item.qty),item.product_id,auth.restaurantId]);
            if(stock.rowCount)await client.query("INSERT INTO restora_stock_movements (restaurant_id,product_id,user_id,movement_type,quantity,reason,reference) VALUES ($1,$2,$3,'sale',$4,'Stock deducted on offline sale',$5)",[auth.restaurantId,item.product_id,auth.id,-Number(item.qty),paymentId]);
          }
        }
        await client.query("UPDATE restora_orders SET closed_at=CASE WHEN NOT EXISTS (SELECT 1 FROM restora_order_items WHERE order_id=$1 AND paid=false) THEN now() ELSE closed_at END,updated_at=now() WHERE id=$1",[orderId]);
        return {id:payment.rows[0].id,createdAt:payment.rows[0].created_at,subtotal,discount,tip,tax,service,due,breakdown,alreadySynced:false};
      });
      if(!result.alreadySynced)await audit(auth,"offline_payment_synced","payment",result.id,{orderId,amount:result.due,breakdown,operationId});
      return json({ok:true,synced:true,payment:result});
    }
    if(kind==="stock_adjust"){
      if(!allowed(auth,["owner","admin","manager"]))return fail("Not allowed.",403);
      const productId=String(payload.productId||"");
      const quantity=Number(payload.quantity);
      const costPrice=payload.costPrice===undefined||payload.costPrice===null?null:Number(payload.costPrice);
      if(!uuidPattern.test(productId)||!Number.isFinite(quantity)||quantity===0)return fail("Choose a product and enter a non-zero stock adjustment.");
      if(costPrice!==null&&(!Number.isFinite(costPrice)||costPrice<0))return fail("Enter a valid unit cost.");
      const result=await transaction(async(client)=>{
        const prior=await client.query("SELECT id FROM restora_stock_movements WHERE id=$1 AND restaurant_id=$2",[operationId,auth.restaurantId]);
        if(prior.rowCount)return {alreadySynced:true};
        const current=await client.query("SELECT p.id,p.stock_qty,COALESCE((SELECT sum(i.qty) FROM restora_order_items i JOIN restora_orders o ON o.id=i.order_id WHERE i.product_id=p.id AND o.restaurant_id=$2 AND o.closed_at IS NULL AND i.paid=false),0) AS reserved_qty FROM restora_products p WHERE p.id=$1 AND p.restaurant_id=$2 AND p.available=true FOR UPDATE OF p",[productId,auth.restaurantId]);
        if(!current.rowCount)throw Object.assign(new Error("Product not found or archived."),{status:404});
        if(Number(current.rows[0].stock_qty)+quantity<0)throw Object.assign(new Error("Stock cannot be reduced below zero."),{status:400});
        if(Number(current.rows[0].stock_qty)+quantity<Number(current.rows[0].reserved_qty))throw Object.assign(new Error("This stock is already reserved by open orders."),{status:409});
        const updated=await client.query("UPDATE restora_products SET track_stock=true,stock_qty=stock_qty+$3,cost_price=COALESCE($4,cost_price) WHERE id=$1 AND restaurant_id=$2 RETURNING id,stock_qty,cost_price",[productId,auth.restaurantId,quantity,costPrice]);
        await client.query("INSERT INTO restora_stock_movements (id,restaurant_id,product_id,user_id,movement_type,quantity,reason,reference) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",[
          operationId,auth.restaurantId,productId,auth.id,quantity>0?"purchase":"adjustment",quantity,
          String(payload.reason||(quantity>0?"Stock received":"Stock correction")),String(payload.supplier||"")
        ]);
        return {alreadySynced:false,product:updated.rows[0]};
      });
      if(!result.alreadySynced)await audit(auth,"offline_stock_adjustment_synced","product",productId,{quantity,reason:payload.reason,supplier:payload.supplier,operationId});
      return json({ok:true,synced:true,...result});
    }
    if(kind==="item_status"){
      if(!allowed(auth,["owner","admin","manager","kitchen","waiter"]))return fail("Not allowed.",403);
      const itemId=String(payload.itemId||""),status=String(payload.status||"");
      if(!uuidPattern.test(itemId)||!["pending","cooking","ready","served"].includes(status))return fail("Offline kitchen update is invalid.");
      const current=await query("SELECT i.status FROM restora_order_items i JOIN restora_orders o ON o.id=i.order_id WHERE i.id=$1 AND o.restaurant_id=$2 AND o.closed_at IS NULL",[itemId,auth.restaurantId]);
      if(!current.rowCount)return fail("The order item has not synced yet.",409);
      const previous=String(current.rows[0].status);
      if(previous===status)return json({ok:true,synced:true,alreadySynced:true});
      if(auth.role==="kitchen"&&!(previous==="pending"&&status==="cooking")&&!(previous==="cooking"&&status==="ready"))return fail("Kitchen staff can only move an item from New to Cooking, then Cooking to Ready.",403);
      if(auth.role==="waiter"){const workflow=await query("SELECT kitchen_output FROM restora_restaurants WHERE id=$1",[auth.restaurantId]);const printerReady=workflow.rows[0]?.kitchen_output==="printer"&&previous==="pending"&&status==="ready";const serving=previous==="ready"&&status==="served";if(!printerReady&&!serving)return fail("Waiters cannot make that kitchen status change.",403);}
      await query("UPDATE restora_order_items SET status=$2 WHERE id=$1",[itemId,status]);
      await audit(auth,"offline_item_status_synced","order_item",itemId,{status,operationId});
      return json({ok:true,synced:true});
    }
    return fail("Unsupported offline action.");
  }
  if (endpoint === "inventory/adjust") {
    if (!allowed(auth,["owner","admin","manager"])) return fail("Not allowed.",403);
    const productId=String(data.productId||"");
    const quantity=Number(data.quantity);
    if(!productId||!Number.isFinite(quantity)||quantity===0)return fail("Choose a product and enter a non-zero stock quantity.");
    const costPrice=data.costPrice===undefined?null:Number(data.costPrice);
    if(costPrice!==null&&(!Number.isFinite(costPrice)||costPrice<0))return fail("Enter a valid unit cost.");
    const reason=String(data.reason|| (quantity>0?"Stock received":"Stock correction"));
    const supplier=String(data.supplier||"");
    const result=await transaction(async(client)=>{
      const current=await client.query("SELECT p.id,p.stock_qty,COALESCE((SELECT sum(i.qty) FROM restora_order_items i JOIN restora_orders o ON o.id=i.order_id WHERE i.product_id=p.id AND o.restaurant_id=$2 AND o.closed_at IS NULL AND i.paid=false),0) AS reserved_qty FROM restora_products p WHERE p.id=$1 AND p.restaurant_id=$2 AND p.available=true FOR UPDATE OF p",[productId,auth.restaurantId]);
      if(!current.rowCount)throw Object.assign(new Error("Product not found or archived."),{status:404});
      if(Number(current.rows[0].stock_qty)+quantity<0)throw Object.assign(new Error("Stock cannot be reduced below zero."),{status:400});
      if(Number(current.rows[0].stock_qty)+quantity<Number(current.rows[0].reserved_qty))throw Object.assign(new Error("This stock is reserved by open orders. Settle or cancel those orders before reducing it."),{status:409});
      const updated=await client.query("UPDATE restora_products SET track_stock=true,stock_qty=stock_qty+$3,cost_price=COALESCE($4,cost_price) WHERE id=$1 AND restaurant_id=$2 RETURNING id,stock_qty,cost_price",[productId,auth.restaurantId,quantity,costPrice]);
      const movementType=quantity>0?"purchase":"adjustment";
      await client.query("INSERT INTO restora_stock_movements (restaurant_id,product_id,user_id,movement_type,quantity,reason,reference) VALUES ($1,$2,$3,$4,$5,$6,$7)",[auth.restaurantId,productId,auth.id,movementType,quantity,reason,supplier]);
      return {product:updated.rows[0],movementType};
    });
    await audit(auth,"stock_adjusted","product",productId,{quantity,movementType:result.movementType,reason,supplier});
    return json({ok:true,product:result.product});
  }
  if (endpoint === "orders") {
    if (!allowed(auth, ["owner","admin","manager","waiter","cashier"])) return fail("Not allowed.",403);
    const items = Array.isArray(data.items) ? data.items : [];
    if (!items.length) return fail("Add at least one menu item.");
    const orderType=String(data.orderType||"takeaway");
    if(!["dine_in","takeaway","delivery"].includes(orderType))return fail("Choose dine-in, takeaway or delivery.",400);
    const tableId=data.tableId?String(data.tableId):null;
    if(orderType==="dine_in"&&!tableId)return fail("Choose an active table for a dine-in order.",400);
    if(tableId){
      if(orderType!=="dine_in")return fail("A table can only be attached to a dine-in order.",400);
      const table=await query("SELECT t.id FROM restora_tables t JOIN restora_restaurants r ON r.id=t.restaurant_id WHERE t.id=$1 AND t.restaurant_id=$2 AND t.active=true AND r.business_type='restaurant' AND r.has_tables=true",[tableId,auth.restaurantId]);
      if(!table.rowCount)return fail("That table is not active in this business workspace.",400);
    }
    const workflow=await query("SELECT prep_mode FROM restora_restaurants WHERE id=$1",[auth.restaurantId]);
    const initialItemStatus=workflow.rows[0]?.prep_mode==="pre_prepared"?"ready":"pending";
    const result = await transaction(async (client) => {
      if (tableId) {
        // Serialize new orders for this table so two staff members cannot open
        // separate active bills for the same table at the same time.
        const lockedTable = await client.query("SELECT id FROM restora_tables WHERE id=$1 AND restaurant_id=$2 AND active=true FOR UPDATE", [tableId,auth.restaurantId]);
        if (!lockedTable.rowCount) throw Object.assign(new Error("That table is no longer available. Refresh and choose an active table."),{status:409});
        const existingOrder = await client.query("SELECT id FROM restora_orders WHERE restaurant_id=$1 AND table_id=$2 AND closed_at IS NULL LIMIT 1 FOR UPDATE", [auth.restaurantId,tableId]);
        if (existingOrder.rowCount) throw Object.assign(new Error("This table already has an open order. Open the existing order instead of creating another."),{status:409});
      }
      const order = await client.query("INSERT INTO restora_orders (restaurant_id,table_id,order_type,customer_name,note,created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *", [auth.restaurantId,tableId,orderType,String(data.customerName || ""),String(data.note || ""),auth.id]);
      for (const item of items) {
        const product = await client.query("SELECT p.id,p.name,p.price,p.available,p.track_stock,p.stock_qty,p.expires_on,(p.expires_on IS NOT NULL AND p.expires_on < (now() AT TIME ZONE 'Africa/Lagos')::date) AS expired,COALESCE((SELECT sum(i.qty) FROM restora_order_items i JOIN restora_orders o ON o.id=i.order_id WHERE i.product_id=p.id AND o.restaurant_id=$2 AND o.closed_at IS NULL AND i.paid=false),0) AS reserved_qty FROM restora_products p WHERE p.id=$1 AND p.restaurant_id=$2 FOR UPDATE OF p", [item.productId,auth.restaurantId]);
        if (!product.rowCount || !product.rows[0].available) throw Object.assign(new Error("One of the selected items is no longer available."),{status:409});
  
        if(product.rows[0].expired)throw Object.assign(new Error(product.rows[0].name+" is past its expiry date and cannot be sold."),{status:409});
        const requestedQty=Math.max(1,Number(item.qty)||1);
        if(product.rows[0].track_stock&&Number(product.rows[0].stock_qty)-Number(product.rows[0].reserved_qty)<requestedQty)throw Object.assign(new Error(product.rows[0].name+" does not have enough available stock."),{status:409});
        await client.query("INSERT INTO restora_order_items (order_id,product_id,name,price,qty,note,plate,status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [order.rows[0].id,product.rows[0].id,product.rows[0].name,product.rows[0].price,requestedQty,String(item.note||""),Math.max(1,Number(item.plate)||1),initialItemStatus]);
      }
      return order.rows[0];
    });
    await audit(auth,"order_created","order",result.id,{itemCount:items.length});
    return json({ ok:true,order:result },201);
  }
  if (path[0] === "orders" && path[1] && path[2] === "cancel") {
    if (!allowed(auth,["owner","admin","manager","cashier"])) return fail("Not allowed.",403);
    const result=await transaction(async(client)=>{
      const order=await client.query("SELECT id FROM restora_orders WHERE id=$1 AND restaurant_id=$2 AND closed_at IS NULL FOR UPDATE",[path[1],auth.restaurantId]);
      if(!order.rowCount)throw Object.assign(new Error("This order is already closed or does not exist."),{status:409});
      const cancelled=await client.query("SELECT count(*)::int AS count FROM restora_order_items WHERE order_id=$1 AND paid=false",[path[1]]);
      await client.query("UPDATE restora_orders SET status='cancelled',closed_at=now(),updated_at=now() WHERE id=$1",[path[1]]);
      return {cancelledItems:cancelled.rows[0].count};
    });
    await audit(auth,"order_cancelled","order",path[1],{cancelledItems:result.cancelledItems});
    return json({ok:true,...result});
  }
  if (path[0] === "orders" && path[1] && path[2] === "items") {
    if (!allowed(auth, ["owner","admin","manager","waiter","cashier"])) return fail("Not allowed.",403);
    const items = Array.isArray(data.items) ? data.items : [];
    if (!items.length) return fail("Add at least one menu item.");
    const workflow=await query("SELECT prep_mode FROM restora_restaurants WHERE id=$1",[auth.restaurantId]);
    const initialItemStatus=workflow.rows[0]?.prep_mode==="pre_prepared"?"ready":"pending";
    const result = await transaction(async (client) => {
      const order = await client.query("SELECT id FROM restora_orders WHERE id=$1 AND restaurant_id=$2 AND closed_at IS NULL FOR UPDATE", [path[1],auth.restaurantId]);
      if (!order.rowCount) throw Object.assign(new Error("This order is already closed or does not exist."),{status:409});
      for (const item of items) {
        const product = await client.query("SELECT p.id,p.name,p.price,p.available,p.track_stock,p.stock_qty,p.expires_on,(p.expires_on IS NOT NULL AND p.expires_on < (now() AT TIME ZONE 'Africa/Lagos')::date) AS expired,COALESCE((SELECT sum(i.qty) FROM restora_order_items i JOIN restora_orders o ON o.id=i.order_id WHERE i.product_id=p.id AND o.restaurant_id=$2 AND o.closed_at IS NULL AND i.paid=false),0) AS reserved_qty FROM restora_products p WHERE p.id=$1 AND p.restaurant_id=$2 FOR UPDATE OF p", [item.productId,auth.restaurantId]);
        if (!product.rowCount || !product.rows[0].available) throw Object.assign(new Error("One of the selected items is no longer available."),{status:409});
        if(product.rows[0].expired)throw Object.assign(new Error(product.rows[0].name+" is past its expiry date and cannot be sold."),{status:409});
        const requestedQty=Math.max(1,Number(item.qty)||1);
        if(product.rows[0].track_stock&&Number(product.rows[0].stock_qty)-Number(product.rows[0].reserved_qty)<requestedQty)throw Object.assign(new Error(product.rows[0].name+" does not have enough available stock."),{status:409});
        await client.query("INSERT INTO restora_order_items (order_id,product_id,name,price,qty,note,plate,status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [path[1],product.rows[0].id,product.rows[0].name,product.rows[0].price,requestedQty,String(item.note||""),Math.max(1,Number(item.plate)||1),initialItemStatus]);
      }
      await client.query("UPDATE restora_orders SET note=CASE WHEN $2='' THEN note ELSE $2 END,updated_at=now() WHERE id=$1", [path[1],String(data.note||"")]);
      return {id:path[1]};
    });
    await audit(auth,"order_items_added","order",result.id,{itemCount:items.length});
    return json({ok:true,order:result},201);
  }
  if (endpoint === "payments") {
    if (!allowed(auth, ["owner","admin","manager","cashier"])) return fail("Not allowed.",403);
    const itemIds = Array.isArray(data.itemIds) ? data.itemIds : [];
    const breakdown = { Cash:Math.max(0,Number(data.cash)||0), Transfer:Math.max(0,Number(data.transfer)||0), POS:Math.max(0,Number(data.pos)||0) };
    const tendered = breakdown.Cash + breakdown.Transfer + breakdown.POS;
    if (!data.orderId || !itemIds.length || tendered <= 0) return fail("Choose unpaid order items and enter a payment amount.");
    const result = await transaction(async (client) => {
      const found = await client.query("SELECT i.*,p.expires_on,(p.expires_on IS NOT NULL AND p.expires_on < (now() AT TIME ZONE 'Africa/Lagos')::date) AS expired FROM restora_order_items i JOIN restora_orders o ON o.id=i.order_id LEFT JOIN restora_products p ON p.id=i.product_id AND p.restaurant_id=o.restaurant_id WHERE o.id=$1 AND o.restaurant_id=$2 AND o.closed_at IS NULL AND i.id=ANY($3::uuid[]) AND i.paid=false FOR UPDATE OF i", [data.orderId,auth.restaurantId,itemIds]);
      if (found.rowCount !== itemIds.length) throw Object.assign(new Error("Some selected items were already paid or no longer belong to this order."),{status:409});
      const expiredItem=found.rows.find((item:any)=>item.expired===true);
      if(expiredItem)throw Object.assign(new Error(String(expiredItem.name)+" is past its expiry date and cannot be sold. Remove it from the bill and review the stock."),{status:409});
      const subtotal = found.rows.reduce((sum: number,item: any)=>sum+Number(item.price)*Number(item.qty),0);
      const discount = Math.max(0,Math.min(subtotal,Number(data.discount)||0));
      const tip = Math.max(0,Number(data.tip)||0);
      const rates=await client.query("SELECT tax_rate,service_rate FROM restora_restaurants WHERE id=$1",[auth.restaurantId]);
      const taxRate=Math.max(0,Number(rates.rows[0]?.tax_rate)||0);
      const serviceRate=Math.max(0,Number(rates.rows[0]?.service_rate)||0);
      const taxableBase=Math.max(0,subtotal-discount);
      const tax=Math.round(taxableBase*taxRate)/100;
      const service=Math.round(taxableBase*serviceRate)/100;
      const due = Math.round((taxableBase+tax+service+tip)*100)/100;
      if (Math.abs(tendered-due) > 0.009) throw Object.assign(new Error("Payment must equal the selected items' total after discount, tax, service charge and tip. Amount due: "+due),{status:400});
      const payment = await client.query("INSERT INTO restora_payments (restaurant_id,order_id,amount,method,breakdown,discount,tip,tax_amount,service_amount,reference,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id,created_at", [auth.restaurantId,data.orderId,due,Object.entries(breakdown).filter((entry)=>entry[1]>0).map((entry)=>entry[0]).join("+"),JSON.stringify(breakdown),discount,tip,tax,service,String(data.reference||""),auth.id]);
      let allocated=0;
      for (let index=0;index<found.rows.length;index++) {
        const item=found.rows[index];
        const gross=Number(item.price)*Number(item.qty);
        const allocation=index===found.rows.length-1?Math.round((due-allocated)*100)/100:(subtotal>0?Math.round((due*gross/subtotal)*100)/100:0);
        allocated+=allocation;
        await client.query("INSERT INTO restora_payment_allocations (payment_id,order_item_id,amount) VALUES ($1,$2,$3)", [payment.rows[0].id,item.id,allocation]);
        await client.query("UPDATE restora_order_items SET paid=true WHERE id=$1",[item.id]);
        if (item.product_id) {
          const stock=await client.query("UPDATE restora_products SET stock_qty=GREATEST(0,stock_qty-$1) WHERE id=$2 AND restaurant_id=$3 AND track_stock=true RETURNING id",[Number(item.qty),item.product_id,auth.restaurantId]);
          if(stock.rowCount)await client.query("INSERT INTO restora_stock_movements (restaurant_id,product_id,user_id,movement_type,quantity,reason,reference) VALUES ($1,$2,$3,'sale',$4,'Stock deducted on sale',$5)",[auth.restaurantId,item.product_id,auth.id,-Number(item.qty),String(data.orderId)]);
        }
      }
      await client.query("UPDATE restora_orders SET closed_at=CASE WHEN NOT EXISTS (SELECT 1 FROM restora_order_items WHERE order_id=$1 AND paid=false) THEN now() ELSE closed_at END,updated_at=now() WHERE id=$1",[data.orderId]);
      return { id:payment.rows[0].id,createdAt:payment.rows[0].created_at,subtotal,discount,tip,tax,service,due,breakdown };
    });
    await audit(auth,"payment_collected","payment",result.id,{orderId:data.orderId,amount:result.due,breakdown});
    return json({ok:true,payment:result},201);
  }
  if (endpoint === "menu/categories") {
    if (!allowed(auth,["owner","admin","manager"])) return fail("Not allowed.",403);
    const name=String(data.name||"").trim();
    if (!name) return fail("Enter a category name.");
    const duplicate=await query("SELECT id FROM restora_categories WHERE restaurant_id=$1 AND lower(name)=lower($2) AND active=true LIMIT 1",[auth.restaurantId,name]);
    if(duplicate.rowCount)return fail("A category with that name already exists.",409);
    const r=await query("INSERT INTO restora_categories (restaurant_id,name,sort_order) VALUES ($1,$2,99) RETURNING *",[auth.restaurantId,name]);
    await audit(auth,"category_created","category",r.rows[0].id,{name});
    return json({ok:true,category:r.rows[0]},201);
  }
  if (endpoint === "menu/products") {
    if (!allowed(auth,["owner","admin","manager"])) return fail("Not allowed.",403);
    const name=String(data.name||"").trim(),price=Number(data.price),sku=String(data.sku||"").trim();
    if (!name || !Number.isFinite(price) || price<0) return fail("Enter a valid product name and price.");
    if(sku){const duplicate=await query("SELECT id FROM restora_products WHERE restaurant_id=$1 AND lower(sku)=lower($2) LIMIT 1",[auth.restaurantId,sku]);if(duplicate.rowCount)return fail("That SKU or barcode is already in use.",409);}
    if(data.categoryId){
      const category=await query("SELECT id FROM restora_categories WHERE id=$1 AND restaurant_id=$2 AND active=true",[data.categoryId,auth.restaurantId]);
      if(!category.rowCount)return fail("Choose a category from this business.");
    }
    const costPrice=Math.max(0,Number(data.costPrice)||0);
    const stockQty=Math.max(0,Number(data.stockQty)||0);
    const r=await query("INSERT INTO restora_products (restaurant_id,category_id,name,sku,price,cost_price,batch_number,expires_on,station,track_stock,stock_qty) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *",[auth.restaurantId,data.categoryId||null,name,sku,price,costPrice,String(data.batchNumber||""),data.expiresOn||null,String(data.station||"General"),!!data.trackStock,stockQty]);
    if(data.trackStock&&stockQty>0)await query("INSERT INTO restora_stock_movements (restaurant_id,product_id,user_id,movement_type,quantity,reason) VALUES ($1,$2,$3,'opening',$4,'Opening stock')",[auth.restaurantId,r.rows[0].id,auth.id,stockQty]);
    await audit(auth,"product_created","product",r.rows[0].id,{name,price});
    return json({ok:true,product:r.rows[0]},201);
  }
  if (endpoint === "tables") {
    if (!allowed(auth,["owner","admin","manager"])) return fail("Not allowed.",403);
    const business=await query("SELECT business_type,has_tables FROM restora_restaurants WHERE id=$1",[auth.restaurantId]);
    if(business.rows[0]?.business_type!=="restaurant"||!business.rows[0]?.has_tables)return fail("Enable table service in Business settings before adding tables.",400);
    const label=String(data.label||"").trim();
    if (!label) return fail("Enter a table name.");
    const duplicate=await query("SELECT id FROM restora_tables WHERE restaurant_id=$1 AND lower(label)=lower($2) AND active=true LIMIT 1",[auth.restaurantId,label]);
    if(duplicate.rowCount)return fail("A table with that name already exists.",409);
    const r=await query("INSERT INTO restora_tables (restaurant_id,label,section,seats,sort_order) VALUES ($1,$2,$3,$4,99) RETURNING *",[auth.restaurantId,label,String(data.section||"Main floor"),Math.max(1,Number(data.seats)||4)]);
    await audit(auth,"table_created","table",r.rows[0].id,{label,section:data.section,seats:r.rows[0].seats});
    return json({ok:true,table:r.rows[0]},201);
  }
  if (endpoint === "staff") {
    if (!allowed(auth,["owner","admin","manager"])) return fail("Not allowed.",403);
    const name=String(data.name||"").trim(),username=String(data.username||"").trim().toLowerCase(),role=String(data.role||"");
    if (!name || !username || !["admin","manager","waiter","kitchen","cashier"].includes(role)) return fail("Enter a name, username and valid staff role.");
    if(role==="kitchen"){const business=await query("SELECT business_type FROM restora_restaurants WHERE id=$1",[auth.restaurantId]);if(business.rows[0]?.business_type!=="restaurant")return fail("Kitchen staff roles are only available for restaurant workspaces.",400);}
    if (["manager","admin"].includes(role) && auth.role!=="owner") return fail("Only the Director can create an Admin or Manager.",403);
    const duplicate=await query("SELECT id FROM restora_users WHERE lower(username)=lower($1) LIMIT 1",[username]);
    if(duplicate.rowCount)return fail("That username is already in use. Choose another.",409);
    const pin=String(data.pin||"");
    if (!/^\d{4,6}$/.test(pin)) return fail("Set a 4 to 6 digit staff PIN.");
    const r=await query("INSERT INTO restora_users (restaurant_id,name,username,role,pin_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id,name,username,role,active",[auth.restaurantId,name,username,role,await hashSecret(pin)]);
    await audit(auth,"staff_created","user",r.rows[0].id,{role,username});
    return json({ok:true,user:r.rows[0]},201);
  }
  if (path[0]==="staff" && path[1] && path[2]==="nfc") {
    if (!allowed(auth,["owner","admin","manager"])) return fail("Not allowed.",403);
    const target=await query("SELECT id,role FROM restora_users WHERE id=$1 AND restaurant_id=$2 AND active=true",[path[1],auth.restaurantId]);
    if(!target.rowCount||target.rows[0].role==="owner")return fail("Active staff account not found.",404);
    if(["admin","manager"].includes(target.rows[0].role)&&auth.role!=="owner")return fail("Only the Director can issue cards for Admins and Managers.",403);
    await query("UPDATE restora_nfc_cards SET active=false WHERE user_id=$1 AND restaurant_id=$2 AND active=true",[path[1],auth.restaurantId]);
    const token=randomBytes(32).toString("base64url");
    const tokenHash=createHash("sha256").update(token).digest("hex");
    await query("INSERT INTO restora_nfc_cards (restaurant_id,user_id,token_hash) VALUES ($1,$2,$3)",[auth.restaurantId,path[1],tokenHash]);
    await audit(auth,"nfc_card_issued","user",path[1]);
    return json({ok:true,token,format:"RESTORA_STAFF:"+token,warning:"This standard NFC tag stores a bearer credential and can be copied. Use a secure cryptographic NFC card for clone-resistant access."},201);
  }
  if (endpoint === "shifts/open") {
    if (!allowed(auth,["owner","admin","manager","cashier"])) return fail("Not allowed.",403);
    const existing=await query("SELECT id FROM restora_shifts WHERE restaurant_id=$1 AND closed_at IS NULL LIMIT 1",[auth.restaurantId]);
    if(existing.rowCount)return fail("A shift is already open. Close it before opening another.",409);
    const opened=await query("INSERT INTO restora_shifts (restaurant_id,opened_by) VALUES ($1,$2) RETURNING id,opened_at",[auth.restaurantId,auth.id]);
    await audit(auth,"shift_opened","shift",opened.rows[0].id);
    return json({ok:true,shift:opened.rows[0]},201);
  }
  if (endpoint === "shifts/close") {
    if (!allowed(auth,["owner","admin","manager","cashier"])) return fail("Not allowed.",403);
    const counted={cash:Number(data.cash),transfer:Number(data.transfer),pos:Number(data.pos)};
    if(Object.values(counted).some(value=>!Number.isFinite(value)||value<0))return fail("Enter valid non-negative counted amounts for cash, transfer and POS.",400);
    const result=await transaction(async(client)=>{
      const active=await client.query("SELECT id,opened_at FROM restora_shifts WHERE restaurant_id=$1 AND closed_at IS NULL ORDER BY opened_at DESC LIMIT 1 FOR UPDATE",[auth.restaurantId]);
      if(!active.rowCount)throw Object.assign(new Error("There is no open shift to close. Open a shift first."),{status:409});
      const totals=await client.query("SELECT COALESCE(sum((breakdown->>'Cash')::numeric),0) AS cash,COALESCE(sum((breakdown->>'Transfer')::numeric),0) AS transfer,COALESCE(sum((breakdown->>'POS')::numeric),0) AS pos FROM restora_payments WHERE restaurant_id=$1 AND created_at >= $2",[auth.restaurantId,active.rows[0].opened_at]);
      const t=totals.rows[0];
      const closed=await client.query("UPDATE restora_shifts SET closed_by=$2,closed_at=now(),expected_cash=$3,counted_cash=$4,expected_transfer=$5,counted_transfer=$6,expected_pos=$7,counted_pos=$8,note=$9 WHERE id=$1 RETURNING *",[active.rows[0].id,auth.id,t.cash,counted.cash,t.transfer,counted.transfer,t.pos,counted.pos,String(data.note||"")]);
      return {shift:closed.rows[0],expected:t};
    });
    await audit(auth,"shift_closed","shift",result.shift.id,{expected:result.expected,counted:data});
    return json({ok:true,shift:result.shift});
  }
  if (endpoint === "devices/register") {
    const deviceKey=String(data.deviceKey||"").trim();
    const label=String(data.label||"").trim().slice(0,80);
    const deviceType=["personal","shared","dedicated"].includes(String(data.deviceType))?String(data.deviceType):"shared";
    if(!/^[A-Za-z0-9_-]{24,128}$/.test(deviceKey)||!label)return fail("A valid device key and device name are required.");
    const policy=await query("SELECT allow_personal_devices,allow_shared_devices FROM restora_device_policies WHERE restaurant_id=$1",[auth.restaurantId]);
    const p=policy.rows[0];
    if(p&&((deviceType==="personal"&&!p.allow_personal_devices)||(deviceType!=="personal"&&!p.allow_shared_devices)))return fail("This business does not allow this device type.",403);
    const hash=createHash("sha256").update(deviceKey).digest("hex");
    const result=await query("INSERT INTO restora_devices (restaurant_id,device_key_hash,label,device_type,registered_by) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (restaurant_id,device_key_hash) DO UPDATE SET label=EXCLUDED.label,device_type=EXCLUDED.device_type,registered_by=EXCLUDED.registered_by,status=CASE WHEN restora_devices.status='revoked' THEN 'pending' ELSE restora_devices.status END RETURNING id,label,device_type,status,created_at",[auth.restaurantId,hash,label,deviceType,auth.id]);
    await audit(auth,"device_registered","device",result.rows[0].id,{label,deviceType,status:result.rows[0].status});
    return json({device:result.rows[0],message:result.rows[0].status==="approved"?"Device is already approved.":"Device registered and awaiting Director approval."},201);
  }
  if (endpoint === "devices/approve" || endpoint === "devices/revoke") {
    if(!allowed(auth,["owner","admin"]))return fail("Only the Director or an administrator can change device approval.",403);
    const id=String(data.id||"");
    if(!/^[0-9a-f-]{36}$/i.test(id))return fail("Choose a valid device.");
    const approved=endpoint==="devices/approve";
    const result=await query(approved
      ?"UPDATE restora_devices SET status='approved',approved_by=$1,approved_at=now() WHERE id=$2 AND restaurant_id=$3 AND status<>'revoked' RETURNING id,label,status"
      :"UPDATE restora_devices SET status='revoked' WHERE id=$1 AND restaurant_id=$2 RETURNING id,label,status",
      approved?[auth.id,id,auth.restaurantId]:[id,auth.restaurantId]);
    if(!result.rowCount)return fail("Device not found or cannot be approved.",404);
    await audit(auth,approved?"device_approved":"device_revoked","device",id,{label:result.rows[0].label});
    return json({device:result.rows[0]});
  }
  if (endpoint === "device-config") {
    if (auth.role!=="owner") return fail("Only the Director can change device and staff access policies.",403);
    const accessMode=String(data.accessMode||"hybrid");
    if(!["dedicated","shared_pin","shared_nfc","hybrid","personal_phone"].includes(accessMode))return fail("Choose a valid device access mode.");
    const idle=Number(data.idleLockMinutes),timeout=Number(data.sessionTimeoutMinutes);
    if(!Number.isInteger(idle)||idle<0||idle>120||!Number.isInteger(timeout)||timeout<15||timeout>1440)return fail("Enter valid device lock and session timeout values.");
    const profiles=Array.isArray(data.deviceProfiles)?data.deviceProfiles:[];
    if(profiles.length>30)return fail("You can configure up to 30 device profiles.");
    for(const profile of profiles){
      if(!profile||typeof profile!=="object"||!String(profile.name||"").trim()||!["shared","dedicated","personal"].includes(String(profile.ownership||""))||!["waiter","kitchen","cashier","manager","admin","owner","all"].includes(String(profile.role||"all")))return fail("Each device profile needs a name, valid ownership type and staff role.");
    }
    const preferences=data.rolePreferences&&typeof data.rolePreferences==="object"&&!Array.isArray(data.rolePreferences)?data.rolePreferences:{};
    const result=await query("INSERT INTO restora_device_policies (restaurant_id,access_mode,allow_personal_devices,allow_shared_devices,require_pin_on_shared,nfc_enabled,idle_lock_minutes,session_timeout_minutes,device_profiles,role_preferences,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,now()) ON CONFLICT (restaurant_id) DO UPDATE SET access_mode=EXCLUDED.access_mode,allow_personal_devices=EXCLUDED.allow_personal_devices,allow_shared_devices=EXCLUDED.allow_shared_devices,require_pin_on_shared=EXCLUDED.require_pin_on_shared,nfc_enabled=EXCLUDED.nfc_enabled,idle_lock_minutes=EXCLUDED.idle_lock_minutes,session_timeout_minutes=EXCLUDED.session_timeout_minutes,device_profiles=EXCLUDED.device_profiles,role_preferences=EXCLUDED.role_preferences,updated_at=now() RETURNING *",[auth.restaurantId,accessMode,data.allowPersonalDevices===true,data.allowSharedDevices!==false,data.requirePinOnShared!==false,data.nfcEnabled===true,idle,timeout,JSON.stringify(profiles),JSON.stringify(preferences)]);
    await audit(auth,"device_policy_updated","restaurant",auth.restaurantId,{accessMode,deviceProfileCount:profiles.length,nfcEnabled:data.nfcEnabled===true});
    return json({ok:true,policy:result.rows[0]});
  }
  if (endpoint === "settings") {
    if (!allowed(auth,["owner","admin","manager"])) return fail("Not allowed.",403);
    const name=String(data.name||"").trim();
    const businessType=String(data.businessType||"");
    const prepMode=String(data.prepMode||"made_to_order");
    const kitchenOutput=String(data.kitchenOutput||"screen");
    const currency=String(data.currency||"");
    const taxRate=Number(data.taxRate);
    const serviceRate=Number(data.serviceRate);
    const lowStockThreshold=Number(data.lowStockThreshold);
    if(!name)return fail("Business name cannot be empty.");
    if(!["restaurant","pharmacy","retail","supermarket","other"].includes(businessType))return fail("Choose a valid business type.");
    if(!["made_to_order","pre_prepared"].includes(prepMode))return fail("Choose a valid food preparation workflow.");
    if(!["screen","printer"].includes(kitchenOutput))return fail("Choose a valid kitchen output.");
    if(!["NGN","USD","GBP","EUR"].includes(currency))return fail("Choose a supported currency.");
    if(auth.role!=="owner"){
      const currentSettings=await query("SELECT business_type,has_tables,prep_mode,kitchen_output,currency,tax_rate,service_rate FROM restora_restaurants WHERE id=$1",[auth.restaurantId]);
      const current=currentSettings.rows[0];
      if(businessType!==current.business_type||currency!==current.currency||Number(taxRate)!==Number(current.tax_rate)||Number(serviceRate)!==Number(current.service_rate)||(businessType==="restaurant"&&data.hasTables!==current.has_tables)||prepMode!==current.prep_mode||kitchenOutput!==current.kitchen_output)return fail("Only the Director can change business type, currency, tax or service charge, and table-service configuration.",403);
    }
    if(currency!==String((await query("SELECT currency FROM restora_restaurants WHERE id=$1",[auth.restaurantId])).rows[0]?.currency||currency)){
      const payments=await query("SELECT id FROM restora_payments WHERE restaurant_id=$1 LIMIT 1",[auth.restaurantId]);
      if(payments.rowCount)return fail("Currency cannot be changed after payments have been recorded. This protects historical sales and receipts.",409);
    }
    if(!Number.isFinite(taxRate)||taxRate<0||taxRate>100)return fail("Tax rate must be between 0 and 100 percent.");
    if(!Number.isFinite(serviceRate)||serviceRate<0||serviceRate>100)return fail("Service charge must be between 0 and 100 percent.");
    if(!Number.isFinite(lowStockThreshold)||lowStockThreshold<0)return fail("Low-stock threshold must be zero or greater.");
    const hasTables=businessType==="restaurant"&&data.hasTables===true;
    if(businessType!=="restaurant"){
      const kitchenStaff=await query("SELECT id FROM restora_users WHERE restaurant_id=$1 AND role='kitchen' AND active=true LIMIT 1",[auth.restaurantId]);
      if(kitchenStaff.rowCount)return fail("Reassign or disable active kitchen staff before changing this business type.",409);
    }
    if(businessType!=="restaurant"||!hasTables){
      const activeTableOrders=await query("SELECT id FROM restora_orders WHERE restaurant_id=$1 AND table_id IS NOT NULL AND closed_at IS NULL LIMIT 1",[auth.restaurantId]);
      if(activeTableOrders.rowCount)return fail("Finish the open table orders before changing or disabling table service.",409);
    }
    const r=await query("UPDATE restora_restaurants SET name=$2,phone=$3,address=$4,receipt_footer=$5,tax_rate=$6,service_rate=$7,currency=$8,business_type=$9,has_tables=$10,low_stock_threshold=$11,prep_mode=$12,kitchen_output=$13 WHERE id=$1 RETURNING id,name,phone,address,currency,business_type,has_tables,prep_mode,kitchen_output,low_stock_threshold,tax_rate,service_rate,receipt_footer",[auth.restaurantId,name,String(data.phone||""),String(data.address||""),String(data.receiptFooter||"Thank you. Please come again."),taxRate,serviceRate,currency,businessType,hasTables,lowStockThreshold,prepMode,kitchenOutput]);
    await audit(auth,"business_settings_updated","restaurant",auth.restaurantId,{businessType,currency,taxRate,serviceRate,hasTables,lowStockThreshold,prepMode,kitchenOutput});
    return json({ok:true,restaurant:r.rows[0]});
  }
  return fail("Endpoint not found.",404);
}

async function patchHandler(request: NextRequest, path: string[]) {
  const auth=await requireAuth(request);
  const data=await body(request);
  if (path[0]==="items" && path[1]) {
    if (!allowed(auth,["owner","admin","manager","kitchen","waiter"])) return fail("Not allowed.",403);
    const status=String(data.status||"");
    if (!["pending","cooking","ready","served"].includes(status)) return fail("Invalid kitchen status.");
    const currentItem=await query("SELECT i.id,i.status FROM restora_order_items i JOIN restora_orders o ON o.id=i.order_id WHERE i.id=$1 AND o.restaurant_id=$2 AND o.closed_at IS NULL",[path[1],auth.restaurantId]);
    if(!currentItem.rowCount)return fail("Order item not found.",404);
    const previousStatus=String(currentItem.rows[0].status);
    if(auth.role==="kitchen"&&!(previousStatus==="pending"&&status==="cooking")&&!(previousStatus==="cooking"&&status==="ready"))return fail("Kitchen staff can only move an item from New to Cooking, then Cooking to Ready.",403);
    if(auth.role==="waiter"){const workflow=await query("SELECT kitchen_output FROM restora_restaurants WHERE id=$1",[auth.restaurantId]);const printerReady=workflow.rows[0]?.kitchen_output==="printer"&&previousStatus==="pending"&&status==="ready";const serving=previousStatus==="ready"&&status==="served";if(!printerReady&&!serving)return fail("Waiters can mark printed items ready after plating, or mark ready items as served.",403);}
    const r=await query("UPDATE restora_order_items SET status=$2 WHERE id=$1 RETURNING id,status",[path[1],status]);
    await audit(auth,"item_status_changed","order_item",path[1],{status});
    return json({ok:true,item:r.rows[0]});
  }
  if (path[0]==="staff" && path[1] && path[2]==="nfc") {
    if(!allowed(auth,["owner","admin","manager"]))return fail("Not allowed.",403);
    const target=await query("SELECT role FROM restora_users WHERE id=$1 AND restaurant_id=$2",[path[1],auth.restaurantId]);
    if(!target.rowCount||target.rows[0].role==="owner")return fail("Staff account not found.",404);
    if(["admin","manager"].includes(target.rows[0].role)&&auth.role!=="owner")return fail("Only the Director can revoke cards for Admins and Managers.",403);
    const r=await query("UPDATE restora_nfc_cards SET active=false WHERE user_id=$1 AND restaurant_id=$2 AND active=true RETURNING id",[path[1],auth.restaurantId]);
    await audit(auth,"nfc_card_revoked","user",path[1],{cardsRevoked:r.rowCount});
    return json({ok:true,revoked:r.rowCount});
  }
  if (path[0]==="staff" && path[1]) {
    if (!allowed(auth,["owner","admin","manager"])) return fail("Not allowed.",403);
    const current=await query("SELECT id,role,username FROM restora_users WHERE id=$1 AND restaurant_id=$2",[path[1],auth.restaurantId]);
    if (!current.rowCount) return fail("Staff member not found.",404);
    const existing=current.rows[0];
    if (existing.role==="owner") return fail("The Director account cannot be changed here.",403);
    const nextRole=data.role===undefined?existing.role:String(data.role);
    if (!["admin","manager","waiter","kitchen","cashier"].includes(nextRole)) return fail("Choose a valid staff role.");
    if(nextRole==="kitchen"){const business=await query("SELECT business_type FROM restora_restaurants WHERE id=$1",[auth.restaurantId]);if(business.rows[0]?.business_type!=="restaurant")return fail("Kitchen staff roles are only available for restaurant workspaces.",400);}
    if ((["manager","admin"].includes(nextRole)||["manager","admin"].includes(existing.role)) && auth.role!=="owner") return fail("Only the Director can manage Admin and Manager accounts.",403);
    const active=typeof data.active==="boolean"?data.active:null;
    const name=data.name===undefined?null:String(data.name).trim();
    const username=data.username===undefined?null:String(data.username).trim().toLowerCase();
    if(name!==null&&!name)return fail("Staff name cannot be empty.");
    if(username!==null){
      if(!username)return fail("Username cannot be empty.");
      const duplicate=await query("SELECT id FROM restora_users WHERE lower(username)=lower($1) AND id<>$2 LIMIT 1",[username,path[1]]);
      if(duplicate.rowCount)return fail("That username is already in use.",409);
    }
    const pin= data.pin===undefined ? null : String(data.pin);
    if (pin!==null && !/^\d{4,6}$/.test(pin)) return fail("PIN must contain 4 to 6 digits.");
    const pinHash=pin===null?null:await hashSecret(pin);
    const r=await query("UPDATE restora_users SET name=COALESCE($3,name),username=COALESCE($4,username),role=$5,active=COALESCE($6,active),pin_hash=COALESCE($7,pin_hash) WHERE id=$1 AND restaurant_id=$2 RETURNING id,name,username,role,active",[path[1],auth.restaurantId,name,username,nextRole,active,pinHash]);
    await audit(auth,"staff_permissions_updated","user",path[1],{role:nextRole,active});
    return json({ok:true,user:r.rows[0]});
  }
  if (path[0]==="products" && path[1]) {
    if (!allowed(auth,["owner","admin","manager"])) return fail("Not allowed.",403);
    const current=await query("SELECT p.id,p.stock_qty,p.track_stock,COALESCE((SELECT sum(i.qty) FROM restora_order_items i JOIN restora_orders o ON o.id=i.order_id WHERE i.product_id=p.id AND o.restaurant_id=$2 AND o.closed_at IS NULL AND i.paid=false),0) AS reserved_qty FROM restora_products p WHERE p.id=$1 AND p.restaurant_id=$2",[path[1],auth.restaurantId]);
    if (!current.rowCount) return fail("Product not found.",404);
    const name=data.name===undefined?null:String(data.name).trim();
    if (name!==null&&!name) return fail("Product name cannot be empty.");
    const sku=data.sku===undefined?null:String(data.sku).trim();
    if(sku){const duplicate=await query("SELECT id FROM restora_products WHERE restaurant_id=$1 AND lower(sku)=lower($2) AND id<>$3 LIMIT 1",[auth.restaurantId,sku,path[1]]);if(duplicate.rowCount)return fail("That SKU or barcode is already in use.",409);}
    const price=data.price===undefined?null:Number(data.price);
    if (price!==null&&(!Number.isFinite(price)||price<0)) return fail("Enter a valid non-negative price.");
    const categoryId=data.categoryId===undefined?undefined:(data.categoryId?String(data.categoryId):null);
    if (categoryId) {
      const category=await query("SELECT id FROM restora_categories WHERE id=$1 AND restaurant_id=$2 AND active=true",[categoryId,auth.restaurantId]);
      if (!category.rowCount) return fail("Choose a category from this business.");
    }
    const stockQty=data.stockQty===undefined?null:Number(data.stockQty);
    if (stockQty!==null&&(!Number.isFinite(stockQty)||stockQty<0)) return fail("Stock quantity must be zero or greater.");
    if(stockQty!==null&&stockQty<Number(current.rows[0].reserved_qty))return fail("Stock cannot be set below the quantity reserved by open orders.",409);
    const trackStock=typeof data.trackStock==="boolean"?data.trackStock:null;
    if(trackStock===false&&Number(current.rows[0].reserved_qty)>0)return fail("Stock tracking cannot be disabled while open orders have reserved quantities for this product.",409);
    const available=typeof data.available==="boolean"?data.available:null;
    const costPrice=data.costPrice===undefined?null:Number(data.costPrice);
    if(costPrice!==null&&(!Number.isFinite(costPrice)||costPrice<0))return fail("Cost price must be zero or greater.");
    const expiresOn=data.expiresOn===undefined?null:(data.expiresOn?String(data.expiresOn):null);
    const batchNumber=data.batchNumber===undefined?null:String(data.batchNumber);
    const r=await transaction(async(client)=>{
      const updated=await client.query("UPDATE restora_products SET name=COALESCE($3,name),category_id=CASE WHEN $4 THEN $5::uuid ELSE category_id END,sku=COALESCE($6,sku),price=COALESCE($7,price),station=COALESCE($8,station),track_stock=COALESCE($9,track_stock),stock_qty=COALESCE($10,stock_qty),available=COALESCE($11,available),cost_price=COALESCE($12,cost_price),batch_number=COALESCE($13,batch_number),expires_on=CASE WHEN $14 THEN $15::date ELSE expires_on END WHERE id=$1 AND restaurant_id=$2 RETURNING *",[path[1],auth.restaurantId,name,categoryId!==undefined,categoryId??null,sku,price,data.station===undefined?null:String(data.station),trackStock,stockQty,available,costPrice,batchNumber,data.expiresOn!==undefined,expiresOn]);
      if(stockQty!==null){
        const liveReservations=await client.query("SELECT COALESCE(sum(i.qty),0) AS reserved FROM restora_order_items i JOIN restora_orders o ON o.id=i.order_id WHERE i.product_id=$1 AND o.restaurant_id=$2 AND o.closed_at IS NULL AND i.paid=false",[path[1],auth.restaurantId]);
        if(stockQty<Number(liveReservations.rows[0].reserved))throw Object.assign(new Error("Stock cannot be set below the quantity reserved by open orders."),{status:409});
      }
      if(stockQty!==null&&Number(stockQty)!==Number(current.rows[0].stock_qty)){
        const difference=Number(stockQty)-Number(current.rows[0].stock_qty);
        await client.query("INSERT INTO restora_stock_movements (restaurant_id,product_id,user_id,movement_type,quantity,reason) VALUES ($1,$2,$3,'adjustment',$4,'Manual stock adjustment')",[auth.restaurantId,path[1],auth.id,difference]);
      }
      return updated;
    });
    await audit(auth,"product_updated","product",path[1],{name,price,stockQty,available,costPrice,expiresOn,batchNumber});
    return json({ok:true,product:r.rows[0]});
  }
  if (path[0]==="categories" && path[1]) {
    if (!allowed(auth,["owner","admin","manager"])) return fail("Not allowed.",403);
    const name=String(data.name||"").trim();
    if(!name)return fail("Category name cannot be empty.");
    const duplicate=await query("SELECT id FROM restora_categories WHERE restaurant_id=$1 AND lower(name)=lower($2) AND id<>$3 AND active=true LIMIT 1",[auth.restaurantId,name,path[1]]);
    if(duplicate.rowCount)return fail("A category with that name already exists.",409);
    const r=await query("UPDATE restora_categories SET name=$3 WHERE id=$1 AND restaurant_id=$2 AND active=true RETURNING *",[path[1],auth.restaurantId,name]);
    if(!r.rowCount)return fail("Category not found.",404);
    await audit(auth,"category_updated","category",path[1],{name});
    return json({ok:true,category:r.rows[0]});
  }
  if (path[0]==="tables" && path[1]) {
    if (!allowed(auth,["owner","admin","manager"])) return fail("Not allowed.",403);
    const label=String(data.label||"").trim();
    if(!label)return fail("Table or station name cannot be empty.");
    const duplicate=await query("SELECT id FROM restora_tables WHERE restaurant_id=$1 AND lower(label)=lower($2) AND id<>$3 AND active=true LIMIT 1",[auth.restaurantId,label,path[1]]);
    if(duplicate.rowCount)return fail("A table with that name already exists.",409);
    const seats=Math.max(1,Math.min(100,Number(data.seats)||4));
    const r=await query("UPDATE restora_tables SET label=$3,section=$4,seats=$5 WHERE id=$1 AND restaurant_id=$2 AND active=true RETURNING *",[path[1],auth.restaurantId,label,String(data.section||"Main floor"),seats]);
    if(!r.rowCount)return fail("Table or station not found.",404);
    await audit(auth,"table_updated","table",path[1],{label,section:data.section,seats});
    return json({ok:true,table:r.rows[0]});
  }
  return fail("Endpoint not found.",404);
}

async function deleteHandler(request: NextRequest,path:string[]) {
  const auth=await requireAuth(request,["owner","admin","manager"]);
  if(path[0]==="products"&&path[1]){
    const r=await query("UPDATE restora_products SET available=false WHERE id=$1 AND restaurant_id=$2 RETURNING id",[path[1],auth.restaurantId]);
    if(!r.rowCount)return fail("Product not found.",404);
    await audit(auth,"product_archived","product",path[1]);
    return json({ok:true});
  }
  if(path[0]==="categories"&&path[1]){
    const r=await query("UPDATE restora_categories SET active=false WHERE id=$1 AND restaurant_id=$2 AND active=true RETURNING id",[path[1],auth.restaurantId]);
    if(!r.rowCount)return fail("Category not found.",404);
    await query("UPDATE restora_products SET category_id=NULL WHERE restaurant_id=$1 AND category_id=$2",[auth.restaurantId,path[1]]);
    await audit(auth,"category_archived","category",path[1]);
    return json({ok:true});
  }
  if(path[0]==="tables"&&path[1]){
    const open=await query("SELECT id FROM restora_orders WHERE restaurant_id=$1 AND table_id=$2 AND closed_at IS NULL LIMIT 1",[auth.restaurantId,path[1]]);
    if(open.rowCount)return fail("This table has an open order. Settle or close that order before removing the table.",409);
    const r=await query("UPDATE restora_tables SET active=false WHERE id=$1 AND restaurant_id=$2 AND active=true RETURNING id",[path[1],auth.restaurantId]);
    if(!r.rowCount)return fail("Table or station not found.",404);
    await audit(auth,"table_archived","table",path[1]);
    return json({ok:true});
  }
  if(path[0]==="staff"&&path[1]){
    const current=await query("SELECT id,role FROM restora_users WHERE id=$1 AND restaurant_id=$2 AND active=true",[path[1],auth.restaurantId]);
    if(!current.rowCount)return fail("Staff account not found.",404);
    if(current.rows[0].role==="owner")return fail("The Director account cannot be removed.",403);
    if(["admin","manager"].includes(current.rows[0].role)&&auth.role!=="owner")return fail("Only the Director can remove Admin or Manager accounts.",403);
    const r=await query("UPDATE restora_users SET active=false WHERE id=$1 AND restaurant_id=$2 RETURNING id",[path[1],auth.restaurantId]);
    await audit(auth,"staff_deactivated","user",path[1]);
    return json({ok:true});
  }
  return fail("Endpoint not found.",404);
}

export async function GET(request: NextRequest, context: { params: Promise<{ path?: string[] }> }) {
  try { await initSchema(); return await getHandler(request,(await context.params).path||[]); }
  catch (error) { const e=error as Error & {status?:number}; return json({error:e.message||"Server error",needsDatabase:(e.message||"").includes("DATABASE_URL")},e.status||503); }
}
export async function POST(request: NextRequest, context: { params: Promise<{ path?: string[] }> }) {
  const crossSite = rejectCrossSiteMutation(request);
  if (crossSite) return crossSite;
  try { await initSchema(); return await postHandler(request,(await context.params).path||[]); }
  catch (error) { const e=error as Error & {status?:number;code?:string}; const duplicate=e.code==="23505"; return json({error:duplicate?"A record with those details already exists.":e.message||"Server error",needsDatabase:(e.message||"").includes("DATABASE_URL")},e.status||(duplicate?409:500)); }
}
export async function PATCH(request: NextRequest, context: { params: Promise<{ path?: string[] }> }) {
  const crossSite = rejectCrossSiteMutation(request);
  if (crossSite) return crossSite;
  try { await initSchema(); return await patchHandler(request,(await context.params).path||[]); }
  catch (error) { const e=error as Error & {status?:number;code?:string}; const duplicate=e.code==="23505"; return json({error:duplicate?"A record with those details already exists.":e.message||"Server error"},e.status||(duplicate?409:500)); }
}
export async function DELETE(request: NextRequest, context: { params: Promise<{ path?: string[] }> }) {
  const crossSite = rejectCrossSiteMutation(request);
  if (crossSite) return crossSite;
  try { await initSchema(); return await deleteHandler(request,(await context.params).path||[]); }
  catch (error) { const e=error as Error & {status?:number}; return json({error:e.message||"Server error"},e.status||500); }
}
