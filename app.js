const euro = new Intl.NumberFormat("es-ES", { style:"currency", currency:"EUR", maximumFractionDigits:0 });
const euroExact = new Intl.NumberFormat("es-ES", { style:"currency", currency:"EUR", maximumFractionDigits:2 });

const defaults = {
  cash:18450,
  positions:[
    {symbol:"AAPL",name:"Apple",quantity:24,avgCost:145,type:"stocks",price:232.14,change:1.2},
    {symbol:"MSFT",name:"Microsoft",quantity:12,avgCost:325,type:"stocks",price:515.68,change:.8},
    {symbol:"VUSA",name:"Vanguard S&P 500",quantity:38,avgCost:72,type:"etf",price:91.42,change:.4},
    {symbol:"BTC",name:"Bitcoin",quantity:.085,avgCost:38000,type:"crypto",price:88420,change:2.1},
    {symbol:"EURUSD",name:"Euro / Dólar",quantity:1200,avgCost:1.05,type:"cash",price:1.157,change:.1}
  ],
  transactions:[
    {id:1,date:"2026-11-20",description:"Nómina",category:"Trabajo",type:"income",amount:3200},
    {id:2,date:"2026-11-18",description:"Alquiler",category:"Vivienda",type:"expense",amount:980},
    {id:3,date:"2026-11-15",description:"Compra supermercado",category:"Alimentación",type:"expense",amount:126},
    {id:4,date:"2026-11-12",description:"Transferencia de ahorro",category:"Ahorro",type:"expense",amount:500},
    {id:5,date:"2026-11-08",description:"Freelance",category:"Extra",type:"income",amount:480}
  ]
};

function load(key,fallback){ try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; } }
const state = {
  cash:defaults.cash,
  positions:load("financeCopilotPositions",defaults.positions),
  transactions:load("financeCopilotTransactions",defaults.transactions)
};

function save(){ localStorage.setItem("financeCopilotPositions",JSON.stringify(state.positions)); localStorage.setItem("financeCopilotTransactions",JSON.stringify(state.transactions)); }
function value(p){ return p.quantity*p.price; }
function cost(p){ return p.quantity*p.avgCost; }
function pct(a,b){ return b ? ((a-b)/b)*100 : 0; }
function formatPct(n){ return `${n>=0?"+":""}${n.toFixed(2).replace(".",",")} %`; }

function renderSummary(){
  const invested=state.positions.reduce((s,p)=>s+value(p),0);
  const investedCost=state.positions.reduce((s,p)=>s+cost(p),0);
  const pnl=invested-investedCost;
  const net=invested+state.cash;
  document.getElementById("netWorth").textContent=euro.format(net);
  document.getElementById("investedValue").textContent=euro.format(invested);
  document.getElementById("cashValue").textContent=euro.format(state.cash);
  document.getElementById("returnValue").textContent=euro.format(pnl);
  document.getElementById("returnChange").textContent=formatPct(pct(invested,investedCost));
  document.getElementById("returnChange").className=pnl>=0?"green":"negative";
  document.getElementById("allocationTotal").textContent=euro.format(net);
  document.getElementById("agentReturn").textContent=formatPct(pct(invested,investedCost));
}

function renderPositions(){
  const top=[...state.positions].sort((a,b)=>value(b)-value(a)).slice(0,4);
  document.getElementById("topPositions").innerHTML=top.map(p=>{
    const pnl=pct(value(p),cost(p));
    return `<tr><td><div class="asset-cell"><span class="asset-logo">${p.symbol.slice(0,4)}</span><span class="asset-name"><strong>${p.name}</strong><small>${p.symbol}</small></span></div></td><td>${euroExact.format(p.price)}</td><td>${euro.format(value(p))}</td><td class="${pnl>=0?"positive":"negative"}">${formatPct(pnl)}</td></tr>`;
  }).join("");
  document.getElementById("portfolioTable").innerHTML=state.positions.map((p,i)=>{
    const pnl=pct(value(p),cost(p));
    return `<tr><td><div class="asset-cell"><span class="asset-logo">${p.symbol.slice(0,4)}</span><span class="asset-name"><strong>${p.name}</strong><small>${p.symbol} · ${p.type}</small></span></div></td><td>${p.quantity}</td><td>${euroExact.format(p.avgCost)}</td><td>${euroExact.format(p.price)}</td><td><strong>${euro.format(value(p))}</strong></td><td class="${pnl>=0?"positive":"negative"}">${euro.format(value(p)-cost(p))} (${formatPct(pnl)})</td><td><button class="delete-button" data-delete-position="${i}" title="Eliminar">×</button></td></tr>`;
  }).join("");
  document.getElementById("portfolioCount").textContent=`${state.positions.length} posiciones`;
}

function renderCashflow(){
  const income=state.transactions.filter(t=>t.type==="income").reduce((s,t)=>s+t.amount,0);
  const expense=state.transactions.filter(t=>t.type==="expense").reduce((s,t)=>s+t.amount,0);
  const saving=income-expense;
  document.getElementById("incomeTotal").textContent=euro.format(income);
  document.getElementById("expenseTotal").textContent=euro.format(expense);
  document.getElementById("savingsTotal").textContent=euro.format(saving);
  document.getElementById("agentSavings").textContent=income?`${(saving/income*100).toFixed(1).replace(".",",")} %`:"0 %";
  document.getElementById("transactionsTable").innerHTML=[...state.transactions].sort((a,b)=>b.date.localeCompare(a.date)).map(t=>`<tr><td>${new Date(t.date+"T00:00").toLocaleDateString("es-ES",{day:"2-digit",month:"short"})}</td><td><strong>${escapeHtml(t.description)}</strong></td><td><span class="tag">${escapeHtml(t.category)}</span></td><td><span class="tag ${t.type}">${t.type==="income"?"Ingreso":"Gasto"}</span></td><td class="${t.type==="income"?"positive":""}"><strong>${t.type==="income"?"+":"-"}${euro.format(t.amount)}</strong></td><td><button class="delete-button" data-delete-transaction="${state.transactions.indexOf(t)}" title="Eliminar">×</button></td></tr>`).join("");
  const labels=["Jun","Jul","Ago","Sep","Oct","Nov"];
  const incomes=[2800,2950,3100,3010,income];
  const expenses=[2100,2250,2180,2500,expense];
  const max=Math.max(...incomes,...expenses);
  document.getElementById("cashBars").innerHTML=labels.map((m,i)=>`<div class="month-bars"><div class="bar income" style="height:${incomes[i]/max*100}%;min-height:3px"></div><div class="bar expense" style="height:${expenses[i]/max*100}%;min-height:3px"></div><span class="month-label">${m}</span></div>`).join("");
}

function renderAllocation(){
  const categories={stocks:0,etf:0,crypto:0,cash:0};
  state.positions.forEach(p=>{ categories[p.type]=(categories[p.type]||0)+value(p); });
  categories.cash+=state.cash;
  const labels={stocks:"Acciones",etf:"ETF",crypto:"Cripto",cash:"Liquidez"};
  const colors={stocks:"#1b9a69",etf:"#75a9df",crypto:"#d69a50",cash:"#ced6d1"};
  const total=Object.values(categories).reduce((a,b)=>a+b,0)||1;
  let cursor=0,parts=[];
  Object.entries(categories).forEach(([key,v])=>{ const start=cursor; cursor+=v/total*100; if(v>0) parts.push(`${colors[key]} ${start}% ${cursor}%`); });
  document.getElementById("allocationDonut").style.background=`conic-gradient(${parts.join(",")})`;
  document.getElementById("allocationLegend").innerHTML=Object.entries(categories).filter(([,v])=>v>0).map(([key,v])=>`<div class="legend-row"><span class="legend-dot" style="background:${colors[key]}"></span><span>${labels[key]}</span><strong>${(v/total*100).toFixed(0)}%</strong></div>`).join("");
  const largest=Object.entries(categories).sort((a,b)=>b[1]-a[1])[0];
  document.getElementById("agentConcentration").textContent=largest?`${labels[largest[0]]} · ${(largest[1]/total*100).toFixed(0)} %`:"Sin datos";
}

function drawChart(){
  const canvas=document.getElementById("wealthChart");
  const rect=canvas.getBoundingClientRect(); if(!rect.width)return;
  const dpr=window.devicePixelRatio||1;
  canvas.width=rect.width*dpr; canvas.height=rect.height*dpr;
  const ctx=canvas.getContext("2d"); ctx.scale(dpr,dpr);
  const w=rect.width,h=rect.height;
  ctx.clearRect(0,0,w,h);ctx.strokeStyle="#edf0ed";ctx.lineWidth=1;
  for(let i=0;i<5;i++){const y=15+i*(h-35)/4;ctx.beginPath();ctx.moveTo(38,y);ctx.lineTo(w,y);ctx.stroke();}
  ctx.fillStyle="#a0aaa4";ctx.font="9px Segoe UI";
  ["€90k","€80k","€70k","€60k","€50k"].forEach((label,i)=>ctx.fillText(label,0,19+i*(h-35)/4));
  const values=[.77,.79,.76,.81,.80,.83,.82,.87,.85,.91,.89,.96];
  const points=values.map((v,i)=>({x:40+i*(w-50)/(values.length-1),y:h-25-v*(h-45)}));
  ctx.beginPath();points.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.lineTo(points.at(-1).x,h-20);ctx.lineTo(points[0].x,h-20);ctx.closePath();
  const grad=ctx.createLinearGradient(0,20,0,h);grad.addColorStop(0,"rgba(27,154,105,.18)");grad.addColorStop(1,"rgba(27,154,105,0)");
  ctx.fillStyle=grad;ctx.fill();
  ctx.beginPath();points.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.strokeStyle="#1b9a69";ctx.lineWidth=2;ctx.stroke();
  ["Dic","Ene","Feb","Mar","Abr","May","Jun","Jul","Ago","Sep","Oct","Nov"].forEach((m,i)=>ctx.fillText(m,36+i*(w-50)/11,h-5));
}

async function refreshQuotes(){
  const status=document.getElementById("marketStatus"),dot=document.getElementById("marketDot");
  status.textContent="Actualizando cotizaciones…";let live=0;
  try{
    const ids=state.positions.filter(p=>p.type==="crypto").map(p=>p.symbol==="BTC"?"bitcoin":p.symbol.toLowerCase()).join(",");
    if(ids){const r=await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=eur&include_24hr_change=true`);if(r.ok){const data=await r.json();state.positions.forEach(p=>{if(p.type==="crypto"){const id=p.symbol==="BTC"?"bitcoin":p.symbol.toLowerCase();if(data[id]?.eur){p.price=data[id].eur;p.change=data[id].eur_24h_change||0;live++;}}});}}
  }catch{}
  try{
    const r=await fetch("https://open.er-api.com/v6/latest/EUR");if(r.ok){const data=await r.json();state.positions.forEach(p=>{if(p.symbol==="EURUSD"&&data.rates?.USD){p.price=data.rates.USD;p.change=0;live++;}});}
  }catch{}
  status.textContent=live?`Cotizaciones reales · ${live} activos`:"Cotizaciones locales";
  dot.style.background=live?"#36b779":"#d69a50";render();
}

function escapeHtml(value){ const el=document.createElement("span");el.textContent=value;return el.innerHTML; }
function render(){renderSummary();renderPositions();renderCashflow();renderAllocation();requestAnimationFrame(drawChart);}
function switchView(view){
  document.querySelectorAll(".view").forEach(v=>v.classList.remove("active"));
  document.getElementById(`${view}View`).classList.add("active");
  document.querySelectorAll(".nav").forEach(n=>n.classList.toggle("active",n.dataset.view===view));
  document.getElementById("pageTitle").textContent={overview:"Buenos días, Hector",portfolio:"Mi cartera",cashflow:"Flujos de dinero",agent:"Agente financiero"}[view];
  if(view==="overview")requestAnimationFrame(drawChart);
}

document.querySelectorAll(".nav").forEach(b=>b.addEventListener("click",()=>switchView(b.dataset.view)));
document.querySelectorAll("[data-go]").forEach(b=>b.addEventListener("click",()=>switchView(b.dataset.go)));
document.getElementById("refreshButton").addEventListener("click",refreshQuotes);
document.getElementById("addPosition").addEventListener("click",()=>document.getElementById("positionDialog").showModal());
document.getElementById("newTransaction").addEventListener("click",()=>{document.querySelector("#transactionForm [name=date]").value=new Date().toISOString().slice(0,10);document.getElementById("transactionDialog").showModal();});

document.getElementById("positionForm").addEventListener("submit",e=>{
  e.preventDefault();const f=new FormData(e.currentTarget);
  state.positions.push({symbol:f.get("symbol").trim().toUpperCase(),name:f.get("name").trim(),quantity:Number(f.get("quantity")),avgCost:Number(f.get("cost")),type:f.get("type"),price:Number(f.get("cost")),change:0});
  save();e.currentTarget.closest("dialog").close();e.currentTarget.reset();render();
});
document.getElementById("transactionForm").addEventListener("submit",e=>{
  e.preventDefault();const f=new FormData(e.currentTarget);
  state.transactions.push({id:Date.now(),description:f.get("description").trim(),amount:Number(f.get("amount")),date:f.get("date"),category:f.get("category").trim(),type:f.get("type")});
  save();e.currentTarget.closest("dialog").close();e.currentTarget.reset();render();
});
document.addEventListener("click",e=>{
  if(e.target.dataset.deletePosition!==undefined){state.positions.splice(Number(e.target.dataset.deletePosition),1);save();render();}
  if(e.target.dataset.deleteTransaction!==undefined){state.transactions.splice(Number(e.target.dataset.deleteTransaction),1);save();render();}
});

function answerAgent(prompt){
  const chat=document.getElementById("chatMessages");
  chat.insertAdjacentHTML("beforeend",`<div class="message user">${escapeHtml(prompt)}</div>`);
  const invested=state.positions.reduce((s,p)=>s+value(p),0),costTotal=state.positions.reduce((s,p)=>s+cost(p),0);
  const income=state.transactions.filter(t=>t.type==="income").reduce((s,t)=>s+t.amount,0),expense=state.transactions.filter(t=>t.type==="expense").reduce((s,t)=>s+t.amount,0);
  const pnl=pct(invested,costTotal).toFixed(1).replace(".",",");
  let answer;
  const text=prompt.toLowerCase();
  if(text.includes("cartera")||text.includes("posici"))answer=`Tu cartera vale ${euro.format(invested)} y tiene un resultado acumulado estimado de ${pnl} %. Revisa el peso de la posición más grande antes de nuevas aportaciones.`;
  else if(text.includes("gasto")||text.includes("anóm"))answer=`Este mes tienes ${euro.format(expense)} registrados en gastos. Empieza revisando vivienda, suscripciones y alimentación, que suelen concentrar costes recurrentes.`;
  else if(text.includes("ahorro")||text.includes("plan"))answer=`Con ingresos de ${euro.format(income)} y gastos de ${euro.format(expense)}, puedes ahorrar ${euro.format(income-expense)}. Automatiza el 20 % al cobrar y crea una reserva de liquidez.`;
  else answer=`He revisado tus datos: patrimonio estimado ${euro.format(invested+state.cash)}, rentabilidad acumulada ${pnl} % y ahorro neto ${euro.format(income-expense)}. Puedo profundizar en cartera, gastos o ahorro.`;
  chat.insertAdjacentHTML("beforeend",`<div class="message agent">${answer}</div>`);chat.scrollTop=chat.scrollHeight;
}
document.getElementById("chatForm").addEventListener("submit",e=>{e.preventDefault();const input=document.getElementById("chatInput");if(input.value.trim()){answerAgent(input.value.trim());input.value="";}});
document.querySelectorAll("[data-prompt]").forEach(b=>b.addEventListener("click",()=>answerAgent(b.dataset.prompt)));

document.getElementById("dateLabel").textContent=new Date().toLocaleDateString("es-ES",{weekday:"long",day:"2-digit",month:"long"}).toUpperCase();
window.addEventListener("resize",()=>requestAnimationFrame(drawChart));
render();
refreshQuotes();
