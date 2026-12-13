(() => {
  if (!document.body.classList.contains('books')) return;
  const screen = $('#screen'), session = $('#session');
  let user, data, org, wallet, currency, query = '', section = 'available', page = 0, busy = false, generation = 0;
  const book = () => location.hash === '#book';
  const money = (v, scale) => {
    const n = BigInt(v), digits = (n < 0n ? -n : n).toString().padStart(scale + 1, '0');
    return (n < 0n ? '−' : '') + BigInt(scale ? digits.slice(0, -scale) : digits).toLocaleString('en-US')
      + (scale ? '.' + digits.slice(-scale) : '');
  };
  const date = t => new Date(t).toLocaleString('zh-CN', {hour12:false});
  const labels = {purchase:'购入', reserve:'额度预留', release:'解除预留', settle:'结算', refund:'退款', adjustment:'调整', exchange:'兑换', posting:'记账'};
  const empty = msg => '<div class="empty">'+esc(msg)+'</div>';
  const options = (items, picked) => items.map(([key,name],i) =>
    '<option value="'+i+'" '+(key===picked?'selected':'')+'>'+esc(name)+'</option>').join('');
  const metric = (label, value) => '<div><small>'+label+'</small><strong>'+esc(value)+'</strong></div>';
  const table = (headers,rows) => '<div class="scroll"><table><thead><tr>'+headers.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+'</tbody></table></div>';
  function highlight(){
    document.querySelectorAll('nav a').forEach(a=>a.classList.toggle('selected',a.hash===(book()?'#book':'#services')));
  }
  function welcome(message=''){
    screen.innerHTML='<section class="welcome"><div><small>BIZIOPS &nbsp; / &nbsp; CATALOG</small><h1>'+
      (book()?'个人账本':'服务与账本')+'</h1><p>'+(book()?'查看每笔 Credit 的去向，核对可用余额和预留额度。':'切换组织，查看公开服务的收入、退款和平台费。<br>打开个人账本，逐笔核对 Credit 流水。')+
      '</p><button class="primary" id="enter">通过 User Hub 登录　↗</button><p role="status">'+esc(message)+'</p></div><img src="/register.svg" alt=""></section>';
    $('#enter').onclick=signIn;
  }
  function render(){
    highlight();
    if (!data) {if (!token()) welcome();return;}
    const memberships = user.memberships.filter(m=>m.status==='active');
    if(!memberships.some(m=>m.tenantRef===org)) org=memberships.find(m=>m.tenantRef===user.activeTenantRef)?.tenantRef || memberships[0]?.tenantRef;
    const wallets=data.wallets.filter(w=>w.ownerKind==='personal' && w.ownerRef===user.userId);
    const current=wallets.find(w=>w.id===wallet)||wallets[0];
    if(wallet!==current?.id){page=0;cursors=['start'];}
    wallet=current?.id;
    const choices=book()?wallets.map(w=>[w.id,w.unit]):memberships.map(m=>[m.tenantRef,m.displayName||m.tenantRef]);
    const items=org?data.services.filter(s=>s.org===org):[];
    screen.innerHTML='<div class="heading"><div><small>'+(book()?'GNUCASH　 /　 PERSONAL':'CATALOG　 /　 ORGANIZATION')+
      '</small><h1>'+(book()?'个人账本':'组织服务')+'</h1></div><div class="actions">'+
      (choices.length?'<label>'+(book()?'账户':'组织')+' <select id="pick">'+options(choices,book()?wallet:org)+'</select></label>':'')+
      '<button id="reload">↻ 刷新</button></div></div><div id="panel"></div><p class="stamp">GnuCash · '+esc(date(data.asOf))+' 更新　/　每 30 秒刷新</p>';
    if($('#pick')) $('#pick').onchange=e=>{
      const key=choices[Number(e.target.value)][0];
      if(book()) wallet=key; else org=key;
      currency=null;page=0;cursors=['start'];query='';render();
    };
    $('#reload').onclick=sync;
    if(book()) journal(current); else services(items);
  }
  let period, view=0, cursors=['start'];
  function reports(items){
    const periods=data.periods||[], box=$('#reports');
    if(!periods.length){box.innerHTML=empty('暂无成本分摊期间。');return;}
    const p=periods.find(x=>x.start===period)||periods[0];
    period=p.start;
    const local=t=>new Date(t).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,month:'numeric',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit'});
    const scoped=rows=>rows.filter(x=>x.org===org);
    const cells=values=>'<tr>'+values.map(v=>'<td>'+esc(String(v))+'</td>').join('')+'</tr>';
    const cny=v=>v==null?'—':Number(v).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:6});
    const tabs=['损益表','资产负债表','现金流量表'];
    box.innerHTML='<div class="line"><h2>经营报表</h2><select id="period" aria-label="期间（北京时间）">'+
      options(periods.map(x=>[x.start,local(x.start)+' – '+local(x.end)]),period)+'</select></div><div class="tabs">'+
      tabs.map((x,i)=>'<button aria-pressed="'+(view===i)+'">'+x+'</button>').join('')+'</div><div id="statement"></div>';
    $('#period').onchange=e=>{period=periods[e.target.value].start;reports(items);};
    box.querySelectorAll('button').forEach((b,i)=>b.onclick=()=>{view=i;reports(items);});
    let rows,head,note;
    if(view===0){
      head=['服务','分摊后损益','收入','退款','平台费','CPU','内存','网络','存储','核算状态'];
      const byRef=new Map(scoped(p.services).map(x=>[x.ref,x]));
      rows=items.map(s=>{
        const x=byRef.get(s.ref)||{}, a=x.cost?.amounts;
        const flags=[!a&&'未归集',x.rate==null&&'缺折算率',x.pending>0&&x.pending+' 笔待结算',
          ...(x.cost?.gaps||[]).map(g=>g==='unpriced-node'?'设备缺价':'存储覆盖不足')].filter(Boolean);
        return cells([s.name+(s.name===s.ref?'':' · '+s.ref),...[x.profit,x.gross,x.refunds,x.fees,
          ...['5110','5120','5160','5130'].map(k=>a?(a[k]??0):null)].map(cny),flags.join(' / ')||'已分摊']);
      });
      note='人民币元 · 北京时间 · 已结算收入按期初购入价折算，减退款、平台费及已归集成本。线路按 Pod 发送量分摊，存储按对象占用与卷申请量分摊。缺价或待结算时损益为暂估，共享开销另留。';
    }else if(view===1){
      head=['单位','可用资产','预留资产','期末净资产','期初净资产','期间变动'];
      rows=scoped(p.balances).map(b=>cells([b.unit,...['available','reserved','closing','opening','change'].map(k=>money(b[k],b.scale))]));
      note='组织 Credit 子账 · 期末净资产 = 可用 + 预留 = 期初 + 期间变动。仅列已记录的额度资产，不覆盖企业其他资产或负债。';
    }else{
      head=['币种','期初','流入','流出','期末'];
      rows=scoped(p.cash).map(c=>cells([c.currency,c.opening,c.receipts,c.payments,c.closing]));
      note='按原币最小单位列示资金池凭证。Credit 内部划转和成本分摊不计现金。';
    }
    $('#statement').innerHTML='<p class="note">'+note+'</p>'+(rows.length?table(head,rows):empty(['未找到公开服务','暂无额度分录','暂无资金池现金凭证'][view]));
  }
  function services(items){
    const statements=items.flatMap(s=>s.statements);
    const units=Array.from(new Set(statements.map(x=>x.unit)));
    if(!units.includes(currency)) currency=units[0];
    const rows=statements.filter(x=>x.unit===currency);
    const total=key=>rows.length?money(rows.reduce((sum,x)=>sum+BigInt(x[key]),0n),rows[0].scale):'—';
    $('#panel').innerHTML='<section id="reports"></section><div class="line"><h2>累计结算</h2>'+(units.length?'<select aria-label="结算币种" id="currency">'+options(units.map(u=>[u,u]),currency)+'</select>':'')+'</div>'+
      '<div class="stats">'+metric('净入账',total('net'))+metric('结算收入 · 4110',total('4110'))+metric('退款 · 4910',total('4910'))+metric('平台费净额',total('fee'))+'</div>'+
      '<p class="note">净入账 = 结算收入 − 退款 − 平台费净额。未分摊的设备、网络等成本不计入此处。</p>'+
      '<div class="line"><h2>公开服务 <span>'+items.length+'</span></h2><input type="search" id="search" placeholder="搜索名称或服务标识" aria-label="搜索服务"></div><div id="rows"></div>';
    reports(items);
    if($('#currency')) $('#currency').onchange=e=>{currency=units[e.target.value];render();};
    function list(){
      const filtered=items.filter(s=>(s.name+' '+s.ref).toLowerCase().includes(query.toLowerCase()));
      $('#rows').innerHTML=!filtered.length? empty(items.length?'未找到匹配的服务':'这个组织还没有公开服务。'):
        table(['名称 / 标识','状态','收入','退款','平台费','净入账'],filtered.map(s=>{
          const r=s.statements.find(x=>x.unit===currency);
          const amounts=r?['4110','4910','fee','net'].map(k=>'<td>'+money(r[k],r.scale)+'</td>').join(''):'<td colspan="4" class="dim">暂无该币种结算</td>';
          return '<tr><td><b>'+esc(s.name)+'</b><code>'+esc(s.ref)+'</code></td><td><span class="pill '+(s.healthy===false?'warning':'')+'">'+(s.healthy===false?'健康待确认':s.healthy?'正常':'已公开')+'</span></td>'+amounts+'</tr>';
        }));
    }
    $('#search').value=query;$('#search').oninput=e=>{query=e.target.value;list();};list();
  }
  async function journal(w){
    if(!w){$('#panel').innerHTML=empty('还没有个人 Credit 账户。首次开通账户后，流水会显示在这里。');return;}
    const panel=$('#panel');
    panel.innerHTML=empty('正在读取凭证…');
    try{
    let lines,next,count,preview=false;
    try{
    if(cursors[page]==='preview')throw Error();
    const response=await fetch('https://api.re8ch.com/payment/v1/credit-ledger/wallets/'+encodeURIComponent(w.id)+'/journal/'+section+'/'+cursors[page],
      {headers:{Authorization:'Bearer '+token()},cache:'no-store',redirect:'error'});
    if(!panel.isConnected)return;
    if([401,403].includes(response.status))return clear();
    if(!response.ok)throw Error();
    ({items:lines,next,count}=await response.json());
    }catch(error){
      if(!panel.isConnected)return;
      const available=data.journal.filter(j=>j.wallet===w.id&&j.section===section);
      if(!available.length)throw error;
      preview=true;
      page=Math.min(page,Math.ceil(available.length/20)-1);
      lines=available.slice(page*20,page*20+20);
      count=available.length;
      next=(page+1)*20<count?'preview':null;
    }
    if(!panel.isConnected)return;
    if(!preview&&next!=null&&!/^[0-9a-f]{32}$/.test(next))throw Error();
    const rows=lines.map(j=>{
      const credit=BigInt(j.delta)>0n;
      return '<tr><td>'+esc(date(j.posted))+'<code>'+esc(j.transaction)+'</code></td><td>'+esc(labels[j.kind]||j.kind)+
        '</td><td class="plus">'+(credit?money(j.delta,w.scale):'—')+'</td><td>'+(!credit?money(-BigInt(j.delta),w.scale):'—')+'</td><td>'+money(j.balance,w.scale)+'</td></tr>';
    });
    $('#panel').innerHTML='<div class="stats pair">'+metric('可用 · '+esc(w.unit),money(w.atoms,w.scale))+metric('已预留 · '+esc(w.unit),money(w.reserved,w.scale))+'</div>'+
      '<div class="line"><h2>账户流水</h2><select aria-label="账户分类" id="section">'+options([['available','可用账户'],['reserved','预留账户']],section)+'</select></div>'+
      '<p class="note">预留和释放是账户间划转。结算时查看预留账户的实际支出。</p>'+
      (preview?'<p role="status">完整历史暂不可用，当前仅显示最近快照中该账户的 '+count+' 条分录。返回第一页刷新可重试。</p>':'')+
      (rows.length?table(['时间 / 凭证号','业务','转入','转出','余额'],rows):empty('此账户暂无流水。'))+
      '<div class="pager"><button id="prev" '+(!page?'disabled':'')+'>上一页</button> '+(page+1)+' / '+Math.max(1,Math.ceil(Number(count)/20))+' · 共 '+esc(String(count))+' 条'+' <button id="next" '+(!next?'disabled':'')+'>下一页</button></div>';
    $('#section').onchange=e=>{section=Number(e.target.value)?'reserved':'available';page=0;cursors=['start'];render();};
    $('#prev').onclick=()=>{page--;render();};$('#next').onclick=()=>{cursors[++page]=next;render();};
    }catch{
      if(panel.isConnected)panel.innerHTML=empty('流水暂不可用。请刷新重试。');
    }
  }
  function clear(){
    generation++;user=data=org=wallet=currency=null;page=0;cursors=['start'];query='';busy=false;
    sessionStorage.removeItem(KEY);session.textContent='登录';welcome();
  }
  async function sync(){
    if(!token()||busy)return;
    busy=true;const version=generation;
    if($('#reload'))$('#reload').textContent='读取中…';
    try{
      const [u,d]=await Promise.all([request('/context'),request('/credits')]);
      if(version!==generation)return;
      if(!d.asOf||!Array.isArray(d.journal)||!Array.isArray(d.services))throw Error('invalid book');
      user=u;data=d;render();
    }catch(e){
      if(version!==generation)return;
      user=data=null;
      if(sessionRejected(e)){clear();welcome('会话已过期，请重新登录。');return;}
      screen.innerHTML=empty('Catalog 服务暂时不可用；登录会话已保留，请稍后重试。')+'<button id="retry">重试</button>';
      $('#retry').onclick=sync;
    }finally{if(version===generation)busy=false;}
  }
  async function signIn(){try{await startLogin();}catch{welcome('无法连接 User Hub，请重试。');}}
  session.onclick=()=>token()?clear():signIn();
  window.addEventListener('hashchange',()=>{page=0;cursors=['start'];render();});
  window.addEventListener('pageshow',e=>{if(e.persisted){data=null;screen.replaceChildren();token()?sync():welcome();}});
  setInterval(()=>{if(!document.hidden&&!['INPUT','SELECT'].includes(document.activeElement.tagName))sync();},30000);
  highlight();
  finishLogin().then(()=>{highlight();if(!token())return welcome();session.textContent='退出';return sync();}).catch(()=>welcome('无法验证登录，请重新连接。'));
})();
