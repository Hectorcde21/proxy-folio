const euro = new Intl.NumberFormat("es-ES", { style:"currency", currency:"EUR", maximumFractionDigits:0 });
const euroExact = new Intl.NumberFormat("es-ES", { style:"currency", currency:"EUR", maximumFractionDigits:2 });

function load(key,fallback){ try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; } }
function positionBrokers(position){
  const list=Array.isArray(position.brokers)?position.brokers:String(position.broker||"").split(",");
  return [...new Set(list.map(item=>String(item||"").trim()).filter(Boolean))];
}
function positionBrokerLabel(position){
  return positionBrokers(position).join(", ");
}
function mergePositionBroker(position,brokerName){
  const clean=String(brokerName||"").trim();
  if(!clean)return;
  const brokers=positionBrokers(position);
  if(!brokers.some(item=>item.toLowerCase()===clean.toLowerCase()))brokers.push(clean);
  position.brokers=brokers;
  position.broker=brokers.join(", ");
}
function normalizePosition(position){
  const symbol=String(position.symbol||"").toUpperCase();
  const name=String(position.name||"");
  let type=position.type||"stocks";
  if(symbol==="BTC"||normalizeHeader(name).includes("bitcoin"))type="crypto";
  if(symbol==="IE00B4L5Y983"||symbol==="IE00B4ND3602")type="etf";
  const normalized={...position,type};
  const isAmper=["ES0109260531","AMP","AMP.MC"].includes(symbol);
  if(isAmper&&!normalized.corporateAction&&Number(position.quantity)>1000&&Number(position.avgCost)>0&&Number(position.avgCost)<1){
    // This legacy import stores Amper shares and cost basis before its 1:25 reverse split.
    normalized.corporateAction="reverse-split";
    normalized.adjustmentFactor=25;
  }
  return normalized;
}
function importedAssetType(symbol,name){
  const normalizedSymbol=String(symbol||"").toUpperCase();
  const normalizedName=normalizeHeader(name);
  if(["BTC","ETH","SOL","ADA","XRP"].includes(normalizedSymbol)||/bitcoin|ethereum|solana/.test(normalizedName))return "crypto";
  if(["IE00B4L5Y983","IE00B4ND3602","VUSA","VWCE","CSPX"].includes(normalizedSymbol)||/etf|ucits|msci|index|fondo|ishares|vanguard|amundi|coremsciworld|physicalgold/.test(normalizedName))return "etf";
  return "stocks";
}
const legacyDemoPositions=[
  {symbol:"AAPL",name:"Apple",quantity:24,avgCost:145,purchaseDate:"2025-03-14"},
  {symbol:"MSFT",name:"Microsoft",quantity:12,avgCost:325,purchaseDate:"2024-09-02"},
  {symbol:"VUSA",name:"Vanguard S&P 500",quantity:38,avgCost:72,purchaseDate:"2023-11-20"},
  {symbol:"BTC",name:"Bitcoin",quantity:.085,avgCost:38000,purchaseDate:"2025-01-10"},
  {symbol:"EURUSD",name:"Euro / Dólar",quantity:1200,avgCost:1.05,purchaseDate:"2026-01-15"}
];
const legacyDemoTransactions=[
  {id:1,date:"2026-11-20",description:"Nómina",category:"Trabajo",type:"income",amount:3200},
  {id:2,date:"2026-11-18",description:"Alquiler",category:"Vivienda",type:"expense",amount:980},
  {id:3,date:"2026-11-15",description:"Compra supermercado",category:"Alimentación",type:"expense",amount:126},
  {id:4,date:"2026-11-12",description:"Transferencia de ahorro",category:"Ahorro",type:"expense",amount:500},
  {id:5,date:"2026-11-08",description:"Freelance",category:"Extra",type:"income",amount:480}
];
function readLegacyState(){
  const cash=Number(localStorage.getItem("financeCopilotCash"));
  const positions=load("financeCopilotPositions",[]);
  const transactions=load("financeCopilotTransactions",[]);
  const tradeEvents=load("financeCopilotTradeEvents",[]);
  const importedRows=load("financeCopilotImportedRows",[]);
  const bankBalances=load("financeCopilotBankBalances",{});
  return {
    cash:Number.isFinite(cash)&&cash>=0?cash:0,
    bankBalances:bankBalances&&typeof bankBalances==="object"&&!Array.isArray(bankBalances)?bankBalances:{},
    positions:Array.isArray(positions)?positions.map(normalizePosition):[],
    transactions:Array.isArray(transactions)?transactions:[],
    tradeEvents:Array.isArray(tradeEvents)?tradeEvents:[],
    importedRows:Array.isArray(importedRows)?importedRows:[]
  };
}
function cleanLegacyState(data){
  const positions=data.positions.filter(position=>!legacyDemoPositions.some(sample=>
    position.symbol===sample.symbol&&position.name===sample.name&&Number(position.quantity)===sample.quantity&&
    Number(position.avgCost)===sample.avgCost&&position.purchaseDate===sample.purchaseDate
  ));
  const transactions=data.transactions.filter(transaction=>!legacyDemoTransactions.some(sample=>
    ["id","date","description","category","type","amount"].every(key=>transaction[key]===sample[key])
  ));
  return {...data,positions,transactions};
}
function hasLegacyBrowserState(){
  return ["financeCopilotPositions","financeCopilotTransactions","financeCopilotTradeEvents","financeCopilotCash","financeCopilotImportedRows","financeCopilotBankBalances"].some(key=>localStorage.getItem(key)!==null);
}
const state = {cash:0,bankBalances:{},budgets:{},positions:[],transactions:[],tradeEvents:[],importedRows:[]};
let currentUser=null;
let csrfToken="";
let persistenceQueue=Promise.resolve();
let editingPositionIndex=null;
let editingTransactionIndex=null;
const chartRanges=[
  {key:"5y",label:"5A",title:"5 años",days:1825},
  {key:"1y",label:"1A",title:"1 año",days:365},
  {key:"5m",label:"5M",title:"5 meses",days:153},
  {key:"1m",label:"1M",title:"1 mes",days:31},
  {key:"1w",label:"1S",title:"1 semana",days:7},
  {key:"1d",label:"1D",title:"1 día",days:1}
];
const chartState={wealth:"1y",portfolio:"1y",return:"1y",detail:"1m"};
let activeDetailPosition=null;
let dailyResultMode=false;
let cashflowMonthOffset=0;
let selectedTransactionCategories=null;
const portfolioSort={key:null,dir:"desc"};
const quoteSeriesCache={};
const chartTooltipBound=new WeakSet();
let sharedChartTooltip=null;
let historicalCache={};
let privacyMode=localStorage.getItem("financeCopilotPrivacy")==="true";
let darkMode=localStorage.getItem("financeCopilotTheme")==="dark";
document.documentElement.dataset.theme=darkMode?"dark":"light";
const tickerAliases={
  BTC:"BTC",
  AAPL:"AAPL",
  MSFT:"MSFT",
  VUSA:"VUSA",
  IE00B4L5Y983:"EUNL",
  IE00B4ND3602:"PPFB",
  KYG017191142:"BABA",
  US4581401001:"INTC",
  ES0109260531:"AMP",
  ES0126962069:"NXT",
  EURUSD:"EUR/USD"
};
function friendlyTicker(p){
  return tickerAliases[p.symbol]||p.symbol.replace(/[^A-Z0-9]/gi,"").slice(0,6)||p.name.slice(0,6).toUpperCase();
}
function logoKind(p){
  return p.type==="crypto"?"crypto":p.type==="etf"?"etf":"stocks";
}
function quoteStatusLabel(position){
  if(Number.isFinite(Number(position.manualPrice))&&Number(position.manualPrice)>0)return "Precio manual";
  if(position.quoteStatus==="live"){
    const checked=position.quoteCheckedAt?new Date(position.quoteCheckedAt):null;
    return checked&&!Number.isNaN(checked.getTime())?`Consulta ${checked.toLocaleTimeString("es-ES",{hour:"2-digit",minute:"2-digit"})}`:"Consultada";
  }
  if(position.quoteStatus==="unavailable")return "Sin cotización";
  return "Pendiente de consulta";
}
function quoteStatusTitle(position){
  if(position.quoteStatus==="live"){
    const marketTime=position.quoteUpdatedAt?new Date(position.quoteUpdatedAt):null;
    const checkedTime=position.quoteCheckedAt?new Date(position.quoteCheckedAt):null;
    const market=marketTime&&!Number.isNaN(marketTime.getTime())?marketTime.toLocaleString("es-ES"):"No informado por el proveedor";
    const checked=checkedTime&&!Number.isNaN(checkedTime.getTime())?checkedTime.toLocaleString("es-ES"):"";
    return `Dato de mercado: ${market}${checked?` · Consultado: ${checked}`:""}`;
  }
  return position.quoteError||quoteStatusLabel(position);
}

function persistenceSnapshot(){
  return {cash:state.cash,bankBalances:state.bankBalances,budgets:state.budgets,positions:state.positions,transactions:state.transactions,tradeEvents:state.tradeEvents,importedRows:state.importedRows};
}
function userStorageKey(key){
  return currentUser?`financeCopilotUser:${currentUser.id}:${key}`:`financeCopilot:${key}`;
}
async function readApiJson(response){
  const contentType=response.headers.get("Content-Type")||"";
  if(!contentType.toLowerCase().includes("application/json")){
    throw new Error("No se está ejecutando el servidor de Finance Copilot. Inícialo con «python server.py» desde la carpeta del proyecto; no uses Live Server.");
  }
  try{
    return await response.json();
  }catch{
    throw new Error("El servidor devolvió una respuesta JSON no válida.");
  }
}
function setStorageStatus(message,isError=false){
  const status=document.getElementById("storageStatus");
  if(!status)return;
  status.textContent=message;
  status.classList.toggle("error",isError);
  status.title=isError?"Los cambios permanecen en el navegador, pero no se han guardado en la base de datos.":message;
}
function stateFromDatabase(data){
  if(!data||typeof data!=="object"||!Number.isFinite(Number(data.cash))||Number(data.cash)<0||
    !Array.isArray(data.positions)||!Array.isArray(data.transactions)||!Array.isArray(data.tradeEvents)){
    throw new Error("La base de datos contiene un estado con formato no válido.");
  }
  const hasLegacyTradeRepublic=data.transactions.some(t=>t.source==="trade-republic");
  const positions=data.positions.map(raw=>{
    const pos=normalizePosition(raw);
    if(!positionBrokers(pos).length&&hasLegacyTradeRepublic&&data.tradeEvents.some(e=>String(e.symbol||"").toUpperCase()===pos.symbol.toUpperCase())){
      mergePositionBroker(pos,"Trade Republic");
    }
    return pos;
  });
  return {
    cash:Number(data.cash),
    bankBalances:data.bankBalances&&typeof data.bankBalances==="object"&&!Array.isArray(data.bankBalances)?data.bankBalances:{},
    budgets:data.budgets&&typeof data.budgets==="object"&&!Array.isArray(data.budgets)?data.budgets:{},
    positions,
    transactions:data.transactions,
    tradeEvents:data.tradeEvents,
    importedRows:Array.isArray(data.importedRows)?data.importedRows:[]
  };
}
function save(){
  const payload=JSON.stringify(persistenceSnapshot());
  persistenceQueue=persistenceQueue.catch(()=>{}).then(async()=>{
    const response=await fetch("/api/state",{method:"PUT",credentials:"same-origin",headers:{"Content-Type":"application/json","X-CSRF-Token":csrfToken},body:payload});
    const result=await readApiJson(response);
    if(!response.ok){
      if(response.status===401)lockApplication(result.error||"La sesión ha caducado. Inicia sesión de nuevo.");
      throw new Error(result.error||"No se pudo guardar la cartera.");
    }
    setStorageStatus("Guardado en este equipo");
    return true;
  }).catch(error=>{
    setStorageStatus("Error al guardar",true);
    console.error("No se pudo persistir la cartera en SQLite.",error);
    return false;
  });
  return persistenceQueue;
}
function clearLegacyBrowserState(){
  ["financeCopilotCash","financeCopilotPositions","financeCopilotTransactions","financeCopilotTradeEvents","financeCopilotImportedRows","financeCopilotBankBalances","financeCopilotHistoricalCache","financeCopilotHistoricalLastRun"].forEach(key=>localStorage.removeItem(key));
}
async function initializePersistence(auth){
  setStorageStatus("Conectando con la base de datos");
  const response=await fetch("/api/state",{credentials:"same-origin"});
  const result=await readApiJson(response);
  if(!response.ok)throw new Error(result.error||"No se pudo leer la base de datos.");
  if(result.state){
    const restoredState=stateFromDatabase(result.state);
    const needsNormalization=JSON.stringify(restoredState)!==JSON.stringify(result.state);
    Object.assign(state,restoredState);
    clearLegacyBrowserState();
    setStorageStatus("Datos cargados de tu espacio");
    if(needsNormalization&&await save())setStorageStatus("Ajustes de activos guardados");
  }else if(auth.canImportLegacy&&hasLegacyBrowserState()){
    Object.assign(state,cleanLegacyState(readLegacyState()));
    if(await save()){
      clearLegacyBrowserState();
      setStorageStatus("Datos anteriores recuperados");
    }else{
      throw new Error("No se pudo guardar la cartera anterior. Tus datos locales se han conservado.");
    }
  }else{
    clearLegacyBrowserState();
    Object.assign(state,{cash:0,bankBalances:{},budgets:{},positions:[],transactions:[],tradeEvents:[],importedRows:[]});
  agentChatHistory.length=0;
    setStorageStatus("Tu cartera está lista");
  }
  render();
  await refreshQuotes();
  await refreshHistoricalOncePerDay();
}
function effectiveQuantity(p){
  const factor=Math.max(1,Number(p.adjustmentFactor)||1);
  if(p.corporateAction==="reverse-split")return p.quantity/factor;
  if(p.corporateAction==="split")return p.quantity*factor;
  return p.quantity;
}
function effectiveAvgCost(p){
  const factor=Math.max(1,Number(p.adjustmentFactor)||1);
  if(p.corporateAction==="reverse-split")return p.avgCost*factor;
  if(p.corporateAction==="split")return p.avgCost/factor;
  return p.avgCost;
}
function value(p){ return effectiveQuantity(p)*p.price; }
function cost(p){ return effectiveQuantity(p)*effectiveAvgCost(p); }
function pct(a,b){ return b ? ((a-b)/b)*100 : 0; }
function formatPct(n){ return `${n>=0?"+":""}${n.toFixed(2).replace(".",",")} %`; }
function formatPurchaseDate(date){
  if(!date)return "Sin fecha";
  const parsed=new Date(date+"T00:00");
  return Number.isNaN(parsed.getTime())?"Sin fecha":parsed.toLocaleDateString("es-ES",{day:"2-digit",month:"short",year:"numeric"});
}
function greeting(){
  const hour=new Date().getHours();
  if(hour>=20)return "Buenas noches";
  if(hour>=12)return "Buenas tardes";
  return "Buenos días";
}

function renderSummary(){
  const invested=state.positions.reduce((s,p)=>s+value(p),0);
  const investedCost=state.positions.reduce((s,p)=>s+cost(p),0);
  const pnl=invested-investedCost;
  const brokerCash=tradeRepublicCashBalance();
  const bankCash=bankCashBalance();
  const liquidity=state.cash+bankCash+brokerCash;
  const net=invested+liquidity;
  document.getElementById("netWorth").textContent=euro.format(net);
  document.getElementById("netWorthCaption").textContent=`Inversiones ${euroExact.format(invested)} + liquidez ${euroExact.format(liquidity)}`;
  document.getElementById("investedValue").textContent=euro.format(invested);
  document.getElementById("cashValue").textContent=euroExact.format(liquidity);
  document.getElementById("manualCashLabel").textContent=`Manual ${euroExact.format(state.cash)}`;
  const bankBalanceDates=[...new Set(Object.values(state.bankBalances||{})
    .map(account=>account.date)
    .filter(date=>/^\d{4}-\d{2}-\d{2}$/.test(String(date||""))))]
    .sort()
    .map(date=>new Date(`${date}T00:00`).toLocaleDateString("es-ES"));
  const bankDatesLabel=bankBalanceDates.length?` · saldos ${bankBalanceDates.join(" y ")}`:"";
  document.getElementById("bankCashLabel").textContent=`Bancos importados ${euroExact.format(bankCash)}${bankDatesLabel}`;
  const brokerCashLabel=document.getElementById("tradeRepublicCashLabel");
  brokerCashLabel.textContent=`Brókers est. ${euroExact.format(brokerCash)}`;
  const negativeCashWarning=negativeBrokerCashWarning();
  brokerCashLabel.title=negativeCashWarning||"Estimación basada en movimientos importados de tus brókers";
  document.getElementById("returnValue").textContent=euro.format(pnl);
  document.getElementById("returnChange").textContent=formatPct(pct(invested,investedCost));
  document.getElementById("returnChange").className=pnl>=0?"green":"negative";
  document.getElementById("allocationTotal").textContent=euro.format(net);
  document.getElementById("agentReturn").textContent=formatPct(pct(invested,investedCost));
}

function renderPositions(){
  const resultModeToggle=document.getElementById("resultModeToggle");
  if(resultModeToggle){
    resultModeToggle.textContent=dailyResultMode?"Rendimiento diario (%)":"Resultado · total (€)";
    resultModeToggle.setAttribute("aria-pressed",String(dailyResultMode));
    resultModeToggle.title=dailyResultMode?"Mostrar resultado acumulado":"Mostrar rendimiento diario";
  }
  const top=state.positions.map((p,index)=>({p,index})).sort((a,b)=>value(b.p)-value(a.p)).slice(0,4);
  document.getElementById("topPositions").innerHTML=top.length?top.map(({p,index})=>{
    const pnl=pct(value(p),cost(p));
    const broker=positionBrokerLabel(p);
    return `<tr class="asset-row" data-open-asset="${index}" tabindex="0" aria-label="Ver detalle de ${escapeHtml(p.name)}"><td><div class="asset-cell"><span class="asset-logo" data-kind="${logoKind(p)}">${friendlyTicker(p)}</span><span class="asset-name"><strong>${escapeHtml(p.name)}</strong><small>${friendlyTicker(p)}${broker?` · ${escapeHtml(broker)}`:""}</small></span></div></td><td data-sensitive>${euroExact.format(p.price)}<small class="quote-meta ${p.quoteStatus==="unavailable"?"quote-error":""}" title="${escapeHtml(quoteStatusTitle(p))}">${quoteStatusLabel(p)}</small></td><td data-sensitive>${euro.format(value(p))}</td><td class="${pnl>=0?"positive":"negative"}">${formatPct(pnl)}</td></tr>`;
  }).join(""):`<tr><td colspan="4" class="empty-state">Aún no hay activos. Importa tu CSV o añade una posición.</td></tr>`;
  const positionQuery=(document.getElementById("positionSearch")?.value||"").trim().toLowerCase();
  const totalInvested=state.positions.reduce((sum,pos)=>sum+value(pos),0);
  const passiveIncome=state.transactions
    .filter(t=>t.type==="income"&&["dividend","dividendo","interest","intereses"].includes(normalizeHeader(t.category)))
    .reduce((sum,t)=>sum+Number(t.amount||0),0);
  const visiblePositions=state.positions.map((p,index)=>({p,index})).filter(({p})=>!positionQuery||`${p.symbol} ${p.name} ${p.type} ${positionBrokerLabel(p)}`.toLowerCase().includes(positionQuery));
  if(portfolioSort.key){
    const factor=portfolioSort.dir==="asc"?1:-1;
    visiblePositions.sort(({p:a},{p:b})=>{
      switch(portfolioSort.key){
        case "name":return factor*String(a.name||"").localeCompare(String(b.name||""),"es");
        case "broker":return factor*positionBrokerLabel(a).localeCompare(positionBrokerLabel(b),"es");
        case "quantity":return factor*(effectiveQuantity(a)-effectiveQuantity(b));
        case "purchaseDate":return factor*String(a.purchaseDate||"").localeCompare(String(b.purchaseDate||""));
        case "avgCost":return factor*(effectiveAvgCost(a)-effectiveAvgCost(b));
        case "price":return factor*(Number(a.price||0)-Number(b.price||0));
        case "value":return factor*(value(a)-value(b));
        case "result":{
          const ra=dailyResultMode?Number(a.change||0):(value(a)-cost(a));
          const rb=dailyResultMode?Number(b.change||0):(value(b)-cost(b));
          return factor*(ra-rb);
        }
        default:return 0;
      }
    });
  }
  document.querySelectorAll("[data-sort-col]").forEach(button=>{
    const key=button.dataset.sortCol;
    const isActive=portfolioSort.key===key;
    button.classList.toggle("active",isActive);
    if(button.classList.contains("sort-icon-only")){
      button.textContent=isActive?(portfolioSort.dir==="asc"?"↑":"↓"):"↕";
    }else{
      const base=button.dataset.baseLabel||(button.dataset.baseLabel=button.textContent.replace(/\s*[↑↓]$/,""));
      button.textContent=isActive?`${base} ${portfolioSort.dir==="asc"?"↑":"↓"}`:base;
    }
  });
  document.getElementById("portfolioTable").innerHTML=visiblePositions.length?visiblePositions.map(({p,index:i})=>{
    const pnl=pct(value(p),cost(p));
    const broker=positionBrokerLabel(p);
    const weightPct=totalInvested?(value(p)/totalInvested*100).toFixed(1).replace(".",","):"0,0";
    const action=p.corporateAction?`<small class="corporate-warning">⚠ ${escapeHtml(p.corporateAction==="reverse-split"?"Contra split":p.corporateAction==="split"?"Split":p.corporateAction==="capital-increase"?"Ampliación":"Dividendo")} · factor ${p.adjustmentFactor||1}</small>`:"";
    const hasDailyReturn=!p.manualPrice&&p.quoteStatus==="live"&&Number.isFinite(Number(p.change));
    const resultClass=dailyResultMode?(hasDailyReturn?(Number(p.change)>=0?"positive":"negative"):""):(pnl>=0?"positive":"negative");
    const resultContent=dailyResultMode
      ?`${hasDailyReturn?formatPct(Number(p.change)):"—"}<small>${hasDailyReturn?"Rendimiento diario":"Sin cotización diaria"}</small>`
      :`<span data-sensitive>${euro.format(value(p)-cost(p))}</span> (${formatPct(pnl)})<small>Desde la compra</small>`;
    const resultTitle=dailyResultMode?"Mostrar resultado acumulado":"Mostrar rendimiento diario";
    return `<tr class="asset-row" data-open-asset="${i}" tabindex="0" aria-label="Ver detalle de ${escapeHtml(p.name)}"><td><div class="asset-cell"><span class="asset-logo" data-kind="${logoKind(p)}">${friendlyTicker(p)}</span><span class="asset-name"><strong>${escapeHtml(p.name)}</strong><small>${friendlyTicker(p)} · ${escapeHtml(p.type)}</small>${action}</span></div></td><td>${broker?`<span class="tag">${escapeHtml(broker)}</span>`:`<span class="quote-meta">Sin asignar</span>`}</td><td>${effectiveQuantity(p).toLocaleString("es-ES",{maximumFractionDigits:6})}</td><td>${formatPurchaseDate(p.purchaseDate)}</td><td data-sensitive>${euroExact.format(effectiveAvgCost(p))}</td><td data-sensitive>${euroExact.format(p.price)}<small class="quote-meta ${p.quoteStatus==="unavailable"?"quote-error":""}" title="${escapeHtml(quoteStatusTitle(p))}">${quoteStatusLabel(p)}</small></td><td data-sensitive><strong>${euro.format(value(p))}</strong><small class="quote-meta">${weightPct} % de cartera</small></td><td class="${resultClass}"><button type="button" class="result-cell-toggle" data-toggle-result-mode title="${resultTitle}" aria-label="${resultTitle}">${resultContent}</button></td><td><div class="row-actions"><button class="edit-button" data-edit-position="${i}" title="Editar">Editar</button><button class="delete-button" data-delete-position="${i}" title="Eliminar">×</button></div></td></tr>`;
  }).join(""):`<tr><td colspan="9" class="empty-state">${state.positions.length?"No hay activos que coincidan con la búsqueda.":"Aún no hay posiciones guardadas. Importa el CSV de tu bróker."}</td></tr>`;
  const countBase=positionQuery?`${visiblePositions.length} de ${state.positions.length} posiciones`:`${state.positions.length} posiciones`;
  document.getElementById("portfolioCount").textContent=passiveIncome>0?`${countBase} · Dividendos/intereses: ${euroExact.format(passiveIncome)}`:countBase;
}

function renderCashflow(){
  const selectedPeriod=document.getElementById("transactionPeriod")?.value||"all";
  const selectedType=document.getElementById("transactionType")?.value||"personal";
  const categories=transactionCategories();
  if(selectedTransactionCategories!==null){
    selectedTransactionCategories=new Set([...selectedTransactionCategories].filter(category=>categories.includes(category)));
  }
  const categoryCheckboxes=document.getElementById("transactionCategoryCheckboxes");
  categoryCheckboxes.innerHTML=categories.length?categories.map((category,index)=>
    `<label><input type="checkbox" value="${index}" data-category-index ${selectedTransactionCategories===null||selectedTransactionCategories.has(category)?"checked":""}><span>${escapeHtml(category)}</span></label>`
  ).join(""):`<span class="category-filter-empty">No hay categorías</span>`;
  document.getElementById("transactionCategorySummary").textContent=selectedTransactionCategories===null
    ?"Categorías (todas)"
    :`Categorías (${selectedTransactionCategories.size})`;
  const periodLabels={all:"Todo el historial",month:"Este mes",quarter:"Últimos 3 meses",year:"Este año"};
  const today=new Date();
  const dateKey=date=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
  const todayKey=dateKey(today);
  const periodStart=selectedPeriod==="month"
    ?dateKey(new Date(today.getFullYear(),today.getMonth(),1))
    :selectedPeriod==="quarter"
      ?dateKey(new Date(today.getFullYear(),today.getMonth()-2,1))
      :selectedPeriod==="year"
        ?dateKey(new Date(today.getFullYear(),0,1))
        :"";
  const periodTransactions=state.transactions.filter(transaction=>
    (!periodStart||transaction.date>=periodStart)&&transaction.date<=todayKey
  );
  const {income,expense,net:saving}=personalCashflowTotals(periodTransactions);
  const {income:allIncome,expense:allExpense,net:allNet}=personalCashflowTotals();
  document.getElementById("incomeTotal").textContent=euroExact.format(income);
  document.getElementById("expenseTotal").textContent=euroExact.format(expense);
  document.getElementById("savingsTotal").textContent=euroExact.format(saving);
  document.getElementById("savingsLabel").textContent=selectedPeriod==="all"?"Balance neto histórico":"Ahorro neto del periodo";
  document.getElementById("agentSavings").textContent=allIncome&&allExpense>0?`${((allIncome-allExpense)/allIncome*100).toFixed(1).replace(".",",")} %`:allIncome?"Faltan gastos":"Sin datos";
  const currentNetWorth=state.positions.reduce((sum,position)=>sum+value(position),0)+availableLiquidity();
  const openPositionReturn=state.positions.reduce((sum,position)=>sum+value(position)-cost(position),0);
  const reconciliationDifference=currentNetWorth-allNet-openPositionReturn;
  document.getElementById("cashflowReconciliation").textContent=
    `Conciliación: balance histórico ${euroExact.format(allNet)} + resultado de posiciones abiertas ${euroExact.format(openPositionReturn)} + diferencia pendiente ${euroExact.format(reconciliationDifference)} = patrimonio actual ${euroExact.format(currentNetWorth)}. La diferencia no se añade como ingreso: esta conciliación no incluye saldos de apertura ni la rentabilidad realizada de operaciones cerradas.`;
  const transactionQuery=(document.getElementById("transactionSearch")?.value||"").trim().toLowerCase();
  const visibleTransactions=state.transactions.map((t,index)=>({t,index})).filter(({t})=>{
    const isPersonal=isPersonalCashflowMovement(t);
    const matchesType=selectedType==="all"
      ?true
      :selectedType==="personal"
        ?isPersonal
        :selectedType==="investment"
          ?!isPersonal
          :isPersonal&&t.type===selectedType;
    return (!periodStart||t.date>=periodStart)&&t.date<=todayKey&&
      matchesType&&
      (selectedTransactionCategories===null||selectedTransactionCategories.has(String(t.category||"").trim()||"Sin categoría"))&&
      (!transactionQuery||`${t.description} ${t.category} ${t.type}`.toLowerCase().includes(transactionQuery));
  }).sort((a,b)=>b.t.date.localeCompare(a.t.date));
  document.getElementById("cashflowPeriodSummary").textContent=`Resumen personal: ${periodLabels[selectedPeriod]} · incluye Bizums y transferencias recibidas; excluye inversión y traspasos internos para evitar duplicados`;
  document.getElementById("transactionCount").textContent=`${visibleTransactions.length} de ${periodTransactions.length} movimientos · ${periodLabels[selectedPeriod]}`;
  document.getElementById("transactionsTable").innerHTML=visibleTransactions.length?visibleTransactions.map(({t,index})=>{
    const isPersonal=isPersonalCashflowMovement(t);
    const typeBadge=isPersonal
      ?`<span class="tag ${t.type}">${t.type==="income"?"Ingreso":"Gasto"}</span>`
      :`<span class="tag">${isBrokerSource(t.source)||normalizeHeader(t.category)==="inversion"?"Inversión":"Traspaso"}</span>`;
    return `<tr><td>${new Date(t.date+"T00:00").toLocaleDateString("es-ES",{day:"2-digit",month:"short",year:"numeric"})}</td><td><strong>${escapeHtml(t.description)}</strong></td><td><button type="button" class="tag category-tag-button" data-quick-category="${index}" title="Cambiar categoría">${escapeHtml(t.category)}</button></td><td>${typeBadge}</td><td data-sensitive class="${t.type==="income"?"positive":""}"><strong>${t.type==="income"?"+":"-"}${euroExact.format(t.amount)}</strong></td><td><div class="row-actions"><button class="edit-button" data-edit-transaction="${index}" title="Editar">Editar</button><button class="delete-button" data-delete-transaction="${index}" title="Eliminar">×</button></div></td></tr>`;
  }).join(""):`<tr><td colspan="6" class="empty-state">No hay movimientos para este periodo o búsqueda.</td></tr>`;
  renderExpenseCategories(periodTransactions,periodLabels[selectedPeriod]);
  renderBudgets();
  const currentMonth=new Date();
  const months=Array.from({length:6},(_,index)=>{
    const date=new Date(currentMonth.getFullYear(),currentMonth.getMonth()-cashflowMonthOffset-(5-index),1);
    const key=`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}`;
    return {key,label:date.toLocaleDateString("es-ES",{month:"short"}),year:date.getFullYear()};
  });
  const firstMonth=months[0];
  const lastMonth=months[months.length-1];
  document.getElementById("cashflowChartRangeLabel").textContent=`${firstMonth.label} ${firstMonth.year} – ${lastMonth.label} ${lastMonth.year}`;
  document.getElementById("cashflowPrevious").disabled=cashflowMonthOffset>=maxCashflowMonthOffset();
  document.getElementById("cashflowNext").disabled=cashflowMonthOffset===0;
  const values=months.map(month=>({
    ...month,
    income:state.transactions.filter(t=>isPersonalCashflowMovement(t)&&t.type==="income"&&t.date?.slice(0,7)===month.key).reduce((sum,t)=>sum+Number(t.amount||0),0),
    expense:state.transactions.filter(t=>isPersonalCashflowMovement(t)&&t.type==="expense"&&t.date?.slice(0,7)===month.key).reduce((sum,t)=>sum+Number(t.amount||0),0)
  }));
  const max=Math.max(0,...values.flatMap(month=>[month.income,month.expense]));
  const magnitude=max?10**Math.floor(Math.log10(max)):1;
  const normalizedMax=max/magnitude;
  const scaleMax=(normalizedMax<=1?1:normalizedMax<=2?2:normalizedMax<=5?5:10)*magnitude;
  document.getElementById("cashBars").classList.toggle("empty",max===0);
  document.getElementById("cashBars").innerHTML=max
    ?`<div class="cash-axis"><span>${euroExact.format(scaleMax)}</span><span>${euroExact.format(scaleMax/2)}</span><span>0 €</span></div>${values.map(month=>{
      const monthMax=Math.max(month.income,month.expense);
      const labels=[month.income?`+${euroExact.format(month.income)}`:"",month.expense?`-${euroExact.format(month.expense)}`:""].filter(Boolean).join(" / ");
      const tooltip=`${month.label} ${month.year}: ingresos ${euroExact.format(month.income)}, gastos ${euroExact.format(month.expense)}`;
      return `<div class="month-bars" title="${tooltip}"><span class="month-value" style="bottom:calc(${monthMax/scaleMax*100}% + 4px)">${labels}</span><div class="bar income" style="height:${month.income/scaleMax*100}%;min-height:${month.income?3:0}px"></div><div class="bar expense" style="height:${month.expense/scaleMax*100}%;min-height:${month.expense?3:0}px"></div><span class="month-label">${month.label}</span></div>`;
    }).join("")}`
    :`<div class="cash-empty">No hay movimientos registrados en este periodo.</div>`;
}

function renderExpenseCategories(periodTransactions,periodLabel){
  const donut=document.getElementById("expenseCategoryDonut");
  const totalEl=document.getElementById("expenseCategoryTotal");
  const legend=document.getElementById("expenseCategoryLegend");
  const subtitle=document.getElementById("expenseCategorySubtitle");
  if(!donut||!totalEl||!legend)return;
  if(subtitle)subtitle.textContent=`Distribución · ${periodLabel}`;
  const expenses=periodTransactions.filter(t=>isPersonalCashflowMovement(t)&&t.type==="expense");
  const totalsByCategory={};
  expenses.forEach(t=>{
    const cat=String(t.category||"").trim()||"Sin categoría";
    totalsByCategory[cat]=(totalsByCategory[cat]||0)+Number(t.amount||0);
  });
  const sorted=Object.entries(totalsByCategory).sort((a,b)=>b[1]-a[1]);
  const total=sorted.reduce((sum,[,v])=>sum+v,0);
  totalEl.textContent=euro.format(total);
  if(!total){
    donut.style.background="#edf2ee";
    legend.innerHTML=`<p class="empty-state">Sin gastos personales en este periodo.</p>`;
    return;
  }
  const top=sorted.slice(0,5);
  const rest=sorted.slice(5).reduce((sum,[,v])=>sum+v,0);
  if(rest>0)top.push(["Otros",rest]);
  const palette=["#1b9a69","#75a9df","#d69a50","#9b8ed9","#e07b7b","#9aa49e"];
  let cursor=0;
  const segments=top.map(([,amount],idx)=>{
    const start=cursor;
    cursor+=amount/total*100;
    return `${palette[idx%palette.length]} ${start}% ${cursor}%`;
  });
  donut.style.background=`conic-gradient(${segments.join(",")})`;
  legend.innerHTML=top.map(([cat,amount],idx)=>
    `<div class="legend-row legend-row-clickable" data-filter-expense-category="${escapeHtml(cat)}" title="Filtrar movimientos por ${escapeHtml(cat)}"><span class="legend-dot" style="background:${palette[idx%palette.length]}"></span><span>${escapeHtml(cat)}</span><strong>${euroExact.format(amount)} (${(amount/total*100).toFixed(0)}%)</strong></div>`
  ).join("");
}

function currentMonthExpenseByCategory(){
  const today=new Date();
  const monthKey=`${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,"0")}`;
  const totals={};
  state.transactions.filter(t=>isPersonalCashflowMovement(t)&&t.type==="expense"&&t.date?.slice(0,7)===monthKey).forEach(t=>{
    const cat=String(t.category||"").trim()||"Sin categoría";
    totals[cat]=(totals[cat]||0)+Number(t.amount||0);
  });
  return totals;
}

function renderBudgets(){
  const container=document.getElementById("budgetsList");
  const summaryEl=document.getElementById("budgetSummaryText");
  if(!container)return;
  const entries=Object.entries(state.budgets||{}).filter(([,limit])=>Number(limit)>0);
  const suggestions=document.getElementById("budgetCategorySuggestions");
  if(suggestions){
    suggestions.innerHTML=transactionCategories().map(cat=>`<option value="${escapeHtml(cat)}"></option>`).join("");
  }
  if(!entries.length){
    if(summaryEl)summaryEl.textContent="Control mensual por categoría";
    container.innerHTML=`<p class="empty-state">Aún no hay presupuestos. Pulsa «＋ Presupuesto» para fijar límites mensuales.</p>`;
    return;
  }
  const spentByCategory=currentMonthExpenseByCategory();
  const spentNormalized={};
  Object.entries(spentByCategory).forEach(([cat,amt])=>{
    const key=normalizeHeader(cat);
    spentNormalized[key]=(spentNormalized[key]||0)+amt;
  });
  let totalLimit=0,totalSpent=0,overCount=0;
  container.innerHTML=entries.map(([category,limit])=>{
    const spent=spentByCategory[category]??spentNormalized[normalizeHeader(category)]??0;
    totalLimit+=Number(limit);
    totalSpent+=spent;
    const ratio=spent/Number(limit);
    const pctVal=Math.min(100,ratio*100);
    const statusClass=ratio>=1?"over":ratio>=0.8?"warn":"";
    if(ratio>=1)overCount++;
    return `<div class="budget-row"><div class="budget-head"><strong>${escapeHtml(category)}</strong><span class="budget-meta"><span data-sensitive>${euroExact.format(spent)} / ${euroExact.format(limit)}</span> (${(ratio*100).toFixed(0)}%)<button type="button" class="edit-button" data-edit-budget="${escapeHtml(category)}" title="Editar presupuesto">Editar</button><button type="button" class="delete-button" data-delete-budget="${escapeHtml(category)}" title="Eliminar presupuesto">×</button></span></div><div class="budget-bar-track"><div class="budget-bar-fill ${statusClass}" style="width:${pctVal}%"></div></div></div>`;
  }).join("");
  if(summaryEl){
    summaryEl.textContent=overCount
      ?`${overCount} categoría(s) superan su límite · ${euroExact.format(totalSpent)} / ${euroExact.format(totalLimit)}`
      :`Este mes: ${euroExact.format(totalSpent)} de ${euroExact.format(totalLimit)}`;
  }
}

function maxCashflowMonthOffset(){
  const now=new Date();
  const currentMonthIndex=now.getFullYear()*12+now.getMonth();
  const earliestMonth=state.transactions
    .filter(isPersonalCashflowMovement)
    .map(transaction=>String(transaction.date||"").slice(0,7))
    .filter(month=>/^\d{4}-\d{2}$/.test(month))
    .sort()[0];
  if(!earliestMonth)return 0;
  const [year,month]=earliestMonth.split("-").map(Number);
  const earliestMonthIndex=year*12+month-1;
  const monthsBeforeCurrentWindow=currentMonthIndex-earliestMonthIndex-5;
  return Math.ceil(Math.max(0,monthsBeforeCurrentWindow)/6)*6;
}

function transactionCategories(){
  return [...new Set(state.transactions.map(transaction=>String(transaction.category||"").trim()||"Sin categoría"))]
    .sort((a,b)=>a.localeCompare(b,"es"));
}

function renderAllocation(){
  const categories={stocks:0,etf:0,crypto:0,cash:0};
  state.positions.forEach(p=>{ categories[p.type]=(categories[p.type]||0)+value(p); });
  categories.cash+=availableLiquidity();
  const labels={stocks:"Acciones",etf:"ETF",crypto:"Cripto",cash:"Liquidez"};
  const colors={stocks:"#1b9a69",etf:"#75a9df",crypto:"#d69a50",cash:"#ced6d1"};
  const total=Object.values(categories).reduce((a,b)=>a+b,0)||1;
  let cursor=0,parts=[];
  Object.entries(categories).forEach(([key,v])=>{ const start=cursor; cursor+=v/total*100; if(v>0) parts.push(`${colors[key]} ${start}% ${cursor}%`); });
  document.getElementById("allocationDonut").style.background=parts.length?`conic-gradient(${parts.join(",")})`:"#edf2ee";
  document.getElementById("allocationLegend").innerHTML=Object.entries(categories).filter(([,v])=>v>0).map(([key,v])=>`<div class="legend-row"><span class="legend-dot" style="background:${colors[key]}"></span><span>${labels[key]}</span><strong>${(v/total*100).toFixed(0)}%</strong></div>`).join("")||`<p class="empty-state">Sin datos registrados</p>`;
  const largest=Object.entries(categories).sort((a,b)=>b[1]-a[1])[0];
  document.getElementById("agentConcentration").textContent=largest?`${labels[largest[0]]} · ${(largest[1]/total*100).toFixed(0)} %`:"Sin datos";
}

function rangeStart(range){
  const days=chartRanges.find(item=>item.key===range)?.days||365;
  return Date.now()-days*86400000;
}

function rangeLabel(range){
  return chartRanges.find(item=>item.key===range)?.title||"1 año";
}

function setRangeControls(){
  document.querySelectorAll("[data-range-group]").forEach(group=>{
    const key=group.dataset.rangeGroup;
    group.innerHTML=chartRanges.map(range=>`<button type="button" class="range-button${chartState[key]===range.key?" active":""}" data-chart-range="${key}" data-range="${range.key}" title="${range.title}" aria-label="${range.title}">${range.label}</button>`).join("");
  });
}

async function loadSeries(position,range){
  const cacheKey=`${position.symbol}:${range}`;
  const cached=quoteSeriesCache[cacheKey];
  if(cached&&Date.now()-cached.savedAt<5*60*1000)return cached.prices;

  if(range==="1d"||range==="1w"){
    const kind=position.type==="crypto"?"crypto":"stock";
    const response=await fetch(`/api/series?kind=${kind}&symbol=${encodeURIComponent(position.symbol)}&range=${range}`);
    if(!response.ok)throw new Error("Cotización histórica no disponible");
    const data=await response.json();
    const prices=Array.isArray(data.prices)?data.prices:[];
    quoteSeriesCache[cacheKey]={prices,savedAt:Date.now()};
    return prices;
  }

  let prices=await fetchHistoricalPosition(position);
  if(!prices?.length){
    const kind=position.type==="crypto"?"crypto":"stock";
    const response=await fetch(`/api/series?kind=${kind}&symbol=${encodeURIComponent(position.symbol)}&range=${range}`);
    if(!response.ok)throw new Error("Histórico no disponible");
    const data=await response.json();
    prices=Array.isArray(data.prices)?data.prices:[];
  }
  const cutoff=rangeStart(range);
  return prices.filter(row=>new Date(row.date).getTime()>=cutoff);
}

function priceFromSeries(prices,timestamp){
  let result=null;
  for(const row of prices){
    if(new Date(row.date).getTime()>timestamp)break;
    result=row.price;
  }
  return result;
}

function quantityAtDate(position,timestamp){
  const events=state.tradeEvents.filter(event=>event.symbol===position.symbol&&event.date);
  if(!events.length){
    return position.purchaseDate&&timestamp<new Date(position.purchaseDate+"T00:00:00").getTime()?0:effectiveQuantity(position);
  }
  const currentRawQuantity=events.reduce((quantity,event)=>quantity+(event.type==="sell"?-1:1)*(Number(event.quantity)||0),0);
  if(currentRawQuantity<=0)return 0;
  const scale=effectiveQuantity(position)/currentRawQuantity;
  const historicalRawQuantity=events.filter(event=>new Date(event.date+"T23:59:59").getTime()<=timestamp).reduce((quantity,event)=>quantity+(event.type==="sell"?-1:1)*(Number(event.quantity)||0),0);
  return Math.max(0,historicalRawQuantity*scale);
}

async function loadPortfolioSeries(range){
  const seriesByPosition=await Promise.all(state.positions.map(async position=>{
    try{return {position,prices:await loadSeries(position,range)};}catch{return {position,prices:[]};}
  }));
  const timestamps=[...new Set(seriesByPosition.flatMap(item=>item.prices.map(row=>new Date(row.date).getTime()).filter(Number.isFinite)))].sort((a,b)=>a-b);
  const cutoff=rangeStart(range);
  const filtered=timestamps.filter(timestamp=>timestamp>=cutoff);
  const intraday=range==="1d"||range==="1w";
  return filtered.map(timestamp=>({
    date:intraday?new Date(timestamp).toISOString():new Date(timestamp).toISOString().slice(0,10),
    price:seriesByPosition.reduce((total,item)=>{
      const historicalPrice=priceFromSeries(item.prices,timestamp);
      if(historicalPrice===null)return total;
      return total+quantityAtDate(item.position,timestamp)*historicalPrice;
    },0)
  })).filter(point=>point.price>0);
}

function getChartTooltip(canvas){
  if(!sharedChartTooltip){
    sharedChartTooltip=document.createElement("div");
    sharedChartTooltip.id="chartTooltip";
    sharedChartTooltip.className="chart-tooltip";
    sharedChartTooltip.hidden=true;
  }
  const host=canvas.closest("dialog")||document.body;
  if(sharedChartTooltip.parentElement!==host)host.appendChild(sharedChartTooltip);
  return sharedChartTooltip;
}

function hideChartTooltip(){
  if(sharedChartTooltip)sharedChartTooltip.hidden=true;
}

function showChartTooltip(event){
  const canvas=event.currentTarget;
  const chart=canvas.chartInteraction;
  if(!chart||!chart.points.length){
    hideChartTooltip();
    return;
  }
  const rect=canvas.getBoundingClientRect();
  const x=event.clientX-rect.left;
  const y=event.clientY-rect.top;
  const plotWidth=rect.width-chart.left-chart.right;
  if(x<chart.left||x>rect.width-chart.right||y<chart.top||y>rect.height-chart.bottom){
    if(chart.hoverIndex!==null)drawSeriesChart(canvas,chart.series,chart.formatValue,chart.tooltipLabel,null,chart.zeroLine);
    hideChartTooltip();
    return;
  }
  const index=Math.max(0,Math.min(chart.points.length-1,Math.round((x-chart.left)/plotWidth*(chart.points.length-1))));
  const selected=chart.points[index];
  const tolerance=Math.max(22,(rect.height-chart.top-chart.bottom)*0.18);
  if(Math.abs(y-selected.y)>tolerance){
    if(chart.hoverIndex!==null)drawSeriesChart(canvas,chart.series,chart.formatValue,chart.tooltipLabel,null,chart.zeroLine);
    hideChartTooltip();
    return;
  }
  if(chart.hoverIndex!==index)drawSeriesChart(canvas,chart.series,chart.formatValue,chart.tooltipLabel,index,chart.zeroLine);
  const point=chart.series[index];
  const date=new Date(point.date);
  const isIntraday=/T\d{2}:\d{2}/.test(String(point.date));
  const dateLabel=isIntraday
    ?date.toLocaleString("es-ES",{dateStyle:"medium",timeStyle:"short"})
    :date.toLocaleDateString("es-ES",{day:"2-digit",month:"short",year:"numeric"});
  const tooltip=getChartTooltip(canvas);
  tooltip.textContent=`${dateLabel} · ${chart.tooltipLabel}: ${chart.formatValue(point.price)}`;
  tooltip.hidden=false;
  tooltip.style.left=`${Math.max(8,Math.min(event.clientX+12,window.innerWidth-tooltip.offsetWidth-8))}px`;
  tooltip.style.top=`${Math.max(8,Math.min(event.clientY-tooltip.offsetHeight-12,window.innerHeight-tooltip.offsetHeight-8))}px`;
}

function clearChartTooltip(event){
  const canvas=event.currentTarget;
  const chart=canvas.chartInteraction;
  if(chart&&chart.hoverIndex!==null)drawSeriesChart(canvas,chart.series,chart.formatValue,chart.tooltipLabel,null,chart.zeroLine);
  hideChartTooltip();
}

function drawSeriesChart(canvas,series,formatValue,tooltipLabel="Cotización",hoverIndex=null,zeroLine=false){
  const rect=canvas.getBoundingClientRect();
  if(!rect.width||!rect.height)return;
  if(hoverIndex===null)hideChartTooltip();
  const dpr=window.devicePixelRatio||1;
  canvas.width=rect.width*dpr;canvas.height=rect.height*dpr;
  const ctx=canvas.getContext("2d");ctx.scale(dpr,dpr);
  const width=rect.width,height=rect.height;
  const left=48,right=8,top=12,bottom=22;
  canvas.chartInteraction={series,formatValue,tooltipLabel,points:[],left,right,top,bottom,hoverIndex,zeroLine};
  if(!chartTooltipBound.has(canvas)){
    canvas.addEventListener("pointermove",showChartTooltip);
    canvas.addEventListener("pointerleave",clearChartTooltip);
    chartTooltipBound.add(canvas);
  }
  ctx.clearRect(0,0,width,height);
  const dark=document.documentElement.dataset.theme==="dark";
  const gridColor=dark?"#33423a":"#edf0ed";
  const mutedColor=dark?"#95a69b":"#9aa49e";
  const labelColor=dark?"#aebcb3":"#8d9892";
  const firstPrice=series[0]?.price,lastPrice=series[series.length-1]?.price;
  const trendUp=!Number.isFinite(firstPrice)||!Number.isFinite(lastPrice)||lastPrice>=firstPrice;
  const lineColor=trendUp?(dark?"#63c992":"#1b9a69"):(dark?"#ee8585":"#c85d5d");
  ctx.strokeStyle=gridColor;ctx.lineWidth=1;
  ctx.fillStyle=mutedColor;ctx.font="9px Segoe UI";
  for(let i=0;i<4;i++){
    const y=top+i*(height-top-bottom)/3;
    ctx.beginPath();ctx.moveTo(left,y);ctx.lineTo(width-right,y);ctx.stroke();
  }
  if(!series.length){
    ctx.fillStyle=labelColor;ctx.textAlign="center";ctx.fillText("Histórico no disponible",width/2,height/2);ctx.textAlign="left";
    return;
  }
  const values=series.map(point=>point.price);
  let min=Math.min(...values),max=Math.max(...values);
  if(min===max){min*=.99;max*=1.01;}
  const span=max-min||1;
  const points=series.map((point,index)=>({
    x:left+index*(width-left-right)/Math.max(series.length-1,1),
    y:height-bottom-(point.price-min)/span*(height-top-bottom)
  }));
  canvas.chartInteraction.points=points;
  ctx.fillStyle=mutedColor;
  [max,(max+min)/2,min].forEach((value,index)=>{
    const y=top+index*(height-top-bottom)/2+3;
    ctx.fillText(formatValue(value),0,y);
  });
  const gradientTint=trendUp?(dark?"99,201,146":"27,154,105"):(dark?"238,133,133":"200,93,93");
  const gradient=ctx.createLinearGradient(0,top,0,height-bottom);
  gradient.addColorStop(0,`rgba(${gradientTint},.18)`);gradient.addColorStop(1,`rgba(${gradientTint},0)`);
  ctx.beginPath();points.forEach((point,index)=>index?ctx.lineTo(point.x,point.y):ctx.moveTo(point.x,point.y));
  ctx.lineTo(points[points.length-1].x,height-bottom);ctx.lineTo(points[0].x,height-bottom);ctx.closePath();ctx.fillStyle=gradient;ctx.fill();
  if(zeroLine&&min<0&&max>0){
    const zeroY=height-bottom-(0-min)/span*(height-top-bottom);
    ctx.save();ctx.strokeStyle=mutedColor;ctx.lineWidth=1;ctx.setLineDash([3,3]);
    ctx.beginPath();ctx.moveTo(left,zeroY);ctx.lineTo(width-right,zeroY);ctx.stroke();ctx.restore();
  }
  ctx.beginPath();points.forEach((point,index)=>index?ctx.lineTo(point.x,point.y):ctx.moveTo(point.x,point.y));
  ctx.strokeStyle=lineColor;ctx.lineWidth=2;ctx.stroke();
  if(Number.isInteger(hoverIndex)&&points[hoverIndex]){
    const point=points[hoverIndex];
    ctx.save();
    ctx.strokeStyle=mutedColor;ctx.lineWidth=1;ctx.setLineDash([3,3]);
    ctx.beginPath();ctx.moveTo(point.x,top);ctx.lineTo(point.x,height-bottom);ctx.stroke();
    ctx.restore();
    ctx.beginPath();ctx.arc(point.x,point.y,4,0,Math.PI*2);
    ctx.fillStyle=dark?"#19221d":"#fff";ctx.fill();ctx.strokeStyle=lineColor;ctx.lineWidth=2;ctx.stroke();
  }
  const labelIndexes=[0,Math.floor((series.length-1)/2),series.length-1];
  ctx.fillStyle=labelColor;ctx.font="8px Segoe UI";
  labelIndexes.forEach(index=>{
    const label=new Date(series[index].date).toLocaleDateString("es-ES",{day:"2-digit",month:"short"});
    ctx.fillText(label,Math.max(left,Math.min(points[index].x-16,width-38)),height-4);
  });
}

async function drawPortfolioChart(canvasId,range,labelId,tooltipLabel){
  const canvas=document.getElementById(canvasId);
  if(!canvas)return;
  const label=document.getElementById(labelId);
  if(label)label.textContent=`${rangeLabel(range)} · cotizaciones históricas`;
  try{
    const series=await loadPortfolioSeries(range);
    drawSeriesChart(canvas,series,value=>euro.format(value),tooltipLabel);
  }catch{
    drawSeriesChart(canvas,[],value=>euro.format(value),tooltipLabel);
  }
}

function drawChart(){
  return drawPortfolioChart("wealthChart",chartState.wealth,"wealthRangeLabel","Patrimonio");
}

function drawPortfolioValueChart(){
  return drawPortfolioChart("portfolioChart",chartState.portfolio,"portfolioRangeLabel","Valor de cartera");
}

async function loadPortfolioReturnSeries(range){
  const series=await loadPortfolioSeries(range);
  const costBasis=state.positions.reduce((sum,position)=>sum+cost(position),0);
  if(!costBasis)return series.map(point=>({...point,price:0}));
  return series.map(point=>({...point,price:(point.price/costBasis-1)*100}));
}

function formatReturnPercent(value){
  return `${value>=0?"+":""}${value.toFixed(1).replace(".",",")} %`;
}

async function drawReturnChart(){
  const canvas=document.getElementById("returnChart");
  if(!canvas)return;
  const label=document.getElementById("returnRangeLabel");
  if(label)label.textContent=`${rangeLabel(chartState.return)} · % sobre el coste`;
  try{
    const series=await loadPortfolioReturnSeries(chartState.return);
    drawSeriesChart(canvas,series,formatReturnPercent,"Rentabilidad",null,true);
  }catch{
    drawSeriesChart(canvas,[],formatReturnPercent,"Rentabilidad",null,true);
  }
}

function drawPortfolioAllocation(){
  const container=document.getElementById("portfolioAllocation");
  if(!container)return;
  const sorted=[...state.positions].sort((a,b)=>value(b)-value(a));
  const liquidity=state.cash+tradeRepublicCashBalance();
  const entries=sorted.slice(0,liquidity>0?4:5).map(position=>({position,amount:value(position),label:friendlyTicker(position)}));
  if(liquidity>0)entries.push({position:null,amount:liquidity,label:"Liquidez"});
  const total=sorted.reduce((sum,p)=>sum+value(p),0)+Math.max(liquidity,0)||1;
  container.innerHTML=entries.length?entries.map((entry,index)=>{
    const percentage=entry.amount/total*100;
    const colors=["#1b9a69","#75a9df","#d69a50","#9b8ed9","#b2bbb6"];
    const rowClass=entry.position?"mini-bar-row asset-row":"mini-bar-row";
    const assetAttributes=entry.position?`data-open-asset="${state.positions.indexOf(entry.position)}" tabindex="0" aria-label="Ver detalle de ${escapeHtml(entry.position.name)}"`:`title="Saldo manual y saldo estimado en brókers"`;
    return `<div class="${rowClass}" ${assetAttributes}><span>${escapeHtml(entry.label)}</span><div class="mini-bar-track"><div class="mini-bar-fill" style="width:${percentage}%;background:${colors[index]}"></div></div><strong>${percentage.toFixed(0)}%</strong></div>`;
  }).join(""):`<p class="empty-state">Añade activos para ver su distribución.</p>`;
}

async function refreshQuotes(){
  const status=document.getElementById("marketStatus"),dot=document.getElementById("marketDot");
  status.textContent="Actualizando cotizaciones…";
  let live=0,manual=0;
  const unavailable=[];
  await Promise.all(state.positions.map(async p=>{
    if(Number.isFinite(Number(p.manualPrice))&&Number(p.manualPrice)>0){
      p.quoteStatus="manual";
      manual++;
      return;
    }
    let kind=p.type==="crypto"?"crypto":p.type==="cash"?"fx":"stock";
    try{
      const response=await fetch(`/api/live?kind=${kind}&symbol=${encodeURIComponent(p.symbol)}`);
      const data=await response.json();
      if(!response.ok)throw new Error(data.error||"Cotización no disponible");
      if(!Number.isFinite(data.price))throw new Error("El proveedor devolvió un precio no válido.");
      const checkedAt=new Date();
      const quoteTimestamp=Number(data.quoteTimestamp);
      p.price=data.price;
      p.change=Number.isFinite(data.change)?data.change:0;
      p.quoteStatus="live";
      p.quoteError="";
      p.quoteUpdatedAt=Number.isFinite(quoteTimestamp)&&quoteTimestamp>0?new Date(quoteTimestamp*1000).toISOString():checkedAt.toISOString();
      p.quoteCheckedAt=checkedAt.toISOString();
      live++;
    }catch(error){
      p.quoteStatus="unavailable";
      p.quoteError=error.message||"Cotización no disponible";
      unavailable.push(friendlyTicker(p));
    }
  }));
  status.textContent=state.positions.length
    ?`Cotizaciones · ${live} consultadas / ${manual} manuales${unavailable.length?` / ${unavailable.length} sin datos`:""}`
    :"Sin activos";
  dot.style.background=live?"#36b779":"#d69a50";
  const label=document.getElementById("quoteUpdated");
  const topLabel=document.getElementById("topQuoteStatus");
  if(live){
    const updated=new Date();
    const time=updated.toLocaleTimeString("es-ES",{hour:"2-digit",minute:"2-digit"});
    if(label)label.textContent=`Consulta ${time}`;
    if(topLabel)topLabel.textContent=`Consultadas ${live} · ${time}`;
    localStorage.setItem("financeCopilotLastQuoteUpdate",updated.toISOString());
  }else{
    if(label)label.textContent="Sin consulta válida";
    if(topLabel)topLabel.textContent=state.positions.length?"Cotizaciones sin verificar":"Sin activos";
  }
  const failureDetails=unavailable.length?`Sin cotización: ${unavailable.join(", ")}`:"";
  status.title=failureDetails;
  if(topLabel)topLabel.title=failureDetails;
  if(live)await save();
  render();
}

async function resolveYahooSymbol(position){
  return position.symbol;
}

async function fetchHistoricalPosition(position){
  const today=new Date().toISOString().slice(0,10);
  const cache=historicalCache[position.symbol];
  if(cache?.date===today&&cache.prices)return cache.prices;

  let prices=null;
  try{
    const kind=position.type==="crypto"?"crypto":"stock";
    const response=await fetch(`/api/history?kind=${kind}&symbol=${encodeURIComponent(position.symbol)}&purchaseDate=${encodeURIComponent(position.purchaseDate||"2024-01-01")}`);
    if(response.ok){
      const data=await response.json();
      prices=Array.isArray(data.prices)?data.prices:null;
    }
  }catch{}

  if(prices?.length){
    historicalCache[position.symbol]={date:today,prices};
    localStorage.setItem(userStorageKey("historicalCache"),JSON.stringify(historicalCache));
  }
  return prices||null;
}

function updateAssetDetailMetrics(position){
  const pnl=value(position)-cost(position);
  const typeNames={stocks:"Acción",etf:"ETF",crypto:"Criptomoneda",cash:"Divisa / efectivo"};
  document.getElementById("detailLogo").textContent=friendlyTicker(position);
  document.getElementById("detailLogo").dataset.kind=logoKind(position);
  document.getElementById("detailName").textContent=position.name;
  const broker=positionBrokerLabel(position);
  document.getElementById("detailTicker").textContent=`${friendlyTicker(position)} · ${typeNames[position.type]||position.type}${broker?` · ${broker}`:""}`;
  document.getElementById("detailPrice").textContent=euroExact.format(position.price);
  const dailyChange=document.getElementById("detailDailyChange");
  dailyChange.textContent=`${formatPct(Number(position.change)||0)} hoy`;
  dailyChange.className=(Number(position.change)||0)>=0?"positive":"negative";
  document.getElementById("detailValue").textContent=euroExact.format(value(position));
  document.getElementById("detailQuantity").textContent=`${effectiveQuantity(position).toLocaleString("es-ES",{maximumFractionDigits:6})} unidades`;
  const returnValue=document.getElementById("detailReturn");
  returnValue.textContent=`${pnl>=0?"+":""}${euroExact.format(pnl)}`;
  returnValue.className=pnl>=0?"positive":"negative";
  const returnPct=document.getElementById("detailReturnPct");
  returnPct.textContent=`${formatPct(pct(value(position),cost(position)))} desde la compra`;
  returnPct.className=pnl>=0?"positive":"negative";
  const corporateAction=position.corporateAction?` · Acción corporativa: ${position.corporateAction} (factor ${position.adjustmentFactor||1})`:"";
  document.getElementById("detailPurchaseDate").textContent=`Precio medio ${euroExact.format(effectiveAvgCost(position))} · Compra ${formatPurchaseDate(position.purchaseDate)}${corporateAction}`;
  const detailUpdated=document.getElementById("detailUpdated");
  detailUpdated.title=quoteStatusTitle(position);
  if(position.manualPrice){
    detailUpdated.textContent="Precio introducido manualmente";
  }else if(position.quoteStatus==="live"){
    const checked=position.quoteCheckedAt?new Date(position.quoteCheckedAt):null;
    const market=position.quoteUpdatedAt?new Date(position.quoteUpdatedAt):null;
    const checkedLabel=checked&&!Number.isNaN(checked.getTime())?checked.toLocaleString("es-ES",{dateStyle:"short",timeStyle:"short"}):"Consulta confirmada";
    const marketLabel=market&&!Number.isNaN(market.getTime())?market.toLocaleString("es-ES",{dateStyle:"short",timeStyle:"short"}):"";
    detailUpdated.textContent=`Consultada ${checkedLabel}${marketLabel?` · Dato de mercado ${marketLabel}`:""}`;
  }else{
    detailUpdated.textContent=position.quoteStatus==="unavailable"?"Sin cotización disponible":"Cotización aún no verificada";
    detailUpdated.title=position.quoteError||"";
  }
}

async function drawDetailChart(){
  const position=activeDetailPosition;
  if(!position)return;
  const range=chartState.detail;
  const status=document.getElementById("detailChartStatus");
  status.textContent=`Cargando histórico · ${rangeLabel(range).toLowerCase()}…`;
  try{
    const series=await loadSeries(position,range);
    if(activeDetailPosition!==position||chartState.detail!==range)return;
    status.textContent=series.length?`${series.length} cotizaciones · ${range==="1d"||range==="1w"?"intradía":"cierre diario"}`:"No hay cotizaciones para este periodo";
    drawSeriesChart(document.getElementById("assetDetailChart"),series,value=>euroExact.format(value));
  }catch(error){
    if(activeDetailPosition!==position)return;
    status.textContent=error.message||"No se pudo cargar el histórico";
    drawSeriesChart(document.getElementById("assetDetailChart"),[],value=>euroExact.format(value));
  }
}

function showAssetDetail(index){
  const position=state.positions[index];
  if(!position)return;
  activeDetailPosition=position;
  updateAssetDetailMetrics(position);
  setRangeControls();
  document.getElementById("assetDetailDialog").showModal();
  drawDetailChart();
}

async function refreshHistoricalOncePerDay(){
  const last=localStorage.getItem(userStorageKey("historicalLastRun"));
  const today=new Date().toISOString().slice(0,10);
  if(last===today)return;
  await Promise.all(state.positions.map(fetchHistoricalPosition));
  localStorage.setItem(userStorageKey("historicalLastRun"),today);
  render();
}

function escapeHtml(value){ const el=document.createElement("span");el.textContent=value;return el.innerHTML; }
function render(){renderSummary();renderPositions();renderCashflow();renderAllocation();drawPortfolioAllocation();requestAnimationFrame(()=>{drawChart();drawPortfolioValueChart();drawReturnChart();});if(activeDetailPosition){updateAssetDetailMetrics(activeDetailPosition);if(document.getElementById("assetDetailDialog").open)drawDetailChart();}}
function switchView(view){
  document.querySelectorAll(".view").forEach(v=>v.classList.remove("active"));
  document.getElementById(`${view}View`).classList.add("active");
  document.querySelectorAll(".nav").forEach(n=>n.classList.toggle("active",n.dataset.view===view));
  document.getElementById("pageTitle").textContent={overview:`${greeting()}, ${currentUser?.name||"amigo"}`,portfolio:"Mi cartera",cashflow:"Flujos de dinero",agent:"Agente financiero"}[view];
  if(view==="overview")requestAnimationFrame(()=>{drawChart();drawReturnChart();});
  if(view==="portfolio")requestAnimationFrame(()=>{drawPortfolioValueChart();drawPortfolioAllocation();});
}

document.querySelectorAll(".nav").forEach(b=>b.addEventListener("click",()=>switchView(b.dataset.view)));
document.querySelectorAll("[data-go]").forEach(b=>b.addEventListener("click",()=>switchView(b.dataset.go)));
document.addEventListener("click",event=>{
  const rangeButton=event.target.closest("[data-chart-range]");
  if(!rangeButton)return;
  const group=rangeButton.dataset.chartRange;
  chartState[group]=rangeButton.dataset.range;
  setRangeControls();
  if(group==="wealth")drawChart();
  if(group==="portfolio")drawPortfolioValueChart();
  if(group==="return")drawReturnChart();
  if(group==="detail")drawDetailChart();
});
document.addEventListener("click",event=>{
  const sortButton=event.target.closest("[data-sort-col]");
  if(sortButton){
    const key=sortButton.dataset.sortCol;
    if(portfolioSort.key===key){
      portfolioSort.dir=portfolioSort.dir==="asc"?"desc":"asc";
    }else{
      portfolioSort.key=key;
      portfolioSort.dir=(key==="name"||key==="broker")?"asc":"desc";
    }
    renderPositions();
    return;
  }
  if(event.target.closest("[data-toggle-result-mode]")){
    dailyResultMode=!dailyResultMode;
    renderPositions();
    return;
  }
  const row=event.target.closest("[data-open-asset]");
  if(row&&!event.target.closest("button"))showAssetDetail(Number(row.dataset.openAsset));
});
document.addEventListener("keydown",event=>{
  const row=event.target.closest("[data-open-asset]");
  if(row&&!event.target.closest("button")&&(event.key==="Enter"||event.key===" ")){
    event.preventDefault();
    showAssetDetail(Number(row.dataset.openAsset));
  }
});
document.getElementById("refreshButton").addEventListener("click",refreshQuotes);
const themeButton=document.getElementById("themeButton");
function updateThemeButton(){
  const label=darkMode?"Activar modo claro":"Activar modo nocturno";
  themeButton.textContent=darkMode?"☀":"☾";
  themeButton.title=label;
  themeButton.setAttribute("aria-label",label);
  themeButton.setAttribute("aria-pressed",String(darkMode));
  const menuValue=document.getElementById("profileMenuThemeValue");
  if(menuValue)menuValue.textContent=darkMode?"Oscuro":"Claro";
}
function toggleTheme(){
  darkMode=!darkMode;
  localStorage.setItem("financeCopilotTheme",darkMode?"dark":"light");
  document.documentElement.dataset.theme=darkMode?"dark":"light";
  updateThemeButton();
  requestAnimationFrame(()=>{drawChart();drawPortfolioValueChart();drawReturnChart();if(document.getElementById("assetDetailDialog").open)drawDetailChart();});
}
function updatePrivacyButton(){
  const button=document.getElementById("privacyButton");
  button.setAttribute("aria-pressed",String(privacyMode));
  button.textContent=privacyMode?"○":"◉";
  button.title=privacyMode?"Mostrar valores":"Ocultar valores";
  const menuValue=document.getElementById("profileMenuPrivacyValue");
  if(menuValue)menuValue.textContent=privacyMode?"Activado":"Desactivado";
}
function togglePrivacyMode(){
  privacyMode=!privacyMode;
  localStorage.setItem("financeCopilotPrivacy",String(privacyMode));
  document.body.classList.toggle("privacy-mode",privacyMode);
  updatePrivacyButton();
}
updateThemeButton();
updatePrivacyButton();
themeButton.addEventListener("click",toggleTheme);
document.getElementById("privacyButton").addEventListener("click",togglePrivacyMode);
document.getElementById("addPosition").addEventListener("click",()=>{
  editingPositionIndex=null;
  document.querySelector("#positionForm h3").textContent="Añadir activo";
  document.querySelector("#positionForm .submit").textContent="Añadir activo";
  document.getElementById("positionForm").reset();
  document.querySelector("#positionForm [name=purchaseDate]").value=new Date().toISOString().slice(0,10);
  document.getElementById("positionDialog").showModal();
});
document.getElementById("newTransaction").addEventListener("click",()=>{
  editingTransactionIndex=null;
  document.querySelector("#transactionForm h3").textContent="Nueva operación";
  document.querySelector("#transactionForm .submit").textContent="Guardar movimiento";
  document.getElementById("transactionForm").reset();
  document.querySelector("#transactionForm [name=date]").value=new Date().toISOString().slice(0,10);
  document.getElementById("transactionDialog").showModal();
});
document.getElementById("cashCard")?.addEventListener("click",event=>{
  if(event.target.closest("#editCash"))return;
  showLiquidityBreakdown();
});
document.getElementById("cashCard")?.addEventListener("keydown",event=>{
  if(event.target.closest("#editCash"))return;
  if(event.key==="Enter"||event.key===" "){
    event.preventDefault();
    showLiquidityBreakdown();
  }
});
document.addEventListener("click",async event=>{
  const expenseCatRow=event.target.closest("[data-filter-expense-category]");
  if(expenseCatRow){
    const cat=expenseCatRow.dataset.filterExpenseCategory;
    if(cat&&cat!=="Otros"){
      const alreadyOnly=selectedTransactionCategories&&selectedTransactionCategories.size===1&&selectedTransactionCategories.has(cat);
      selectedTransactionCategories=alreadyOnly?null:new Set([cat]);
      renderCashflow();
    }
    return;
  }
  const delBankBtn=event.target.closest("[data-delete-bank-balance]");
  if(delBankBtn){
    if(!window.confirm("¿Eliminar el saldo guardado de esta cuenta bancaria? Podrás volver a importarlo con un extracto nuevo."))return;
    delete state.bankBalances[delBankBtn.dataset.deleteBankBalance];
    await save();
    render();
    showLiquidityBreakdown();
    return;
  }
  if(!event.target.closest("[data-open-manual-cash]"))return;
  document.getElementById("liquidityDialog")?.close();
  document.querySelector("#cashForm [name=cash]").value=state.cash;
  document.getElementById("cashDialog").showModal();
});
document.getElementById("editCash").addEventListener("click",()=>{
  document.querySelector("#cashForm [name=cash]").value=state.cash;
  document.getElementById("cashDialog").showModal();
});

document.getElementById("positionForm").addEventListener("submit",async e=>{
  e.preventDefault();const f=new FormData(e.currentTarget);
  const existing=editingPositionIndex!==null?state.positions[editingPositionIndex]:null;
  const manualPrice=Number(f.get("manualPrice"))||null;
  const brokers=String(f.get("broker")||"").split(",").map(s=>s.trim()).filter(Boolean);
  const position=normalizePosition({symbol:f.get("symbol").trim().toUpperCase(),name:f.get("name").trim(),quantity:Number(f.get("quantity")),avgCost:Number(f.get("cost")),purchaseDate:f.get("purchaseDate"),corporateAction:f.get("corporateAction")||"",adjustmentFactor:Number(f.get("adjustmentFactor"))||1,manualPrice,type:f.get("type"),brokers,broker:brokers.join(", "),price:manualPrice||existing?.price||Number(f.get("cost")),change:existing?.change||0,quoteStatus:existing?.quoteStatus,quoteUpdatedAt:existing?.quoteUpdatedAt});
  if(editingPositionIndex!==null){
    state.positions[editingPositionIndex]=position;
  }else{
    state.positions.push(position);
  }
  await save();e.currentTarget.closest("dialog").close();e.currentTarget.reset();render();await refreshQuotes();
});
document.getElementById("transactionForm").addEventListener("submit",e=>{
  e.preventDefault();const f=new FormData(e.currentTarget);
  const transaction={id:editingTransactionIndex!==null?state.transactions[editingTransactionIndex].id:Date.now(),description:f.get("description").trim(),amount:Number(f.get("amount")),date:f.get("date"),category:f.get("category").trim(),type:f.get("type")};
  if(editingTransactionIndex!==null)state.transactions[editingTransactionIndex]=transaction;
  else state.transactions.push(transaction);
  save();e.currentTarget.closest("dialog").close();e.currentTarget.reset();render();
});
document.getElementById("cashForm").addEventListener("submit",e=>{
  e.preventDefault();
  state.cash=Number(new FormData(e.currentTarget).get("cash"));
  save();e.currentTarget.closest("dialog").close();render();
});
document.addEventListener("click",e=>{
  const button=e.target.closest("button");
  if(!button)return;
  if(button.dataset.deletePosition!==undefined){
    const positionIndex=Number(button.dataset.deletePosition);
    const position=state.positions[positionIndex];
    const positionLabel=position?`"${position.name}"`:"esta posición";
    if(!window.confirm(`¿Eliminar ${positionLabel} de tu cartera? Se borrarán su cantidad, precio medio y datos asociados.`))return;
    state.positions.splice(positionIndex,1);save();render();
  }
  if(button.dataset.deleteTransaction!==undefined){
    const transactionIndex=Number(button.dataset.deleteTransaction);
    const transaction=state.transactions[transactionIndex];
    const transactionLabel=transaction?`"${transaction.description}" (${euroExact.format(Number(transaction.amount||0))})`:"este movimiento";
    if(!window.confirm(`¿Eliminar ${transactionLabel}?`))return;
    state.transactions.splice(transactionIndex,1);save();render();
  }
  if(button.dataset.editPosition!==undefined){
    editingPositionIndex=Number(button.dataset.editPosition);
    const p=state.positions[editingPositionIndex];
    const form=document.getElementById("positionForm");
    form.elements.symbol.value=p.symbol;form.elements.name.value=p.name;form.elements.quantity.value=p.quantity;form.elements.cost.value=p.avgCost;form.elements.purchaseDate.value=p.purchaseDate||"";form.elements.corporateAction.value=p.corporateAction||"";form.elements.adjustmentFactor.value=p.adjustmentFactor||1;form.elements.manualPrice.value=p.manualPrice||"";form.elements.type.value=p.type;if(form.elements.broker)form.elements.broker.value=positionBrokerLabel(p);
    form.querySelector("h3").textContent="Editar activo";
    form.querySelector(".submit").textContent="Guardar cambios";
    document.getElementById("positionDialog").showModal();
  }
    if(button.dataset.editTransaction!==undefined||button.dataset.quickCategory!==undefined){
    editingTransactionIndex=Number(button.dataset.editTransaction??button.dataset.quickCategory);
    const t=state.transactions[editingTransactionIndex];
    const form=document.getElementById("transactionForm");
    form.elements.description.value=t.description;form.elements.amount.value=t.amount;form.elements.date.value=t.date;form.elements.category.value=t.category;form.elements.type.value=t.type;
    form.querySelector("h3").textContent="Editar movimiento";
    form.querySelector(".submit").textContent="Guardar cambios";
    document.getElementById("transactionDialog").showModal();
    if(button.dataset.quickCategory!==undefined)form.elements.category.focus();
  }
  if(button.dataset.editBudget!==undefined){
    const cat=button.dataset.editBudget;
    const form=document.getElementById("budgetForm");
    form.elements.category.value=cat;
    form.elements.limit.value=state.budgets[cat]||"";
    document.getElementById("budgetDialog").showModal();
  }
  if(button.dataset.deleteBudget!==undefined){
    delete state.budgets[button.dataset.deleteBudget];
    save();
    render();
  }
});

document.querySelectorAll("[data-close]").forEach(button=>{
  button.addEventListener("click",()=>{
    document.getElementById(button.dataset.close)?.close();
  });
});

function downloadCsv(filename,headers,rows){
  const csv=[headers,...rows].map(row=>row.map(value=>`"${String(value??"").replaceAll('"','""')}"`).join(",")).join("\r\n");
  const url=URL.createObjectURL(new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8"}));
  const link=document.createElement("a");
  link.href=url;link.download=filename;link.click();
  URL.revokeObjectURL(url);
}

document.getElementById("exportPositions").addEventListener("click",()=>{
  downloadCsv("mi-cartera.csv",
    ["Activo","Símbolo","Tipo","Bróker","Cantidad","Fecha compra","Precio medio","Cotización","Valor","Resultado","Rentabilidad"],
    state.positions.map(p=>[p.name,p.symbol,p.type,positionBrokerLabel(p),effectiveQuantity(p),p.purchaseDate||"",effectiveAvgCost(p),p.price,value(p),value(p)-cost(p),pct(value(p),cost(p)).toFixed(2)+"%"])
  );
});

document.getElementById("exportTransactions").addEventListener("click",()=>{
  downloadCsv("movimientos.csv",
    ["Fecha","Concepto","Categoría","Tipo","Importe"],
    state.transactions.map(t=>[t.date,t.description,t.category,t.type,t.amount])
  );
});

function parseCsvText(text){
  const cleanText=String(text||"").replace(/^\uFEFF/,"");
  const firstLine=cleanText.split(/\r?\n/).find(line=>line.trim())||"";
  const semicolonCount=(firstLine.match(/;/g)||[]).length;
  const commaCount=(firstLine.match(/,/g)||[]).length;
  const tabCount=(firstLine.match(/\t/g)||[]).length;
  const delimiter=tabCount>semicolonCount&&tabCount>commaCount?"\t":semicolonCount>commaCount?";":",";
  const rows=[];
  let row=[],field="",quoted=false;
  for(let i=0;i<cleanText.length;i++){
    const char=cleanText[i];
    if(char === '"'){
      if(quoted&&cleanText[i+1]==='"'){field+='"';i++;}else quoted=!quoted;
    }else if(char===delimiter&&!quoted){
      row.push(field.trim());field="";
    }else if((char==="\n"||char==="\r")&&!quoted){
      if(char==="\r"&&cleanText[i+1]==="\n")i++;
      row.push(field.trim());
      if(row.some(value=>value!==""))rows.push(row);
      row=[];field="";
    }else field+=char;
  }
  if(field||row.length){row.push(field.trim());if(row.some(value=>value!==""))rows.push(row);}
  return rows;
}

function normalizeHeader(value){
  return String(value||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]/g,"");
}

const brokerSources=new Set(["trade-republic","myinvestor","revolut","degiro","trading212","broker"]);
function isBrokerSource(source){
  return brokerSources.has(source);
}

function isPersonalCashflowMovement(transaction){
  const category=normalizeHeader(transaction.category);
  if(isBrokerSource(transaction.source))return category==="dividend"||category==="dividendo"||category==="interest"||category==="intereses";
  const description=normalizeHeader(transaction.description);
  if(transaction.source==="bank"&&(description.startsWith("ingresocajero")||description.startsWith("traspasoemitido")||description.startsWith("traspasorecibido")))return false;
  if(transaction.source==="bank"&&description.startsWith("transferenciaemitida")&&/(traderepublic|trader|trade$|myinvestor|degiro|revolut|traspaso)/.test(description))return false;
  if(isMatchedInternalTransfer(transaction))return false;
  return category!=="inversion"&&category!=="stockperk"&&category!=="movimientosexcluidos"&&!category.startsWith("transfer")&&!category.startsWith("traspaso");
}

function isMatchedInternalTransfer(transaction){
  if(transaction.source!=="bank"||transaction.type!=="expense"||
    !normalizeHeader(transaction.description).startsWith("transferenciaemitida"))return false;
  const amountCents=Math.round(Number(transaction.amount||0)*100);
  const transactionTime=Date.parse(`${transaction.date}T00:00:00`);
  if(!Number.isFinite(amountCents)||!Number.isFinite(transactionTime))return false;
  return state.transactions.some(candidate=>{
    const category=normalizeHeader(candidate.category);
    if(candidate.type!=="income"||!["transfer","transferinbound","transferinstantinbound"].includes(category)||
      Math.round(Number(candidate.amount||0)*100)!==amountCents)return false;
    const candidateTime=Date.parse(`${candidate.date}T00:00:00`);
    return Number.isFinite(candidateTime)&&Math.abs(candidateTime-transactionTime)<=2*24*60*60*1000;
  });
}

function personalCashflowTotals(transactions=state.transactions){
  const personalTransactions=transactions.filter(isPersonalCashflowMovement);
  const income=personalTransactions.filter(transaction=>transaction.type==="income").reduce((sum,transaction)=>sum+Number(transaction.amount||0),0);
  const expense=personalTransactions.filter(transaction=>transaction.type==="expense").reduce((sum,transaction)=>sum+Number(transaction.amount||0),0);
  return {income,expense,net:income-expense};
}

function isTradeRepublicCashMovement(transaction){
  if(isBrokerSource(transaction.source))return true;
  const category=normalizeHeader(transaction.category);
  return category==="inversion"||category==="stockperk"||category==="dividend"||category==="dividendo"||category==="interest"||category==="intereses"||category.startsWith("transfer");
}

function tradeRepublicCashByBroker(){
  const byBroker={};
  state.transactions.filter(isTradeRepublicCashMovement).forEach(transaction=>{
    const amount=Number(transaction.amount);
    if(!Number.isFinite(amount))return;
    const key=transaction.source||"trade-republic";
    byBroker[key]=(byBroker[key]||0)+(transaction.type==="income"?Math.abs(amount):transaction.type==="expense"?-Math.abs(amount):0);
  });
  return byBroker;
}

function tradeRepublicCashBalance(){
  // Un bróker sin ingresos iniciales importados no debe restar liquidez real de otras cuentas.
  return Object.values(tradeRepublicCashByBroker()).reduce((sum,bal)=>sum+Math.max(0,bal),0);
}
function negativeBrokerCashEntries(){
  return Object.entries(tradeRepublicCashByBroker()).filter(([,bal])=>bal<0);
}
function negativeBrokerCashWarning(){
  const entries=negativeBrokerCashEntries();
  if(!entries.length)return "";
  return `Saldo negativo en ${entries.map(([source])=>brokerSourceNames[source]||source).join(", ")}: revisa sus movimientos importados. No se resta de la liquidez total.`;
}

const bankEntityNames={
  "1465":"ING",
  "0049":"Santander",
  "0182":"BBVA",
  "2100":"CaixaBank",
  "0073":"Openbank",
  "1563":"MyInvestor",
  "0128":"Bankinter",
  "0081":"Sabadell",
  "2085":"Ibercaja"
};

const brokerSourceNames={
  "trade-republic":"Trade Republic",
  "myinvestor":"MyInvestor",
  "degiro":"DEGIRO",
  "revolut":"Revolut",
  "trading212":"Trading 212",
  "broker":"Bróker"
};

function formatBankAccountLabel(accountId){
  const parts=String(accountId||"").replace(/^bank-/,"").split("-");
  if(parts.length===2){
    const bankName=bankEntityNames[parts[0]]||`Banco ${parts[0]}`;
    return `${bankName} · ****${parts[1].slice(-4)}`;
  }
  return `Banco · ****${String(accountId||"").slice(-4)}`;
}

function showLiquidityBreakdown(){
  const modal=document.getElementById("liquidityDialog");
  const totalEl=document.getElementById("liquidityModalTotal");
  const listEl=document.getElementById("liquidityBreakdownList");
  if(!modal||!totalEl||!listEl)return;
  totalEl.textContent=euroExact.format(availableLiquidity());
  const rows=[];
  Object.entries(state.bankBalances||{}).forEach(([accountId,info])=>{
    const dateLabel=info?.date?formatPurchaseDate(info.date):"";
    rows.push({
      label:formatBankAccountLabel(accountId),
      meta:`Cuenta bancaria${dateLabel?` · saldo ${dateLabel}`:""}`,
      amount:Number(info?.amount||0),
      deleteBankId:accountId
    });
  });
  Object.entries(tradeRepublicCashByBroker()).forEach(([source,bal])=>{
    rows.push({
      label:brokerSourceNames[source]||source,
      meta:bal<0?"Efectivo estimado en bróker · saldo negativo":"Efectivo estimado en bróker",
      amount:bal
    });
  });
  rows.push({
    label:"Metálico / Saldo manual",
    meta:"Fuera de bancos importados y brókers",
    amount:Number(state.cash||0),
    editable:true
  });
  listEl.innerHTML=rows.map(row=>
    `<div class="liquidity-item"><div class="liquidity-item-info"><strong>${escapeHtml(row.label)}</strong><small>${escapeHtml(row.meta)}</small></div><div class="liquidity-item-amount"><span data-sensitive>${euroExact.format(row.amount)}</span>${row.editable?`<button type="button" class="link" data-open-manual-cash>Ajustar</button>`:""}${row.deleteBankId?`<button type="button" class="delete-button" data-delete-bank-balance="${escapeHtml(row.deleteBankId)}" title="Eliminar saldo guardado">×</button>`:""}</div></div>`
  ).join("")+(negativeBrokerCashEntries().length?`<p class="import-status error" style="margin:10px 0 0">${escapeHtml(negativeBrokerCashWarning())}</p>`:"");
  modal.showModal();
}

function bankCashBalance(){
  const cents=Object.values(state.bankBalances||{}).reduce((total,account)=>total+Math.round(Number(account.amount||0)*100),0);
  return cents/100;
}

function availableLiquidity(){
  return state.cash+bankCashBalance()+tradeRepublicCashBalance();
}

function findColumn(headers,aliases){
  const normalizedHeaders=headers.map(normalizeHeader);
  for(const alias of aliases){
    const index=normalizedHeaders.indexOf(normalizeHeader(alias));
    if(index!==-1)return index;
  }
  return -1;
}

function parseEuropeanNumber(value){
  if(value===null||value===undefined||value==="")return 0;
  let text=String(value).replace(/[^\d,\.\-]/g,"").trim();
  if(text.includes(",")&&text.includes(".")){
    text=text.lastIndexOf(",")>text.lastIndexOf(".")?text.replace(/\./g,"").replace(",","."):text.replace(/,/g,"");
  }else if(text.includes(",")){
    text=text.replace(/\./g,"").replace(",",".");
  }else{
    text=text.replace(/,/g,"");
  }
  return Number(text)||0;
}

function parseEuropeanDate(value){
  const text=String(value||"").trim();
  const iso=text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if(iso)return `${iso[1]}-${iso[2].padStart(2,"0")}-${iso[3].padStart(2,"0")}`;
  const dotted=text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
  if(dotted)return `${dotted[3]}-${dotted[2].padStart(2,"0")}-${dotted[1].padStart(2,"0")}`;
  const timestamp=Date.parse(text);
  if(!Number.isNaN(timestamp))return new Date(timestamp).toISOString().slice(0,10);
  return new Date().toISOString().slice(0,10);
}

function detectBroker(headers,rows){
  const headerSet=new Set(headers.map(normalizeHeader));
  if(headerSet.has("pricepershare")&&headerSet.has("totalamount")&&headerSet.has("ticker"))return {id:"revolut",label:"Revolut"};
  if(headerSet.has("starteddate")&&headerSet.has("completeddate")&&headerSet.has("balance"))return {id:"revolut",label:"Revolut"};
  if(headerSet.has("noofshares")&&headerSet.has("action"))return {id:"trading212",label:"Trading 212"};
  if(headerSet.has("isin")&&(headerSet.has("localvalue")||headerSet.has("valorlocal")||headerSet.has("valueeur")||headerSet.has("valoreur")||headerSet.has("totaleur")||headerSet.has("referenceexchange")||headerSet.has("bolsa")))return {id:"degiro",label:"DEGIRO"};
  if((headerSet.has("valuedate")||headerSet.has("fechavalor"))&&(headerSet.has("change")||headerSet.has("variacion"))&&headerSet.has("balance"))return {id:"degiro",label:"DEGIRO"};
  if(headerSet.has("valorliquidativo")||headerSet.has("vl")||headerSet.has("participaciones")||headerSet.has("fondo")||rows.slice(1,10).some(r=>/suscripcion|reembolso/.test(normalizeHeader(r.join(" ")))))return {id:"myinvestor",label:"MyInvestor"};
  if(headerSet.has("wertpapier")||headerSet.has("stockperk")||rows.slice(1,10).some(r=>/traderepublic/.test(normalizeHeader(r.join(" ")))))return {id:"trade-republic",label:"Trade Republic"};
  if(headerSet.has("typ")||headerSet.has("tipo")||headerSet.has("type"))return {id:"broker",label:"Bróker CSV"};
  return {id:"broker",label:"CSV"};
}

let lastImportBackup=null;

function showImportStatus(message,isError=false,elementIds=["importStatus","modalBrokerStatus"],canUndo=false){
  const ids=Array.isArray(elementIds)?elementIds:[elementIds];
  ids.forEach(id=>{
    const status=document.getElementById(id);
    if(!status)return;
    status.hidden=false;
    status.textContent=message;
    status.className=`import-status${isError?" error":""}`;
    if(canUndo&&lastImportBackup){
      const undoButton=document.createElement("button");
      undoButton.type="button";
      undoButton.className="link undo-import-btn";
      undoButton.dataset.undoImport="true";
      undoButton.textContent="↶ Deshacer";
      status.appendChild(undoButton);
    }
  });
}

function findHeaderRowIndex(rows,dateAliases,extraAliases){
  const dateSet=new Set(dateAliases.map(normalizeHeader));
  const extraSet=new Set(extraAliases.map(normalizeHeader));
  const limit=Math.min(rows.length,15);
  for(let i=0;i<limit;i++){
    const normalized=rows[i].map(normalizeHeader);
    if(normalized.some(col=>dateSet.has(col))&&normalized.some(col=>extraSet.has(col)))return i;
  }
  return 0;
}

function bindCsvDropzone(panelId,onFile){
  const panel=document.getElementById(panelId);
  if(!panel)return;
  panel.addEventListener("dragover",event=>{
    event.preventDefault();
    panel.classList.add("is-dragover");
  });
  panel.addEventListener("dragleave",event=>{
    if(!panel.contains(event.relatedTarget))panel.classList.remove("is-dragover");
  });
  panel.addEventListener("drop",event=>{
    event.preventDefault();
    panel.classList.remove("is-dragover");
    const file=event.dataTransfer?.files?.[0];
    if(file)onFile(file);
  });
}

document.getElementById("importBrokerCsv").addEventListener("click",()=>{
  document.getElementById("brokerCsvFile").click();
});

async function importBrokerCsvFile(file){
  if(!file)return;
  try{
    const text=await file.text();
    const rows=parseCsvText(text);
    if(rows.length<2)throw new Error("El CSV no contiene movimientos.");
    const dateAliases=["fecha","fechaoperacion","fechaejecucion","fechacontratacion","date","datum","executiondate","bookingdate","time","completeddate","starteddate"];
    const headerRowIndex=findHeaderRowIndex(rows,dateAliases,["activo","producto","fondo","valor","isin","ticker","symbol","simbolo","importe","amount","totaleur","totalamount"]);
    const headers=rows[headerRowIndex];
    const dataRows=rows.slice(headerRowIndex+1);
    const broker=detectBroker(headers,rows.slice(headerRowIndex));
    const dateIndex=findColumn(headers,dateAliases);
    const typeIndex=findColumn(headers,["tipo","tipooperacion","operacion","type","typ","transaktion","transaction","action","clase"]);
    const productIndex=findColumn(headers,["activo","producto","fondo","valor","asset","title","name","instrument","wertpapier","product","nombre"]);
    const descriptionIndex=findColumn(headers,["descripcion","description","concepto","detalle"]);
    const isinIndex=findColumn(headers,["isin","codigoisin"]);
    const tickerIndex=findColumn(headers,["simbolo","symbol","ticker"]);
    const quantityIndex=findColumn(headers,["cantidad","participaciones","titulos","unidades","acciones","quantity","qty","shares","noofshares","stuck","pieces","numero","aantal"]);
    const priceIndex=findColumn(headers,["precio","valorliquidativo","vl","precioejecucion","price","pricepershare","priceshare","kurs","quote","executionprice","koers"]);
    const amountIndex=findColumn(headers,["totaleur","valoreur","importe","importeneto","importebruto","amount","totalamount","betrag","total","totaal","cashflow","value","localvalue","valorlocal","efectivo","variacion","change"]);
    const fxRateIndex=findColumn(headers,["fxrate","tipodecambio","exchangerate","fx"]);

    const preImportSnapshot=structuredClone(persistenceSnapshot());
    let trades=0,movements=0,duplicates=0;
    const importedRowSet=new Set(state.importedRows);
    const rowOccurrenceSeparator="\u001e";
    const baseRowCounts=new Map();
    state.importedRows.forEach(rowKey=>{
      const base=rowKey.includes(rowOccurrenceSeparator)?rowKey.slice(0,rowKey.indexOf(rowOccurrenceSeparator)):rowKey;
      baseRowCounts.set(base,(baseRowCounts.get(base)||0)+1);
    });
    const seenRowCounts=new Map();
    for(let i=0;i<dataRows.length;i++){
      const row=dataRows[i];
      if(!row.length)continue;
      const rawType=typeIndex>=0?(row[typeIndex]||""):"";
      const descriptionText=descriptionIndex>=0?(row[descriptionIndex]||""):"";
      const typeText=normalizeHeader(rawType||descriptionText);
      const rawQuantity=quantityIndex>=0?parseEuropeanNumber(row[quantityIndex]):0;
      const isin=isinIndex>=0?(row[isinIndex]||"").trim().toUpperCase():"";
      const ticker=tickerIndex>=0?(row[tickerIndex]||"").trim().toUpperCase():"";
      const name=(productIndex>=0?(row[productIndex]||""):"").trim()||ticker||descriptionText.trim();
      const symbol=isin||ticker||(name?name.slice(0,12):"ACT");
      let isBuy=/buy|compra|kauf|purchase|suscripcion|adquisicion|marketbuy|limitbuy/.test(typeText);
      let isSell=/sell|venta|verkauf|sale|reembolso|enajenacion|marketsell|limitsell/.test(typeText);
      if(!rawType&&!isBuy&&!isSell&&rawQuantity!==0&&(isin||ticker)){
        isBuy=rawQuantity>0;
        isSell=rawQuantity<0;
      }
      const date=parseEuropeanDate(dateIndex>=0?row[dateIndex]:new Date().toISOString());
      const quantity=Math.abs(rawQuantity);
      let price=priceIndex>=0?Math.abs(parseEuropeanNumber(row[priceIndex])):0;
      const rawAmount=amountIndex>=0?parseEuropeanNumber(row[amountIndex]):0;
      const fxRate=fxRateIndex>=0?parseEuropeanNumber(row[fxRateIndex]):0;
      let amount=rawAmount;
      if(broker.id==="revolut"&&fxRate>0&&price&&!/eur/.test(normalizeHeader(row[amountIndex]||""))){
        price=price/fxRate;
        amount=amount/fxRate;
      }
      if(isBuy&&!price&&amount)price=quantity?Math.abs(amount)/quantity:0;
      if(isSell&&!price&&amount)price=quantity?Math.abs(amount)/quantity:0;
      const relevant=((isBuy||isSell)&&(isin||ticker||name))||amount!==0;
      if(!relevant)continue;
      const key=symbol.trim().toUpperCase();
      const rowKey=row.map(value=>String(value??"").trim()).join("\u001f");
      const matchingTrade=state.tradeEvents.some(trade=>
        (isBuy||isSell)&&trade.date===date&&trade.symbol===key&&trade.type===(isBuy?"buy":"sell")&&
        Number(trade.quantity)===quantity&&Number(trade.price||0)===price
      );
      const description=name||rawType||descriptionText||`Movimiento ${broker.label}`;
      const category=isBuy||isSell?"Inversión":/divid/.test(typeText)?"Dividend":/interes/.test(typeText)?"Interest":rawType||broker.label;
      const movementType=isBuy?"expense":isSell?"income":/withdrawal|retirada|fee|comision|custody/.test(typeText)?"expense":amount>=0?"income":"expense";
      const movementAmount=Math.abs(amount);
      const matchingMovement=movementAmount!==0&&state.transactions.some(transaction=>
        transaction.date===date&&transaction.description===description&&transaction.category===category&&
        transaction.type===movementType&&Number(transaction.amount)===movementAmount
      );
      const occurrence=(seenRowCounts.get(rowKey)||0)+1;
      seenRowCounts.set(rowKey,occurrence);
      const storedRowKey=occurrence===1?rowKey:`${rowKey}${rowOccurrenceSeparator}${occurrence}`;
      if(importedRowSet.has(storedRowKey)||occurrence<=(baseRowCounts.get(rowKey)||0)||matchingTrade||matchingMovement){duplicates++;continue;}
      importedRowSet.add(storedRowKey);
      state.importedRows.push(storedRowKey);

      if((isBuy||isSell)&&symbol){
        const existing=state.positions.find(p=>p.symbol.toUpperCase()===key);
        if(isBuy){
          if(existing){
            const previousCost=existing.quantity*existing.avgCost;
            const addedCost=quantity*price;
            existing.quantity+=quantity;
            existing.avgCost=existing.quantity?(previousCost+addedCost)/existing.quantity:0;
            if(!existing.purchaseDate||date<existing.purchaseDate)existing.purchaseDate=date;
            if(price)existing.price=price;
            mergePositionBroker(existing,broker.label);
          }else{
            state.positions.push(normalizePosition({symbol:key,name:name||key,quantity,avgCost:price||0,purchaseDate:date,type:importedAssetType(key,name),brokers:[broker.label],broker:broker.label,price:price||0,change:0}));
          }
          trades++;
        }else if(existing){
          existing.quantity=Math.max(0,existing.quantity-quantity);
          mergePositionBroker(existing,broker.label);
          if(existing.quantity===0)state.positions.splice(state.positions.indexOf(existing),1);
          trades++;
        }
        state.tradeEvents.push({date,type:isBuy?"buy":"sell",symbol:key,quantity,price,broker:broker.label});
      }

      if(movementAmount!==0){
        state.transactions.push({id:Date.now()+i,source:broker.id,date,description,category,type:movementType,amount:movementAmount});
        movements++;
      }
    }
    if(trades===0&&movements===0){
      if(duplicates){
        showImportStatus(`Este CSV ya se había importado: se omitieron ${duplicates} filas duplicadas.`);
        return;
      }
      throw new Error("No se reconocieron operaciones. Usa un CSV de Trade Republic, MyInvestor, Revolut, DEGIRO o con columnas de fecha, tipo, producto, cantidad, precio e importe.");
    }
    lastImportBackup={snapshot:preImportSnapshot,targetIds:["importStatus","modalBrokerStatus"]};
    const saved=await save();
    render();
    await refreshQuotes();
    if(saved){
      showImportStatus(`Importación (${broker.label}) completada: ${trades} operaciones y ${movements} movimientos${duplicates?`; ${duplicates} filas repetidas omitidas`:""}.`,false,["importStatus","modalBrokerStatus"],true);
    }else{
      showImportStatus("CSV importado en el navegador, pero no se pudo guardar en la base SQLite del equipo.",true,["importStatus","modalBrokerStatus"],true);
    }
  }catch(error){
    showImportStatus(error.message||"No se pudo importar el CSV.",true);
  }
}

document.getElementById("brokerCsvFile").addEventListener("change",async event=>{
  await importBrokerCsvFile(event.target.files[0]);
  event.target.value="";
});
bindCsvDropzone("portfolioPanel",importBrokerCsvFile);

function inferBankCategory(description,rawCategory){
  const text=normalizeHeader(description);
  if(/traderepublic|myinvestor|degiro|revolut|traspaso/.test(text))return "Transferencia";
  const cleanCategory=String(rawCategory||"").trim();
  if(cleanCategory)return cleanCategory;
  if(/nomina|salario|sueldo|payroll/.test(text))return "Nómina y otras prestaciones";
  if(/interes|impuestosretenidos/.test(text))return "Ventajas ING";
  if(/alquiler|hipoteca|iberdrola|endesa|naturgy|agua|comunidad|vivienda/.test(text))return "Hogar";
  if(/mercadona|carrefour|lidl|aldi|dia|eroski|alcampo|supermercado/.test(text))return "Alimentación";
  if(/uber|cabify|renfe|metro|tmb|gasolina|repsol|cepsa|peaje/.test(text))return "Vehículo y transporte";
  if(/restaurante|poke|kfc|cappucino|ovella|sotavento|airbar|ku|netflix|spotify|amazon|hbo|disney|ocio/.test(text))return "Ocio y viajes";
  if(/corteingles|ccma|myfriend/.test(text))return "Compras";
  return "Banco";
}

document.getElementById("importBankCsv")?.addEventListener("click",()=>{
  document.getElementById("bankCsvFile").click();
});

function normalizeBankAccountIdentifier(value){
  let identifier=String(value||"").replace(/[^a-z0-9]/gi,"").toUpperCase();
  if(/^ES\d{22}$/.test(identifier))identifier=identifier.slice(4);
  if(/^\d{20}$/.test(identifier))identifier=`${identifier.slice(0,4)}-${identifier.slice(-10)}`;
  else identifier=identifier.slice(-10);
  return identifier?`bank-${identifier}`:"";
}

function findBankAccountIdentifier(rows,headerRowIndex,headers,firstDataRow){
  const preamble=rows.slice(0,headerRowIndex).flat().join(" ");
  const iban=preamble.match(/\b[A-Z]{2}\s*\d{2}(?:[\s-]*\d){18,}\b/i);
  const accountNumber=normalizeHeader(preamble).match(/(?:numerodecuenta|accountnumber)(\d{12,24})/);
  const accountIndex=findColumn(headers,["iban","numero de cuenta","numero cuenta","account number","cuenta"]);
  const fromColumn=accountIndex>=0?firstDataRow[accountIndex]:"";
  return normalizeBankAccountIdentifier(iban?.[0]||accountNumber?.[1]||fromColumn);
}

function isValidBankDate(value){
  const text=String(value||"").trim();
  return /^\d{4}-\d{1,2}-\d{1,2}/.test(text)||
    /^\d{1,2}[./-]\d{1,2}[./-]\d{4}/.test(text)||
    !Number.isNaN(Date.parse(text));
}

async function applyBankImportItems(items,latestBalances,options={}){
  const {hasBalanceColumn=true,hasAccountId=true,sourceLabel="Extracto bancario",warnings=[]}=options;
  const warningText=warnings.length?` ${warnings.join(" ")}`:"";
  const preImportSnapshot=structuredClone(persistenceSnapshot());
  let movements=0,duplicates=0;
  const importedRowSet=new Set(state.importedRows);
  const existingTransactionCounts=new Map();
  const seenTransactionCounts=new Map();
  const transactionKey=(date,description,type,amount)=>
    `${date}\u001f${description}\u001f${type}\u001f${Math.round(amount*100)}`;
  state.transactions.forEach(transaction=>{
    const key=transactionKey(transaction.date,transaction.description,transaction.type,Number(transaction.amount));
    existingTransactionCounts.set(key,(existingTransactionCounts.get(key)||0)+1);
  });
  for(let i=0;i<items.length;i++){
    const item=items[i];
    const amount=Number(item.amount);
    if(!amount)continue;
    const date=item.date;
    const description=String(item.description||"").trim()||"Movimiento bancario";
    const category=inferBankCategory(description,item.rawCategory||"");
    const type=amount>=0?"income":"expense";
    const absAmount=Math.abs(amount);
    const key=transactionKey(date,description,type,absAmount);
    const occurrence=(seenTransactionCounts.get(key)||0)+1;
    seenTransactionCounts.set(key,occurrence);
    const rowKey=item.rowKey?`${item.rowKey}\u001f${occurrence}`:`bank\u001f${item.accountId||"unknown"}\u001f${key}\u001f${occurrence}`;
    const matching=occurrence<=(existingTransactionCounts.get(key)||0);
    if(importedRowSet.has(rowKey)||matching){duplicates++;continue;}
    importedRowSet.add(rowKey);
    state.importedRows.push(rowKey);
    state.transactions.push({id:Date.now()+i,source:"bank",date,description,category,type,amount:absAmount});
    movements++;
  }
  let balancesUpdated=false;
  for(const [accountId,balance] of Object.entries(latestBalances||{})){
    const existing=state.bankBalances[accountId];
    if(!existing||balance.date>existing.date||(balance.date===existing.date&&balance.amount!==Number(existing.amount))){
      state.bankBalances[accountId]=balance;
      balancesUpdated=true;
    }
  }
  if(movements===0){
    if(duplicates&&!balancesUpdated){
      showImportStatus(`Este extracto ya se había importado: se omitieron ${duplicates} filas duplicadas.${warningText}`,false,["bankImportStatus","modalBankStatus"]);
      return;
    }
    if(!balancesUpdated)throw new Error("No se encontraron movimientos válidos en el extracto.");
  }
  lastImportBackup={snapshot:preImportSnapshot,targetIds:["bankImportStatus","modalBankStatus"]};
  const saved=await save();
  render();
  if(saved){
    const balanceMessage=balancesUpdated?`; liquidez bancaria actualizada: ${euroExact.format(bankCashBalance())}`:
      !hasBalanceColumn?"; el archivo no incluye columna de saldo":
        !hasAccountId?"; no se detectó el número de cuenta, no se actualizó la liquidez bancaria":
          Object.keys(latestBalances||{}).length?`; los saldos bancarios ya estaban actualizados (${euroExact.format(bankCashBalance())})`:"";
    const importMessage=movements?`${sourceLabel} importado: ${movements} movimientos${duplicates?` (${duplicates} repetidos omitidos)`:""}`:"Los movimientos ya estaban importados";
    showImportStatus(`${importMessage}${balanceMessage}.${warningText}`,false,["bankImportStatus","modalBankStatus"],true);
  }else{
    showImportStatus(`Movimientos cargados en el navegador, pero no se pudieron guardar en SQLite.${warningText}`,true,["bankImportStatus","modalBankStatus"],true);
  }
}

async function importBankPdfFile(file){
  const buffer=await file.arrayBuffer();
  const bytes=new Uint8Array(buffer);
  let binary="";
  for(let i=0;i<bytes.length;i+=0x8000){
    binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
  }
  const response=await fetch("/api/bank/parse-pdf",{
    method:"POST",
    credentials:"same-origin",
    headers:{"Content-Type":"application/json","X-CSRF-Token":csrfToken},
    body:JSON.stringify({filename:file.name,dataBase64:btoa(binary)})
  });
  const parsed=await readApiJson(response);
  if(!response.ok)throw new Error(parsed.error||"No se pudo analizar el PDF bancario.");
  const items=(parsed.movements||[]).map(m=>({
    date:m.date,
    description:m.description,
    amount:m.amount,
    accountId:m.accountId||""
  }));
  await applyBankImportItems(items,parsed.balances||{},{
    hasBalanceColumn:Object.keys(parsed.balances||{}).length>0,
    hasAccountId:Object.keys(parsed.balances||{}).length>0,
    sourceLabel:`PDF ${parsed.bank||"bancario"}`,
    warnings:Array.isArray(parsed.warnings)?parsed.warnings:[]
  });
}

async function importBankCsvFile(file){
  if(!file)return;
  try{
    if(file.name.toLowerCase().endsWith(".pdf")||file.type==="application/pdf"){
      await importBankPdfFile(file);
      return;
    }
    const text=await file.text();
    const rows=parseCsvText(text);
    if(rows.length<2)throw new Error("El CSV bancario no contiene movimientos.");
    const dateAliases=["fvalor","fechavalor","fechaoperacion","fechacontable","fecha","date","bookingdate","valuedate","completeddate","starteddate"];
    const amountAliases=["importeeur","importe","amount","cantidad","variacion","change","valor"];
    const headerRowIndex=findHeaderRowIndex(rows,dateAliases,amountAliases);
    const headers=rows[headerRowIndex];
    const dataRows=rows.slice(headerRowIndex+1);
    const dateIndex=findColumn(headers,dateAliases);
    const descriptionIndex=findColumn(headers,["descripcion","description","concepto","movimiento","detalle","comentario","beneficiario"]);
    const categoryIndex=findColumn(headers,["categoria","category","subcategoria","subcategory","tipo","type"]);
    const amountIndex=findColumn(headers,amountAliases);
    const balanceIndex=findColumn(headers,["saldo","balance","saldoeur","balanceeur","closingbalance","runningbalance"]);
    if(dateIndex<0||amountIndex<0)throw new Error("No se reconocieron columnas de fecha e importe en el CSV bancario.");

    const items=[];
    const latestBalances={};
    const firstDataRow=dataRows.find(row=>row.some(value=>String(value||"").trim()))||[];
    const rowAccountColumn=findColumn(headers,["iban","numero de cuenta","numero cuenta","account number","cuenta"]);
    const fileAccountId=findBankAccountIdentifier(rows,headerRowIndex,headers,firstDataRow);
    for(let i=0;i<dataRows.length;i++){
      const row=dataRows[i];
      if(!row.length)continue;
      const rowAccountIdentifier=rowAccountColumn>=0?normalizeBankAccountIdentifier(row[rowAccountColumn]):"";
      const accountId=rowAccountIdentifier||fileAccountId;
      const rawDate=row[dateIndex];
      const date=parseEuropeanDate(rawDate);
      if(accountId&&balanceIndex>=0&&String(row[balanceIndex]||"").trim()&&isValidBankDate(rawDate)){
        const balance=parseEuropeanNumber(row[balanceIndex]);
        const current=latestBalances[accountId];
        if(Number.isFinite(balance)&&(!current||date>=current.date))latestBalances[accountId]={amount:balance,date};
      }
      const amount=parseEuropeanNumber(row[amountIndex]);
      if(!amount)continue;
      items.push({
        date,
        description:(descriptionIndex>=0?(row[descriptionIndex]||""):"").trim()||"Movimiento bancario",
        rawCategory:categoryIndex>=0?(row[categoryIndex]||""):"",
        amount,
        accountId,
        rowKey:`bank\u001f${accountId||"unknown"}\u001f${row.map(value=>String(value??"").trim()).join("\u001f")}`
      });
    }
    await applyBankImportItems(items,latestBalances,{
      hasBalanceColumn:balanceIndex>=0,
      hasAccountId:Boolean(fileAccountId||rowAccountColumn>=0),
      sourceLabel:"Extracto CSV"
    });
  }catch(error){
    showImportStatus(error.message||"No se pudo importar el archivo bancario.",true,["bankImportStatus","modalBankStatus"]);
  }
}

document.addEventListener("click",async event=>{
  if(!event.target.closest("[data-undo-import]")||!lastImportBackup)return;
  const {snapshot,targetIds}=lastImportBackup;
  lastImportBackup=null;
  Object.assign(state,{
    cash:snapshot.cash,
    bankBalances:snapshot.bankBalances||{},
    budgets:snapshot.budgets||{},
    positions:snapshot.positions.map(normalizePosition),
    transactions:snapshot.transactions,
    tradeEvents:snapshot.tradeEvents,
    importedRows:snapshot.importedRows
  });
  await save();
  render();
  showImportStatus("Última importación deshecha.",false,targetIds,false);
});

document.getElementById("bankCsvFile")?.addEventListener("change",async event=>{
  await importBankCsvFile(event.target.files[0]);
  event.target.value="";
});
bindCsvDropzone("cashflowPanel",importBankCsvFile);

document.getElementById("openImportDialog")?.addEventListener("click",()=>{
  ["modalBrokerStatus","modalBankStatus"].forEach(id=>{
    const el=document.getElementById(id);
    if(el)el.hidden=true;
  });
  document.getElementById("importDialog").showModal();
});
document.getElementById("modalBrokerPick")?.addEventListener("click",()=>{
  document.getElementById("brokerCsvFile").click();
});
document.getElementById("modalBankPick")?.addEventListener("click",()=>{
  document.getElementById("bankCsvFile").click();
});
bindCsvDropzone("modalBrokerDrop",importBrokerCsvFile);
bindCsvDropzone("modalBankDrop",importBankCsvFile);

const agentChatHistory=[];
let agentConfig={provider:"auto",model:"",baseUrl:"",hasApiKey:false,envConfigured:false};

function updateAgentEngineUi(activeLabel){
  const badge=document.getElementById("agentEngineBadge");
  if(!badge)return;
  if(activeLabel){
    badge.textContent=activeLabel;
    return;
  }
  if(agentConfig.provider==="local"){
    badge.textContent="Modo local";
  }else if(agentConfig.provider==="ollama"){
    badge.textContent=`Ollama${agentConfig.model?` · ${agentConfig.model}`:""}`;
  }else if(agentConfig.hasApiKey||agentConfig.envConfigured){
    const name=agentConfig.provider==="auto"?"IA conectada":agentConfig.provider==="gemini"?"Gemini":"OpenAI";
    badge.textContent=`${name}${agentConfig.model?` · ${agentConfig.model}`:""}`;
  }else{
    badge.textContent="Modo local";
  }
}

async function refreshAgentConfig(){
  try{
    const response=await fetch("/api/agent/config",{credentials:"same-origin"});
    if(!response.ok)return;
    agentConfig=await readApiJson(response);
    updateAgentEngineUi();
  }catch{}
}

function buildAgentFinancialSummary(){
  const invested=state.positions.reduce((sum,p)=>sum+value(p),0);
  const investedCost=state.positions.reduce((sum,p)=>sum+cost(p),0);
  const liquidity=availableLiquidity();
  const today=new Date();
  const monthKey=`${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,"0")}`;
  const monthTxs=state.transactions.filter(t=>isPersonalCashflowMovement(t)&&t.date?.slice(0,7)===monthKey);
  const monthTotals=personalCashflowTotals(monthTxs);
  const allTotals=personalCashflowTotals();
  const monthExpensesByCategory=currentMonthExpenseByCategory();
  const budgets=Object.entries(state.budgets||{}).map(([category,limit])=>({
    category,
    limit:Number(limit),
    spentThisMonth:Number((monthExpensesByCategory[category]||0).toFixed(2))
  }));
  return {
    netWorthEur:Number((invested+liquidity).toFixed(2)),
    investedEur:Number(invested.toFixed(2)),
    investedCostEur:Number(investedCost.toFixed(2)),
    unrealizedReturnPct:Number(pct(invested,investedCost).toFixed(2)),
    liquidity:{
      totalEur:Number(liquidity.toFixed(2)),
      manualCashEur:Number(state.cash.toFixed(2)),
      bankCashEur:Number(bankCashBalance().toFixed(2)),
      brokerCashEur:Number(tradeRepublicCashBalance().toFixed(2))
    },
    positions:state.positions.map(p=>({
      name:p.name,
      ticker:friendlyTicker(p),
      type:p.type,
      broker:positionBrokerLabel(p)||"Sin asignar",
      valueEur:Number(value(p).toFixed(2)),
      weightPct:invested?Number((value(p)/invested*100).toFixed(1)):0,
      returnPct:Number(pct(value(p),cost(p)).toFixed(2))
    })).sort((a,b)=>b.valueEur-a.valueEur),
    cashflowAllTime:{incomeEur:Number(allTotals.income.toFixed(2)),expenseEur:Number(allTotals.expense.toFixed(2)),netEur:Number(allTotals.net.toFixed(2))},
    cashflowCurrentMonth:{month:monthKey,incomeEur:Number(monthTotals.income.toFixed(2)),expenseEur:Number(monthTotals.expense.toFixed(2)),netEur:Number(monthTotals.net.toFixed(2)),expensesByCategory:monthExpensesByCategory},
    budgets,
    recentPersonalMovements:state.transactions.filter(isPersonalCashflowMovement).slice().sort((a,b)=>b.date.localeCompare(a.date)).slice(0,25).map(t=>({date:t.date,category:t.category,type:t.type,amountEur:t.amount,description:t.description}))
  };
}

function appendChatMessage(role,text){
  const message=document.createElement("div");
  message.className=`message ${role}`;
  message.textContent=text;
  document.getElementById("chatMessages").appendChild(message);
  return message;
}

function answerAgentLocal(question){
  const query=normalizeHeader(question);
  const invested=state.positions.reduce((sum,position)=>sum+value(position),0);
  const investedCost=state.positions.reduce((sum,position)=>sum+cost(position),0);
  const result=invested-investedCost;
  const brokerCash=tradeRepublicCashBalance();
  const liquidity=availableLiquidity();
  const netWorth=invested+liquidity;
  const totals=personalCashflowTotals();
  const today=new Date();
  const monthKey=`${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,"0")}`;
  const monthTransactions=state.transactions.filter(transaction=>
    isPersonalCashflowMovement(transaction)&&transaction.date?.slice(0,7)===monthKey
  );
  const monthTotals=personalCashflowTotals(monthTransactions);
  const matchingPosition=state.positions.find(position=>{
    const symbol=normalizeHeader(position.symbol);
    const name=normalizeHeader(position.name);
    const ticker=normalizeHeader(friendlyTicker(position));
    return (symbol&&query.includes(symbol))||(name&&query.includes(name))||(ticker&&query.includes(ticker));
  });
  let answer;

  if(matchingPosition){
    const positionValue=value(matchingPosition);
    const positionCost=cost(matchingPosition);
    const dailyChange=matchingPosition.quoteStatus==="live"&&Number.isFinite(Number(matchingPosition.change))
      ?`\nCambio diario: ${formatPct(Number(matchingPosition.change))}.`
      :"";
    const brokerInfo=positionBrokerLabel(matchingPosition)?`\n• Bróker: ${positionBrokerLabel(matchingPosition)}`:"";
    answer=`${matchingPosition.name} (${friendlyTicker(matchingPosition)}):${brokerInfo}\n• Cantidad: ${effectiveQuantity(matchingPosition).toLocaleString("es-ES",{maximumFractionDigits:6})}\n• Cotización: ${euroExact.format(matchingPosition.price)}\n• Valor actual: ${euroExact.format(positionValue)}\n• Coste estimado: ${euroExact.format(positionCost)}\n• Resultado: ${euroExact.format(positionValue-positionCost)} (${formatPct(pct(positionValue,positionCost))})${dailyChange}`;
  }else if(/liquidez|efectivo|saldo|cash|disponible|trade republic|broker/.test(query)){
    answer=`Liquidez total estimada: ${euroExact.format(liquidity)}.\n• Saldo manual fuera de brókers: ${euroExact.format(state.cash)}\n• Saldo en brókers estimado: ${euroExact.format(brokerCash)}\n\nEl saldo en brókers se calcula con los movimientos importados: transferencias, compras/ventas y otros apuntes reconocidos.`;
  }else if(/gasto|compras|desembolso|presupuesto|recortar/.test(query)){
    const selectedExpenses=query.includes("mes")||query.includes("presupuesto")
      ?monthTransactions.filter(transaction=>transaction.type==="expense")
      :state.transactions.filter(transaction=>isPersonalCashflowMovement(transaction)&&transaction.type==="expense");
    const expenseTotal=selectedExpenses.reduce((sum,transaction)=>sum+Number(transaction.amount||0),0);
    const period=query.includes("mes")||query.includes("presupuesto")?"este mes":"todo el historial";
    if(!selectedExpenses.length){
      answer=`No hay gastos personales registrados para ${period}.`;
    }else{
      const byCategory={};
      selectedExpenses.forEach(transaction=>{
        const category=transaction.category||"Sin categoría";
        byCategory[category]=(byCategory[category]||0)+Number(transaction.amount||0);
      });
      const categories=Object.entries(byCategory).sort((a,b)=>b[1]-a[1]).slice(0,5)
        .map(([category,amount])=>{
          const limit=state.budgets?.[category];
          return `• ${category}: ${euroExact.format(amount)}${limit?` / ${euroExact.format(limit)} (${(amount/limit*100).toFixed(0)}%)`:""}`;
        }).join("\n");
      answer=`Gastos personales (${period}): ${euroExact.format(expenseTotal)} en ${selectedExpenses.length} movimientos.\n${categories}`;
    }
  }else if(/ingreso|ahorro|ahorrar|plan/.test(query)){
    const isMonth=query.includes("mes");
    const summary=isMonth?monthTotals:totals;
    const period=isMonth?"este mes":"todo el historial";
    const savingsRate=summary.income?`${(summary.net/summary.income*100).toFixed(1).replace(".",",")} %`:"sin ingresos personales registrados";
    answer=`Flujo personal (${period}):\n• Ingresos: ${euroExact.format(summary.income)}\n• Gastos: ${euroExact.format(summary.expense)}\n• Neto: ${euroExact.format(summary.net)}\n• Tasa de ahorro sobre ingresos: ${savingsRate}`;
  }else if(/cartera|posicion|activo|rentabilidad|rendimiento|diversificacion|riesgo|patrimonio/.test(query)){
    const topPositions=[...state.positions].sort((a,b)=>value(b)-value(a)).slice(0,5);
    const concentration=invested?`${(value(topPositions[0]||{})/invested*100).toFixed(1).replace(".",",")} %`:"—";
    const holdings=topPositions.length
      ?topPositions.map(position=>`• ${friendlyTicker(position)}: ${euroExact.format(value(position))} · ${formatPct(pct(value(position),cost(position)))}`).join("\n")
      :"• No hay posiciones registradas.";
    answer=`Resumen de cartera:\n• Inversiones: ${euroExact.format(invested)}\n• Liquidez total: ${euroExact.format(liquidity)}\n• Patrimonio estimado: ${euroExact.format(netWorth)}\n• Resultado de inversiones: ${euroExact.format(result)} (${formatPct(pct(invested,investedCost))})\n• Peso de la mayor posición: ${concentration}\n\nPrincipales posiciones:\n${holdings}`;
  }else if(/hola|ayuda|que puedes|como funciona/.test(query)){
    answer="Puedo analizar tu cartera, liquidez, gastos por categoría y presupuestos. Configura Gemini, OpenAI u Ollama en «⚙ Ajustes IA» para respuestas inteligentes multi-turno.";
  }else{
    answer="No he reconocido esa consulta en modo local. Configura una API en «⚙ Ajustes IA» para preguntas abiertas, o pregúntame por cartera, liquidez, gastos o presupuestos.";
  }
  return answer;
}

async function answerAgent(prompt){
  const question=String(prompt||"").trim();
  if(!question)return;
  appendChatMessage("user",question);
  agentChatHistory.push({role:"user",text:question});
  const chatBox=document.getElementById("chatMessages");
  const pending=appendChatMessage("agent","Analizando tus datos…");
  chatBox.scrollTop=chatBox.scrollHeight;

  let reply="";
  try{
    const response=await fetch("/api/agent",{
      method:"POST",
      credentials:"same-origin",
      headers:{"Content-Type":"application/json","X-CSRF-Token":csrfToken},
      body:JSON.stringify({messages:agentChatHistory.slice(-12),summary:buildAgentFinancialSummary()})
    });
    const data=await readApiJson(response);
    if(response.ok&&!data.fallback&&data.reply){
      reply=data.reply;
      updateAgentEngineUi(`${data.provider}${data.model?` · ${data.model}`:""}`);
    }else{
      reply=answerAgentLocal(question);
      if(data?.error)reply+=`\n\n(Modo local · ${data.error})`;
    }
  }catch{
    reply=answerAgentLocal(question);
  }
  pending.textContent=reply;
  agentChatHistory.push({role:"agent",text:reply});
  chatBox.scrollTop=chatBox.scrollHeight;
}

document.getElementById("addBudgetButton")?.addEventListener("click",()=>{
  const form=document.getElementById("budgetForm");
  form.reset();
  document.getElementById("budgetDialog").showModal();
});
document.getElementById("budgetForm")?.addEventListener("submit",async e=>{
  e.preventDefault();
  const f=new FormData(e.currentTarget);
  const category=String(f.get("category")||"").trim();
  const limit=Number(f.get("limit"));
  if(!category||!Number.isFinite(limit)||limit<=0)return;
  state.budgets[category]=limit;
  await save();
  e.currentTarget.closest("dialog").close();
  render();
});
document.getElementById("clearChatButton")?.addEventListener("click",()=>{
  agentChatHistory.length=0;
  document.getElementById("chatMessages").innerHTML='<div class="message agent">Conversación reiniciada. Pregúntame por tu cartera, gastos o presupuestos.</div>';
});
document.getElementById("passwordForm").addEventListener("submit",async e=>{
  e.preventDefault();
  const message=document.getElementById("passwordMessage");
  const formData=new FormData(e.currentTarget);
  const currentPassword=String(formData.get("currentPassword")||"");
  const newPassword=String(formData.get("newPassword")||"");
  if(newPassword.length<8){message.textContent="La nueva contraseña debe tener al menos 8 caracteres.";return;}
  if(newPassword!==String(formData.get("confirmPassword")||"")){message.textContent="Las contraseñas nuevas no coinciden.";return;}
  message.textContent="Guardando…";
  try{
    const response=await fetch("/api/auth/change-password",{
      method:"POST",
      credentials:"same-origin",
      headers:{"Content-Type":"application/json","X-CSRF-Token":csrfToken},
      body:JSON.stringify({currentPassword,newPassword})
    });
    const result=await readApiJson(response);
    if(!response.ok){message.textContent=result.error||"No se pudo cambiar la contraseña.";return;}
    message.textContent="Contraseña cambiada. Tus otras sesiones se han cerrado.";
    setTimeout(()=>document.getElementById("passwordDialog").close(),1200);
  }catch(error){
    message.textContent=error.message||"No se pudo cambiar la contraseña.";
  }
});
document.getElementById("openAgentSettings")?.addEventListener("click",async()=>{
  await refreshAgentConfig();
  const form=document.getElementById("agentSettingsForm");
  form.elements.provider.value=agentConfig.provider||"auto";
  form.elements.model.value=agentConfig.model||"";
  form.elements.apiKey.value="";
  form.elements.baseUrl.value=agentConfig.baseUrl||"";
  document.getElementById("agentKeyHint").textContent=agentConfig.hasApiKey
    ?"Ya hay una API key guardada en tu servidor local."
    :agentConfig.envConfigured
      ?"Se usará la API key configurada por variable de entorno si no indicas otra."
      :"Sin API key guardada: se usará el modo local hasta que configures una (o uses Ollama).";
  document.getElementById("agentSettingsDialog").showModal();
});
document.getElementById("clearAgentKeyButton")?.addEventListener("click",async()=>{
  const response=await fetch("/api/agent/config",{
    method:"PUT",
    credentials:"same-origin",
    headers:{"Content-Type":"application/json","X-CSRF-Token":csrfToken},
    body:JSON.stringify({provider:document.getElementById("agentSettingsForm").elements.provider.value,clearApiKey:true})
  });
  if(response.ok){
    agentConfig=await readApiJson(response);
    updateAgentEngineUi();
    document.getElementById("agentKeyHint").textContent="Clave eliminada.";
  }
});
document.getElementById("agentSettingsForm")?.addEventListener("submit",async e=>{
  e.preventDefault();
  const f=new FormData(e.currentTarget);
  const payload={
    provider:String(f.get("provider")||"auto"),
    model:String(f.get("model")||"").trim(),
    apiKey:String(f.get("apiKey")||"").trim(),
    baseUrl:String(f.get("baseUrl")||"").trim()
  };
  const response=await fetch("/api/agent/config",{
    method:"PUT",
    credentials:"same-origin",
    headers:{"Content-Type":"application/json","X-CSRF-Token":csrfToken},
    body:JSON.stringify(payload)
  });
  const result=await readApiJson(response);
  if(!response.ok){
    document.getElementById("agentKeyHint").textContent=result.error||"No se pudieron guardar los ajustes.";
    return;
  }
  agentConfig=result;
  updateAgentEngineUi();
  e.currentTarget.closest("dialog").close();
});
document.getElementById("chatForm").addEventListener("submit",e=>{e.preventDefault();const input=document.getElementById("chatInput");if(input.value.trim()){answerAgent(input.value.trim());input.value="";}});
document.querySelectorAll("[data-prompt]").forEach(b=>b.addEventListener("click",()=>answerAgent(b.dataset.prompt)));

document.getElementById("positionSearch").addEventListener("input",renderPositions);
document.getElementById("transactionSearch").addEventListener("input",renderCashflow);
document.getElementById("transactionPeriod").addEventListener("change",renderCashflow);
document.getElementById("transactionType").addEventListener("change",renderCashflow);
document.getElementById("transactionCategoryCheckboxes").addEventListener("change",event=>{
  if(!event.target.matches("input[data-category-index]"))return;
  const categories=transactionCategories();
  const checkedCategories=[...document.querySelectorAll("#transactionCategoryCheckboxes input:checked")]
    .map(input=>categories[Number(input.value)])
    .filter(Boolean);
  selectedTransactionCategories=checkedCategories.length===categories.length?null:new Set(checkedCategories);
  renderCashflow();
});
document.getElementById("selectAllTransactionCategories").addEventListener("click",()=>{
  selectedTransactionCategories=null;
  renderCashflow();
});
document.getElementById("clearTransactionCategories").addEventListener("click",()=>{
  selectedTransactionCategories=new Set();
  renderCashflow();
});
document.getElementById("cashflowPrevious").addEventListener("click",()=>{
  cashflowMonthOffset=Math.min(cashflowMonthOffset+6,maxCashflowMonthOffset());
  renderCashflow();
});
document.getElementById("cashflowNext").addEventListener("click",()=>{
  cashflowMonthOffset=Math.max(0,cashflowMonthOffset-6);
  renderCashflow();
});

function showAuthMessage(message,success=false){
  const element=document.getElementById("authMessage");
  element.textContent=message;
  element.classList.toggle("success",success);
}
function setAuthMode(mode){
  const registering=mode==="register";
  document.getElementById("loginForm").hidden=registering;
  document.getElementById("registerForm").hidden=!registering;
  document.getElementById("authTitle").textContent=registering?"Crear tu cuenta":"Inicia sesión";
  document.getElementById("authModeButton").textContent=registering?"¿Ya tienes una cuenta? Iniciar sesión":"¿Nuevo por aquí? Crear una cuenta";
  showAuthMessage("");
}
const profileButton=document.getElementById("profileButton");
const profileMenu=document.getElementById("profileMenu");
function setProfileMenuOpen(open){
  if(!profileButton||!profileMenu)return;
  profileMenu.hidden=!open;
  profileButton.setAttribute("aria-expanded",String(open));
}
if(profileButton&&profileMenu){
  profileButton.addEventListener("click",event=>{
    event.stopPropagation();
    setProfileMenuOpen(profileMenu.hidden);
  });
  profileMenu.addEventListener("click",async event=>{
    const item=event.target.closest("[data-profile-action]");
    if(!item)return;
    const action=item.dataset.profileAction;
    setProfileMenuOpen(false);
    if(action==="theme")toggleTheme();
    else if(action==="privacy")togglePrivacyMode();
    else if(action==="cash"){
      document.querySelector("#cashForm [name=cash]").value=state.cash;
      document.getElementById("cashDialog").showModal();
    }else if(action==="password"){
      document.getElementById("passwordForm").reset();
      document.getElementById("passwordMessage").textContent="";
      document.getElementById("passwordDialog").showModal();
    }else if(action==="refresh"){
      await refreshQuotes();
    }else if(action==="logout"){
      await performLogout();
    }
  });
  document.addEventListener("click",event=>{
    if(!profileMenu.hidden&&!event.target.closest("#profileMenuWrap"))setProfileMenuOpen(false);
  });
  document.addEventListener("keydown",event=>{
    if(event.key==="Escape"&&!profileMenu.hidden){
      setProfileMenuOpen(false);
      profileButton.focus();
    }
  });
}

function lockApplication(message=""){
  setProfileMenuOpen(false);
  cashflowMonthOffset=0;
  selectedTransactionCategories=null;
  Object.assign(state,{cash:0,bankBalances:{},budgets:{},positions:[],transactions:[],tradeEvents:[],importedRows:[]});
  agentChatHistory.length=0;
  currentUser=null;
  csrfToken="";
  historicalCache={};
  activeDetailPosition=null;
  document.querySelectorAll("dialog").forEach(dialog=>dialog.close());
  document.querySelectorAll("dialog form").forEach(form=>form.reset());
  document.getElementById("positionSearch").value="";
  document.getElementById("transactionSearch").value="";
  document.getElementById("transactionType").value="all";
  document.getElementById("transactionCategoryFilter").open=false;
  document.getElementById("profileName").textContent="Mi cuenta";
  document.getElementById("profileEmail").textContent="Espacio privado";
  document.getElementById("profileMenuName").textContent="Mi cuenta";
  document.getElementById("profileMenuEmail").textContent="Espacio privado";
  document.getElementById("profileInitials").textContent="FC";
  document.getElementById("chatMessages").innerHTML='<div class="message agent">Hola. Puedo consultar tus activos, rendimiento, liquidez estimada en tus brókers e ingresos/gastos personales. Pregúntame algo concreto; no es asesoramiento financiero.</div>';
  document.getElementById("appShell").hidden=true;
  document.getElementById("authGate").hidden=false;
  document.getElementById("loginForm").reset();
  document.getElementById("registerForm").reset();
  render();
  setAuthMode("login");
  if(message)showAuthMessage(message);
}
function setAuthenticatedUser(user){
  currentUser=user;
  const email=user.email||"Espacio privado";
  document.getElementById("profileName").textContent=user.name;
  document.getElementById("profileEmail").textContent=email;
  document.getElementById("profileMenuName").textContent=user.name;
  document.getElementById("profileMenuEmail").textContent=email;
  document.getElementById("profileInitials").textContent=user.name.split(/\s+/).filter(Boolean).slice(0,2).map(part=>part[0]).join("").toUpperCase();
  document.getElementById("pageTitle").textContent=`${greeting()}, ${user.name}`;
  historicalCache=load(userStorageKey("historicalCache"),{});
}
async function bootstrapAuth(){
  try{
    const response=await fetch("/api/auth/me",{credentials:"same-origin"});
    if(response.status===401){
      lockApplication();
      return;
    }
    const auth=await readApiJson(response);
    if(!response.ok)throw new Error(auth.error||"No se pudo validar la sesión.");
    if(auth.authenticated===false){
      lockApplication();
      return;
    }
    setAuthenticatedUser(auth.user);
    csrfToken=auth.csrfToken;
    document.getElementById("authGate").hidden=true;
    document.getElementById("appShell").hidden=false;
    showAuthMessage("");
    await initializePersistence(auth);
    refreshAgentConfig();
  }catch(error){
    lockApplication(`No se pudo cargar tu espacio: ${error.message}`);
    console.error("No se pudo iniciar la sesión de Finance Copilot.",error);
  }
}
async function submitAuthForm(form,path){
  const button=form.querySelector("button[type=submit]");
  button.disabled=true;
  showAuthMessage("Conectando…");
  const payload=Object.fromEntries(new FormData(form).entries());
  try{
    const response=await fetch(path,{
      method:"POST",
      credentials:"same-origin",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify(payload)
    });
    const result=await readApiJson(response);
    if(!response.ok)throw new Error(result.error||"No se pudo iniciar sesión.");
    await bootstrapAuth();
  }catch(error){
    showAuthMessage(error.message);
  }finally{
    button.disabled=false;
  }
}
document.getElementById("loginForm").addEventListener("submit",event=>{
  event.preventDefault();
  submitAuthForm(event.currentTarget,"/api/auth/login");
});
document.getElementById("registerForm").addEventListener("submit",event=>{
  event.preventDefault();
  submitAuthForm(event.currentTarget,"/api/auth/register");
});
document.getElementById("authModeButton").addEventListener("click",()=>{
  setAuthMode(document.getElementById("registerForm").hidden?"register":"login");
});
async function performLogout(){
  try{
    const response=await fetch("/api/auth/logout",{
      method:"POST",
      credentials:"same-origin",
      headers:{"X-CSRF-Token":csrfToken}
    });
    const result=await readApiJson(response);
    if(!response.ok)throw new Error(result.error||"No se pudo cerrar sesión.");
    lockApplication("Has cerrado sesión.");
  }catch(error){
    if(error.message.includes("caducado"))lockApplication("La sesión ha caducado. Inicia sesión de nuevo.");
    else setStorageStatus(error.message,true);
  }
}
document.getElementById("logoutButton").addEventListener("click",performLogout);

document.getElementById("dateLabel").textContent=new Date().toLocaleDateString("es-ES",{weekday:"long",day:"2-digit",month:"long"}).toUpperCase();
window.addEventListener("resize",()=>requestAnimationFrame(()=>{drawChart();drawPortfolioValueChart();drawReturnChart();if(document.getElementById("assetDetailDialog").open)drawDetailChart();}));
document.body.classList.toggle("privacy-mode",privacyMode);
updatePrivacyButton();
setRangeControls();
setAuthMode("login");
bootstrapAuth();
setInterval(refreshQuotes,5*60*1000);
