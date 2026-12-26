(() => {
  if (!document.body.classList.contains('books')) return;
  const screen = $('#screen'), session = $('#session');
  let user, data, org, wallet, currency, query = '', section = 'available', page = 0, busy = false, generation = 0;
  const modelRoute = () => /^#bifurcate(?:\/([a-f0-9-]{36}))?$/i.exec(location.hash);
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
  // This file owns the session (sign-in, billing_wallets every 30 s, broadcast as the
  // catalog-book event) and the #bifurcate page. ledger.js owns #ledger and renders the
  // former #statements page through window.catalogLegacy; catalog.js owns #services and #api.
  const ours = () => /^#bifurcate(\/|$)/.test(location.hash);
  function welcome(message=''){
    if(!ours())return;
    screen.innerHTML='<section class="welcome card gate"><div><h2>登录后配置 Bifurcate 资源</h2><p>使用当前组织的钱包配置公开模型和计量预算。'+
      '</p><button class="primary" id="enter">通过 User Hub 登录　↗</button><p role="status">'+esc(message)+'</p></div><img src="/register.svg" alt=""></section>';
    $('#enter').onclick=signIn;
  }
  function render(){
    if(!ours())return;
    if (!data) {if (!token()) welcome(); else screen.innerHTML=empty('正在读取账本…');return;}
    if(org!==user.activeTenantRef){screen.innerHTML=empty('配置预算需要切回付款组织。');return;}
    configureModel(screen, data, modelRoute()[1]);
  }
  // The former #statements page for the active organization, drawn into a panel that
  // ledger.js owns (账本 → 报表 → 按服务).
  let panelBox=null;
  function statements(panel){
    panelBox=panel;
    if(!data){panel.innerHTML=empty('正在读取账本…');return;}
    const active=user.memberships.filter(m=>m.status==='active');
    if(!active.some(m=>m.tenantRef===org)){
      org=active.find(m=>m.tenantRef===user.activeTenantRef)?.tenantRef||active[0]?.tenantRef;
      query='';currency=null;
    }
    if(!org){panel.innerHTML=empty('暂无可查看的组织。');return;}
    services(data.services.filter(s=>s.org===org));
  }
  const picker=$('#report-org');
  function pickOrganization(){
    const choices=user.memberships.filter(m=>m.status==='active');
    if(!choices.some(m=>m.tenantRef===org))org=choices.find(m=>m.tenantRef===user.activeTenantRef)?.tenantRef||choices[0]?.tenantRef;
    if(!picker)return;
    picker.replaceChildren(...choices.map(m=>new Option(m.tenantRef==='admin'?'admin · 根视图':
      m.tenantRef.startsWith('personal-')?'个人空间':m.displayName||m.tenantRef,m.tenantRef)));
    picker.value=org||'';
    picker.disabled=!choices.length;
  }
  picker?.addEventListener('change',()=>{
    if(!user?.memberships.some(m=>m.status==='active'&&m.tenantRef===picker.value))return;
    org=picker.value;query='';currency=null;view=0;
    document.querySelector('#sheet')?.close();
    window.dispatchEvent(new Event('catalog-scope'));
    render();
  });
  function workspace(panel,mode){
    panelBox=null;
    if(!data||!org){panel.innerHTML=empty('暂无可查看的组织');return;}
    const periods=data.periods||[],p=periods.find(x=>x.start===period)||periods[0];
    const rows=(p?.services||[]).filter(x=>x.org===org);
    const known=rows.filter(x=>Object.keys(x.cost?.amounts||{}).length);
    const sum=values=>values.length&&values.every(v=>v!=null)?'¥'+values.reduce((a,v)=>a+Number(v),0).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:6}):'—';
    const w=data.wallets?.find(x=>x.ownerKind==='organization'&&x.ownerRef===org&&x.unit==='CREDITS');
    const time=t=>new Date(t).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,dateStyle:'short',timeStyle:'short'});
    const heading='<div class="line"><h2>'+esc(org.startsWith('personal-')?'个人空间':org)+'</h2>'+
      (p?'<select id="window" aria-label="期间（北京时间）">'+options(periods.map(x=>[x.start,time(x.start)+' – '+time(x.end)]),p.start)+'</select>':'')+'</div>';
    const overview='<div class="stats">'+metric('当前可用 Credits',w?money(w.atoms,w.scale):'—')+metric('期间收入',sum(rows.map(x=>x.gross)))+
      metric('已归集成本',sum(known.flatMap(x=>Object.values(x.cost.amounts))))+metric('期间损益 · 暂估',sum(rows.map(x=>x.profit)))+'</div>'+
      '<p class="note">北京时间 · 已归集 '+known.length+' / '+rows.length+' 个服务的成本。缺少完整数据时显示 —。切换组织仅影响浏览。</p>'+
      '<div class="line"><a href="#services">查看服务 →</a><a href="#flow">资源分流 →</a><a href="#ledger/org/reports/service">服务损益 →</a></div>';
    const detail=table(['服务','收入','已归集成本','损益（暂估）'],rows.map(x=>{
      const amounts=Object.values(x.cost?.amounts||{});
      return '<tr>'+[x.ref,sum([x.gross]),sum(amounts),sum([x.profit])].map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>';
    }));
    panel.innerHTML=heading+(mode==='flow'?resourceLoop(p):overview+(rows.length?detail:empty('本期没有可用的服务损益记录。')));
    if(p)panel.querySelector('#window').onchange=e=>{period=periods[e.target.value].start;workspace(panel,mode);};
    panel.querySelectorAll('.cost-filters button').forEach(b=>b.onclick=()=>{resource=b.dataset.cost;workspace(panel,mode);});
  }
  window.catalogLegacy={statements,workspace,get org(){return org;}};
  let period, view=0, cursors=['start'];
  function visibleOrgs() {
    return new Set(user.memberships.filter(m=>m.status==='active' && (org==='admin'||m.tenantRef===org)).map(m=>m.tenantRef));
  }

  function organizationFlow() {
    const flow=data.organizationFlow, scope=visibleOrgs();
    const heading='<div class="flow-root"><b>admin</b> 集群资源根 <span>查看组织 · '+esc(org)+'</span></div>';
    if(!flow) return heading+empty('分流数据暂不可用，服务损益见下方。');
    const related=x=>scope.has(x.payer)||scope.has(x.payee);
    const transfers=flow.transfers.filter(related);
    const contracts=flow.contracts.filter(related);
    const deps=flow.dependencies.filter(x=>scope.has(x.org));
    const pending=flow.outstanding.filter(x=>scope.has(x.org));
    const edge=(from,to,label,detail)=>'<li><b>'+esc(from)+'</b><span>'+esc(label)+' →</span><b>'+esc(to)+'</b><small>'+esc(detail)+'</small></li>';
    const group=(title,rows,msg)=>'<section><h3>'+title+' · '+rows.length+'</h3>'+
      (rows.length?'<ul>'+rows.join('')+'</ul>':empty(msg))+'</section>';
    const relationship={requires:'必需',bundles:'捆绑',recommends:'推荐'};
    return heading+'<p class="note">'+(org==='admin'?'仅展示你已加入且有效的组织及其交易对手。':'仅展示与所选组织相关的记录。')+
      '资源根不改变服务归属。以下为累计记录，不随下方损益期间变化。</p><div class="org-flow">'+
      group('跨组织 Credits',transfers.map(x=>edge(x.payer,x.payee,money(x.atoms,0)+' Credits',
        (x.kind==='metered'?'计量净额，已扣提供方退款':labels[x.kind]||x.kind)+' · '+x.records+' 笔')),
        '暂无直接转账或计量结算。订阅不会自动记为收入。')+
      group('有效订阅',contracts.map(x=>edge(x.payer,x.payee,'订阅',x.service)),'暂无有效订阅。')+
      group('服务依赖',deps.map(x=>edge(x.service,x.target,relationship[x.relationship]||x.relationship,x.org+' → '+x.provider)),
        '暂无已声明的依赖。')+
      group('待结算用量',pending.map(x=>edge(x.org,x.service,'提供',x.pending+' 笔未结算')),'暂无待结算记录。')+'</div>';
  }

  // finops.re8ch.com/v1alpha1 Consumable.spec snapshot, 2026-12-26. Definitions only.
  const clusterMeters=new Map([
    ["platform/ai.model-gateway.v1", [["request", "request"], ["input_token", "token"], ["output_token", "token"], ["gpu_second", "GPU-second"]]],
    ["platform/compute.workload.v1", [["cpu_core_second", "core-second"], ["memory_gib_second", "GiB-second"], ["network_egress_byte", "byte"]]],
    ["platform/database.postgresql.shared.v1", [["provisioned_gib_second", "GiB-second"], ["connection_second", "connection-second"], ["transaction", "transaction"]]],
    ["platform/network.among-clusters.v1", [["path_second", "path-second"], ["network_egress_byte", "byte"], ["route_change", "change"]]],
    ["platform/network.tenant.v1", [["attachment_second", "attachment-second"], ["flow", "flow"], ["network_egress_byte", "byte"]]],
    ["platform/observability.managed.v1", [["sample_ingested", "sample"], ["log_byte_ingested", "byte"], ["retained_gib_second", "GiB-second"]]],
    ["platform/registry.harbor.v1", [["artifact_gib_second", "GiB-second"], ["pull_byte", "byte"], ["push_byte", "byte"], ["scan", "scan"]]],
    ["platform/sandbox.runtime.v1", [["execution_second", "second"], ["cpu_core_second", "core-second"], ["network_egress_byte", "byte"]]],
    ["platform/storage.bucket.v1", [["stored_gib_second", "GiB-second"], ["object_request", "request"], ["network_egress_byte", "byte"]]],
    ["platform/storage.volume.v1", [["provisioned_gib_second", "GiB-second"], ["storage_operation", "operation"]]],
  ]);
  const resourceTypes=[
    ['all','全部','按服务总成本排序，色条按费用科目分段'],
    ['5110','算力 · CPU','按 CPU 使用量与可分配容量分摊硬件成本'],
    ['5120','内存','按内存工作集与可分配容量分摊硬件成本'],
    ['5130','存储','按对象池存储量和 Ceph 卷申请容量分摊'],
    ['5160','网络','按 Pod 的 eth0 发送流量分摊线路成本，含内部流量']
  ];
  let resource='all';
  function resourceLoop(p){
    const scope=visibleOrgs(), flow=data.organizationFlow;
    if(!flow)return '';
    const related=x=>scope.has(x.payer)||scope.has(x.payee);
    const transfers=flow.transfers.filter(related);
    const fmt=v=>v==null?'—':'¥'+Number(v).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:6});
    const services=(p?.services||[]).filter(x=>scope.has(x.org));
    const costs=(data.rootCosts||[]).filter(x=>scope.has(x.payer)||scope.has(x.provider))
      .filter(x=>p && Date.parse(x.start_shanghai+'+08:00')===Date.parse(p.start));
    const byOrg=new Set(costs.map(x=>x.payer));
    const branch=(title,items)=>'<div class="loop-branch"><strong>'+title+'</strong><div>'+items.join('')+'</div></div>';
    const link=(left,right,note)=>'<div class="loop-link"><b>'+esc(left)+'</b><span>→</span><b>'+esc(right)+'</b><small>'+esc(note)+'</small></div>';
    const lanes=[];
    const returns=transfers.filter(x=>x.payee==='admin'&&x.kind==='settle')
      .map(x=>'<small>'+esc(x.payer)+' → admin · 累计结算 '+money(x.atoms,0)+' Credits</small>').join('');
    const rows=costs.map(x=>{
      const s=services.find(y=>y.org===x.payer&&y.ref===x.ref);
      return {x,s,values:{...s?.cost?.amounts,all:x.cny}};
    });
    const total=(list,key)=>{
      const amounts=list.map(r=>r.values[key]).filter(v=>v!=null);
      return amounts.length?amounts.reduce((a,v)=>a+Number(v),0):null;
    };
    const [key,label,basis]=resourceTypes.find(r=>r[0]===resource);
    const filters=rows.length?'<h4>费用科目</h4><div class="cost-filters" role="group" aria-label="按费用科目查看成本">'+
      resourceTypes.map(([id,name])=>'<button data-cost="'+id+'" aria-pressed="'+(id===key)+'"><span>'+name+
        '</span><b>'+fmt(total(rows,id))+'</b></button>').join('')+'</div><p class="note">'+basis+
        '。色条长度为该服务占组织内所选成本的比例。— 表示没有归集记录，损益始终按服务全部成本计算。</p>':'';
    for(const tenant of byOrg){
      const lines=rows.filter(r=>r.x.payer===tenant);
      const sum=total(lines,key);
      const rank=r=>r.values[key]==null?-1:Number(r.values[key]);
      lanes.push(branch(esc(tenant)+'<small>'+label+' · 已归集 '+fmt(sum)+'</small>',
        lines.sort((a,b)=>rank(b)-rank(a)).map(({x,s,values})=>{
          const partial=x.gaps?.length||s?.pending;
          const value=values[key];
          const width=sum&&value!=null?100*Number(value)/sum:0;
          const parts=resourceTypes.slice(1).filter(([id])=>values[id]!=null);
          const bars=key==='all'&&parts.length?parts.map(([id])=>'<i data-cost="'+id+'" style="width:'+
            (sum?100*Number(values[id])/sum:0)+'%"></i>').join(''):'<i data-cost="'+key+'" style="width:'+width+'%"></i>';
          const detail=resourceTypes.slice(1).map(([id,name])=>'<span data-cost="'+id+'">'+name+' <b>'+fmt(values[id])+'</b></span>').join('');
          const meters=clusterMeters.get(x.ref);
          const symbol=meters?x.ref.slice('platform/'.length):x.ref;
          const units=meters?meters.map(([m,u])=>'<code>'+esc(m)+' · '+esc(u)+'</code>').join(''):'未匹配集群定义';
          return '<details class="loop-service"><summary><b>'+esc(symbol)+
            (meters?'<small>'+esc(meters.map(m=>m[0]).join(' · '))+'</small>':'')+
            '</b><span>'+(key==='all'?'成本':label)+' '+fmt(value)+(sum&&value!=null?' · '+width.toFixed(2)+'%':'')+
            '</span><strong>'+(!s||s.profit==null?'损益待核':(partial?'暂估 ':'损益 ')+fmt(s.profit))+
            '</strong><span class="cost-track">'+bars+'</span></summary><div class="meter-list">集群计量定义'+units+'</div><div class="cost-detail">'+detail+'</div><small>'+esc(x.ref)+' · 收入 '+fmt(s?.gross)+
            ' · 退款 '+fmt(s?.refunds)+' · 平台费 '+fmt(s?.fees)+' · 总成本 '+fmt(x.cny)+(partial?' · 成本覆盖不足或有待结算记录':'')+'</small></details>';
        })));
    }
    const dependencies=flow.dependencies.filter(x=>scope.has(x.org)).map(x=>link(x.service,x.target,x.org+' → '+x.provider+' · '+({requires:'必需',bundles:'捆绑',recommends:'推荐'}[x.relationship]||x.relationship)));
    const subs=flow.contracts.filter(related).map(x=>link(x.payer,x.payee,x.service+' · 有效订阅'));
    const pending=flow.outstanding.filter(x=>scope.has(x.org)).map(x=>link(x.org,x.service,x.pending+' 笔未结算'));
    const credits=transfers.map(x=>link(x.payer,x.payee,money(x.atoms,0)+' Credits · '+(labels[x.kind]||'计量净额')+' · '+x.records+' 笔'));
    return '<section class="resource-loop"><h3>资源循环</h3>'+returns+'<p class="note">按所选期间归集，展示集群 serviceClass 和计量符号，展开查看单位。金额按费用科目分摊。Credits 为累计流水，不重复计入费用。</p>'+filters+
      '<div class="loop-tree"><div class="loop-node">admin<small>集群资源根</small></div><div class="loop-lanes">'+
      (lanes.join('')||empty('本期没有可见的根资源分摊。'))+'</div></div>'+
      '<div class="loop-bottom"><div><h4>服务依赖与订阅</h4>'+(dependencies.concat(subs,pending).join('')||empty('暂无已声明关系'))+'</div>'+
      '<div><h4>Credits 流向 · 累计</h4>'+(credits.join('')||empty('暂无组织间流水'))+'</div></div></section>';
  }

  function reports(items){
    const periods=data.periods||[], box=$('#reports');
    if(!periods.length){box.innerHTML=resourceLoop(null)+empty('暂无成本分摊期间。');return;}
    const p=periods.find(x=>x.start===period)||periods[0];
    period=p.start;
    const local=t=>new Date(t).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,month:'numeric',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit'});
    const scoped=rows=>rows.filter(x=>x.org===org);
    const cells=values=>'<tr>'+values.map(v=>'<td>'+esc(String(v))+'</td>').join('')+'</tr>';
    const cny=v=>v==null?'—':Number(v).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:6});
    const tabs=['损益表','资产负债表','现金流量表'];
    box.innerHTML='<div class="line"><h2>经营报表</h2><select id="period" aria-label="期间（北京时间）">'+
      options(periods.map(x=>[x.start,local(x.start)+' – '+local(x.end)]),period)+'</select></div>'+resourceLoop(p)+'<div class="tabs">'+
      tabs.map((x,i)=>'<button aria-pressed="'+(view===i)+'">'+x+'</button>').join('')+'</div><div id="statement"></div>';
    $('#period').onchange=e=>{period=periods[e.target.value].start;reports(items);};
    box.querySelectorAll('.tabs button').forEach((b,i)=>b.onclick=()=>{view=i;reports(items);});
    box.querySelectorAll('.cost-filters button').forEach(b=>b.onclick=()=>{
      resource=b.dataset.cost;
      reports(items);
      box.querySelector('.cost-filters [aria-pressed="true"]').focus({preventScroll:true});
    });
    let rows,head,note;
    if(view===0){
      head=['组织','服务','分摊后损益','收入','退款','平台费','CPU','内存','网络','存储','核算状态'];
      const owners=visibleOrgs();
      const byRef=new Map(p.services.filter(x=>owners.has(x.org)).map(x=>[JSON.stringify([x.org,x.ref]),x]));
      rows=data.services.filter(s=>owners.has(s.org)).map(s=>{
        const x=byRef.get(JSON.stringify([s.org,s.ref]))||{}, a=x.cost?.amounts;
        const flags=[!a&&'未归集',x.rate==null&&'缺折算率',x.pending>0&&x.pending+' 笔待结算',
          ...(x.cost?.gaps||[]).map(g=>g==='unpriced-node'?'设备缺价':'存储覆盖不足')].filter(Boolean);
        return cells([s.org,s.name+(s.name===s.ref?'':' · '+s.ref),...[x.profit,x.gross,x.refunds,x.fees,
          ...['5110','5120','5160','5130'].map(k=>a?.[k])].map(cny),flags.join(' / ')||'已分摊']);
      });
      note=(org==='admin'?'损益按已授权组织分别列出，资产和现金流仅列 admin。':'')+'人民币元 · 北京时间 · 已结算收入按期初购入价折算，减退款、平台费及已归集成本。线路按 Pod 发送量分摊，存储按对象占用与卷申请量分摊。缺价或待结算时损益为暂估，共享开销另留。';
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
  async function resources(panel, tenant){
    const end=new Date(),start=new Date(end.getTime()-3600000);
    panel.innerHTML=empty('正在核对资源归属…');
    try {
      const [quota,usage]=await Promise.all([
        ledgerRpc('bifurcate_resource_quotas'),
        ledgerRpc('bifurcate_resource_usage',{p_start:start.toISOString(),p_end:end.toISOString()})
      ]);
      if(!panel.isConnected||tenant!==org)return;
      const scoped=rows=>rows.filter(x=>x.tenant_ref===tenant);
      const cells=values=>'<tr>'+values.map(v=>'<td>'+esc(String(v??'—'))+'</td>').join('')+'</tr>';
      const limits=scoped(quota.items).map(x=>cells([x.resource_ref,x.meter,x.used,x.capacity,x.measurement_unit,date(x.observed_at)]));
      const amounts=scoped(usage.items).map(x=>cells([x.resource_ref,x.meter,x.quantity,x.measurement_unit]));
      const cost=scoped(quota.allocations||[]).filter(x=>x.opencost).map(x=>cells([
        x.namespace,x.opencost.cpuCoreHours,x.opencost.ramByteHours,x.opencost.pvByteHours,date(x.opencost.end)]));
      panel.innerHTML='<p class="note">监测数据仅供核对，不直接扣款。不同计量口径请勿相加。</p>'+
        (limits.length?table(['资源','指标','已用','配额','单位','采样时间'],limits):empty('暂无已核实归属的资源配额。'))+
        '<h3>最近一小时用量</h3>'+(amounts.length?table(['资源','指标','用量','单位'],amounts):empty('此期间暂无已确认的用量。'))+
        '<h3>OpenCost 分摊</h3>'+(cost.length?table(['命名空间','CPU 核时','内存字节时','存储字节时','截至'],cost):empty('暂无匹配的 OpenCost 数据，成本未知。'));
    } catch(error){
      if(!panel.isConnected)return;
      if(sessionRejected(error))return clear();
      panel.innerHTML=empty('无法核对用量，请稍后重试。');
    }
  }
  function renderImages(panel) {
    const origin = 'https://re8ch-strata-storage.apps.re8ch.com';
    panel.innerHTML = `
      <div class="line"><h2>Strata Silica · 组织镜像</h2><span class="pill">组织内查询免费</span></div>
      <p>registry.re8ch.com/re8ch/　镜像拉取和推送另需仓库授权。</p>
      <form class="actions">
        <label>仓库 <input name="repository" required maxlength="200" placeholder="mobile-control-gateway"></label>
        <label>标签或摘要 <input name="reference" required maxlength="128" placeholder="latest 或 sha256:…"></label>
        <button type="submit">查询镜像</button><button type="button">列出仓库</button>
      </form>
      <p class="note">点击查询或列出仓库，即使用当前登录会话访问 Re8ch 的 Strata 服务及组织 Catalog。无需填写密码。</p>
      <pre role="status"></pre>`;
    const form = panel.querySelector('form'), status = panel.querySelector('pre');
    async function inspect(one) {
      const params = new URLSearchParams({project:'re8ch'});
      if (one) {
        const repo = form.elements.repository.value.trim(), ref = form.elements.reference.value.trim();
        if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(repo) || !/^(sha256:[a-f0-9]{64}|[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127})$/.test(ref)) {
          status.textContent = '请填写仓库短名和有效标签或完整 SHA256 摘要。';
          return;
        }
        params.set('repository', repo);
        params.set('reference', ref);
      }
      const buttons = form.querySelectorAll('button');
      buttons.forEach(b=>b.disabled=true);
      status.textContent = '正在核对组织身份和镜像权限…';
      try {
        const auth = token();
        const current = (await ledgerRpc('billing_wallets')).context;
        if (!auth || auth !== token() || !panel.isConnected || current.userId !== user?.userId ||
            current.activeTenantRef !== 're8ch' || !current.memberships.some(m=>m.tenantRef==='re8ch' && m.status==='active')) {
          status.textContent = '请先选择 Re8ch 为当前组织。';
          return;
        }
        const path = one ? '/v1/artifact/inspect' : '/v1/registry/summary';
        // contract: strata-storage GET /v1/artifact/inspect; strata-storage GET /v1/registry/summary
        const response = await fetch(origin + path + '?' + params, {
          headers:{Authorization:'Bearer ' + auth}, credentials:'omit', redirect:'error',
          cache:'no-store',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(45000)
        });
        const body = await response.json();
        if (!panel.isConnected || auth !== token()) return;
        if (!response.ok) {
          status.textContent = body.error === 'registry_unauthorized' ? 'Harbor 未授权当前组织实例，未执行镜像操作。' :
            response.status===401 || response.status===403 ? '会话或组织权限未通过。' : '镜像服务或仓库绑定暂不可用。';
          return;
        }
        const result = body.result;
        if (result.project !== 're8ch' || result.queryChargeAtoms !== '0') throw Error();
        status.textContent = one ? 'registry.re8ch.com/re8ch/' + result.repository + '@' + result.digest :
          result.repositories.join('\n') || '尚无仓库。';
      } catch {
        status.textContent = '无法完成查询，请检查当前组织和服务连接。';
      } finally { buttons.forEach(b=>b.disabled=false); }
    }
    form.onsubmit = event => { event.preventDefault(); inspect(true); };
    form.querySelector('[type=button]').onclick = ()=>inspect(false);
  }

  async function membership(panel) {
    const call = (action, args={}) => ledgerRpc('harbor_membership', {p_action:action, ...args});
    const manager = user.memberships.some(m=>m.tenantRef==='re8ch' && ['owner','admin'].includes(m.role));
    const states = {
      none:'尚未申请。', pending:'已提交，等待组织管理员审批。',
      approved:'已批准，等待 Strata 核实账号并执行。', denied:'管理员已拒绝本次申请。',
      expired:'本次申请或执行窗口已过期。', invalid:'组织资格已失效，请重新核对。',
      executing:'正在绑定，请勿重复申请。', conflict:'已有其他项目角色，未修改。请联系项目管理员。',
      unconfirmed:'暂时无法确认，请让管理员核对回执，不要再次申请。',
      verified:'Harbor 已确认 Developer 成员关系。'
    };
    try {
      const mine = await call('mine');
      if (!panel.isConnected || !Object.hasOwn(states,mine.state)) return;
      const canConfirm = manager && mine.state==='pending';
      const showForm = ['none','denied','expired','invalid'].includes(mine.state);
      panel.innerHTML = '<div class="line"><h2>Re8ch 镜像发布权限</h2><button type="button">刷新状态</button></div>' +
        '<p>Developer 可拉取和推送 re8ch 项目内所有仓库的镜像。申请只绑定你自己的 Harbor 账号。</p>' +
        '<p class="note" role="status"></p>' +
        (showForm ? '<form class="actions"><label>Harbor 用户名 <input name="login" required maxlength="128" autocomplete="off"></label><button type="submit">'+(manager?'申请并批准 Developer 权限':'申请 Developer 权限')+'</button></form>' : '') +
        (canConfirm ? '<button type="button" class="confirm-own">批准我的申请</button>' : '') +
        '<div class="requests"></div>';
      const status = panel.querySelector('[role=status]');
      status.textContent = [mine.harbor_user,canConfirm?'待确认。你可以直接批准自己的申请。':states[mine.state],mine.id].filter(Boolean).join(' · ');
      panel.querySelector('button').onclick = sync;
      async function submit(action, args) {
        if (!panel.isConnected || panel.dataset.sending) return;
        panel.dataset.sending = 'yes';
        panel.querySelectorAll('button').forEach(b=>b.disabled=true);
        try {
          const result = await call(action,args);
          if (!panel.isConnected) return;
          status.textContent = (states[result.state] || '请刷新核对结果。') + ' ' + result.id;
          if (action==='request') panel.querySelector('form')?.remove();
          else await sync();
        } catch (e) {
          status.textContent = e.status===403 ? '请核对当前组织、管理员身份和二次验证。' :
            '未确认操作结果，请先刷新状态。';
        } finally {
          delete panel.dataset.sending;
          panel.querySelectorAll('button').forEach(b=>b.disabled=false);
        }
      }
      if (canConfirm) panel.querySelector('.confirm-own').onclick = ()=>
        submit('approve',{p_request:mine.id});
      const form = panel.querySelector('form');
      if (form) form.onsubmit = e=>{
        e.preventDefault();
        const login = form.elements.login.value.trim();
        if (!/^[A-Za-z0-9_.@+-]{1,128}$/.test(login)) {
          status.textContent='请填写 Harbor 用户名，不要输入密码或令牌。';
          return;
        }
        submit(manager?'confirm':'request',{p_user:login});
      };
      if (!manager) return;
      const inbox = panel.querySelector('.requests');
      const {pending} = await call('inbox');
      if (!panel.isConnected) return;
      inbox.append(Object.assign(document.createElement('h3'),{textContent:'待审批的成员申请 · '+pending.length}));
      for (const row of pending) {
        const line = document.createElement('div');
        line.className = 'actions';
        const who = (row.applicant_email || row.applicant) + ' → ' + row.harbor_user;
        line.append(Object.assign(document.createElement('span'),{textContent:who+' · 到期 '+date(row.expires_at)}));
        for (const [action,label] of [['approve','批准'],['deny','拒绝']]) {
          const button = document.createElement('button');
          button.textContent = label;
          button.onclick = ()=>{
            if (window.confirm(label+' '+who+' 的 re8ch 项目 Developer 权限申请？')) submit(action,{p_request:row.id});
          };
          line.append(button);
        }
        inbox.append(line);
      }
    } catch (e) {
      if (!panel.isConnected || e.status===404) return;
      panel.append(Object.assign(document.createElement('p'),{textContent:'成员申请暂不可用，请刷新后重试。'}));
    }
  }

  function services(items){
    const entries=items.flatMap(s=>s.statements);
    const units=Array.from(new Set(entries.map(x=>x.unit)));
    if(!units.includes(currency)) currency=units[0];
    const rows=entries.filter(x=>x.unit===currency);
    const total=key=>rows.length?money(rows.reduce((sum,x)=>sum+BigInt(x[key]),0n),rows[0].scale):'—';
    if(!panelBox?.isConnected)return;
    const box=panelBox;
    const wallet=data.wallets?.find(x=>x.ownerKind==='organization'&&x.ownerRef===org&&x.unit==='CREDITS');
    box.innerHTML='<p class="note">可用 Credits · '+(wallet?money(wallet.atoms,wallet.scale):'—')+'</p><section id="reports"></section><details><summary>组织流水与待结算明细</summary>'+organizationFlow()+'</details><div class="line"><h2>累计结算</h2>'+(units.length?'<select aria-label="结算币种" id="currency">'+options(units.map(u=>[u,u]),currency)+'</select>':'')+'</div>'+
      '<div class="stats">'+metric('净入账',total('net'))+metric('结算收入 · 4110',total('4110'))+metric('退款 · 4910',total('4910'))+metric('平台费净额',total('fee'))+'</div>'+
      '<p class="note">净入账 = 结算收入 − 退款 − 平台费净额。未分摊的设备、网络等成本不计入此处。</p>'+
      '<div class="line"><h2>公开服务 <span>'+items.length+'</span></h2><input type="search" id="search" placeholder="搜索名称或服务标识" aria-label="搜索服务"></div><div id="rows"></div><div class="line"><h2>组织资源</h2><button id="usage">核对配额与用量</button></div><section id="usage-panel"></section>';
    if (org === 're8ch' && user.activeTenantRef === org) {
      const images = document.createElement('section');
      images.id = 'images';
      box.append(images);
      renderImages(images);
      const access = document.createElement('section');
      access.id = 'harbor-access';
      images.after(access);
      membership(access);
    }
    $('#usage').onclick=()=>resources($('#usage-panel'),org);
    reports(items);
    if($('#currency')) $('#currency').onchange=e=>{currency=units[e.target.value];statements(box);};
    function list(){
      const filtered=items.filter(s=>(s.name+' '+s.ref).toLowerCase().includes(query.toLowerCase()));
      $('#rows').innerHTML=!filtered.length? empty(items.length?'未找到匹配的服务':'这个组织还没有公开服务。'):
        table(['名称 / 标识','状态','收入','退款','平台费','净入账'],filtered.map(s=>{
          const r=s.statements.find(x=>x.unit===currency);
          const amounts=r?['4110','4910','fee','net'].map(k=>'<td>'+money(r[k],r.scale)+'</td>').join(''):'<td colspan="4" class="dim">暂无该币种结算</td>';
          return '<tr><td><b>'+esc(s.name)+'</b><code>'+esc(s.ref)+'</code>'+(/^app:[a-f0-9-]{36}$/.test(s.ref)?'<a href="#bifurcate/'+s.ref.slice(4)+'">配置链接</a>':'')+'</td><td><span class="pill '+(s.healthy===false?'warning':'')+'">'+(s.healthy===false?'健康待确认':s.healthy?'正常':'已公开')+'</span></td>'+amounts+'</tr>';
        }));
    }
    $('#search').value=query;$('#search').oninput=e=>{query=e.target.value;list();};list();
  }
  function clear(){
    generation++;user=data=org=wallet=currency=null;page=0;cursors=['start'];query='';busy=false;
    window.catalogSession?.clear();session.textContent='登录';welcome();
  }
  async function sync(){
    if(!token()||busy)return;
    busy=true;const version=generation;
    if($('#reload'))$('#reload').textContent='读取中…';
    try{
      const d=await ledgerRpc('billing_wallets'),u=d.context;
      if(version!==generation)return;
      if(!u?.userId||!Array.isArray(u.memberships)||!d.asOf||!Array.isArray(d.journal)||!Array.isArray(d.services))throw Error('invalid book');
      const oldOrg=org;
      if(user?.userId!==u.userId||user?.activeTenantRef!==u.activeTenantRef)org=null;
      const revoked=org&&!u.memberships.some(m=>m.status==='active'&&m.tenantRef===org);
      user=u;data=d;pickOrganization();render();
      if(panelBox?.isConnected&&(revoked||!org||!document.querySelector('#images button:disabled, #harbor-access button:disabled, #panel :focus')))statements(panelBox);
      window.dispatchEvent(new CustomEvent('catalog-book',{detail:d}));
      if(oldOrg&&oldOrg!==org)window.dispatchEvent(new Event('catalog-scope'));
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
  window.addEventListener('hashchange',render);
  window.addEventListener('catalog-book-refresh',sync);
  window.addEventListener('pageshow',e=>{if(e.persisted){data=null;if(ours())screen.replaceChildren();token()?sync():welcome();}});
  // A session handed over by User Hub (or a sign-out in another tab) arrives without a reload.
  window.addEventListener('catalog-session-change',()=>{if(token()){session.textContent='退出登录';data=null;render();sync();}else if(user||data)clear();else{session.textContent='登录';welcome();}});
  setInterval(()=>{if(!modelRoute()&&!document.querySelector('#images button:disabled, #harbor-access button:disabled')&&!document.hidden&&!['INPUT','SELECT'].includes(document.activeElement.tagName))sync();},30000);
  window.catalogReady=finishLogin();
  window.catalogReady.then(()=>{if(!token())return welcome();session.textContent='退出登录';return sync();}).catch(()=>welcome('无法验证登录，请重新连接。'));
})();
