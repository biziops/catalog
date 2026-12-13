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
      currency=null;page=0;query='';render();
    };
    $('#reload').onclick=sync;
    if(book()) journal(current); else services(items);
  }
  function services(items){
    const statements=items.flatMap(s=>s.statements);
    const units=Array.from(new Set(statements.map(x=>x.unit)));
    if(!units.includes(currency)) currency=units[0];
    const rows=statements.filter(x=>x.unit===currency);
    const total=key=>rows.length?money(rows.reduce((sum,x)=>sum+BigInt(x[key]),0n),rows[0].scale):'—';
    $('#panel').innerHTML='<div class="line"><h2>累计结算</h2>'+(units.length?'<select aria-label="结算币种" id="currency">'+options(units.map(u=>[u,u]),currency)+'</select>':'')+'</div>'+
      '<div class="stats">'+metric('净入账',total('net'))+metric('结算收入 · 4110',total('4110'))+metric('退款 · 4910',total('4910'))+metric('平台费净额',total('fee'))+'</div>'+
      '<p class="note">净入账 = 结算收入 − 退款 − 平台费净额。未分摊的设备、网络等成本不计入此处。</p>'+
      '<div class="line"><h2>公开服务 <span>'+items.length+'</span></h2><input type="search" id="search" placeholder="搜索名称或服务标识" aria-label="搜索服务"></div><div id="rows"></div>';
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
  function journal(w){
    if(!w){$('#panel').innerHTML=empty('还没有个人 Credit 账户。首次开通账户后，流水会显示在这里。');return;}
    const lines=data.journal.filter(j=>j.wallet===wallet && j.section===section);
    page=Math.min(page,Math.max(0,Math.ceil(lines.length/20)-1));
    const rows=lines.slice(page*20,page*20+20).map(j=>{
      const credit=BigInt(j.delta)>0n;
      return '<tr><td>'+esc(date(j.posted))+'<code>'+esc(j.transaction)+'</code></td><td>'+esc(labels[j.kind]||j.kind)+
        '</td><td class="plus">'+(credit?money(j.delta,w.scale):'—')+'</td><td>'+(!credit?money(-BigInt(j.delta),w.scale):'—')+'</td><td>'+money(j.balance,w.scale)+'</td></tr>';
    });
    $('#panel').innerHTML='<div class="stats pair">'+metric('可用 · '+esc(w.unit),money(w.atoms,w.scale))+metric('已预留 · '+esc(w.unit),money(w.reserved,w.scale))+'</div>'+
      '<div class="line"><h2>账户流水</h2><select aria-label="账户分类" id="section">'+options([['available','可用账户'],['reserved','预留账户']],section)+'</select></div>'+
      '<p class="note">预留和释放是账户间划转。结算时查看预留账户的实际支出。</p>'+
      (data.journalCount>data.journal.length?'<p>当前显示所有币种最近 '+data.journal.length+' 条分录，共 '+data.journalCount+' 条。</p>':'')+
      (rows.length?table(['时间 / 凭证号','业务','转入','转出','余额'],rows):empty('此账户暂无流水。'))+
      '<div class="pager"><button id="prev" '+(!page?'disabled':'')+'>上一页</button> '+(page+1)+' / '+Math.max(1,Math.ceil(lines.length/20))+' <button id="next" '+((page+1)*20>=lines.length?'disabled':'')+'>下一页</button></div>';
    $('#section').onchange=e=>{section=Number(e.target.value)?'reserved':'available';page=0;render();};
    $('#prev').onclick=()=>{page--;render();};$('#next').onclick=()=>{page++;render();};
  }
  function clear(){
    generation++;user=data=org=wallet=currency=null;page=0;query='';busy=false;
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
  window.addEventListener('hashchange',()=>{page=0;render();});
  window.addEventListener('pageshow',e=>{if(e.persisted){data=null;screen.replaceChildren();token()?sync():welcome();}});
  setInterval(()=>{if(!document.hidden&&!['INPUT','SELECT'].includes(document.activeElement.tagName))sync();},30000);
  highlight();
  finishLogin().then(()=>{highlight();if(!token())return welcome();session.textContent='退出';return sync();}).catch(()=>welcome('无法验证登录，请重新连接。'));
})();
