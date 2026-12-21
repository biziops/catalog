// Only the public model ID travels in the URL. Authority comes from billing_wallets.
async function configureModel(screen, data, id) {
  const org = data.context.activeTenantRef;
  const member = data.context.memberships.find(m => m.tenantRef === org && m.status === 'active');
  screen.innerHTML = '<a href="#ledger/org/reports/service">← 账本 · 按服务</a><h1>Bifurcate · ' +
    (id ? '配置消费配额' : '发布公开计量模型') + '</h1><p role="status"></p><section></section>';
  const status = screen.querySelector('p'), panel = screen.querySelector('section');
  if (!member || !['owner', 'admin', ...(id ? ['billing'] : [])].includes(member.role)) {
    status.textContent = '请在 User Hub 选择有相应权限的组织后刷新。';
    return;
  }
  let model;
  if (id) {
    try {
      model = await ledgerRpc('bifurcate_model_read', {p_model:id});
      if (model.id !== id || model.quota_resource !== "app:" + id || model.public !== true || model.active !== true ||
          !Number.isSafeInteger(model.price_atoms) || model.price_atoms < 0 ||
          !Number.isSafeInteger(model.bundle_quantity) || model.bundle_quantity < 1) throw Error();
    } catch {
      status.textContent = '模型不可用或计价精度不受支持，无法建立配额。';
      return;
    }
  }
  const wallets = data.wallets.filter(w => w.ownerKind === 'organization' && w.ownerRef === org &&
    (!model || (w.unit === model.credit_unit && w.id !== model.owner_account)));
  status.textContent = '当前组织 · ' + org;
  if (model) {
    panel.innerHTML = '<h2>' + esc(model.name) + ' · ' + esc(model.revision) + '</h2><p>收款钱包 ' +
      esc(model.owner_account) + '</p><p>' + esc(model.meter) + ' · 每 ' + model.bundle_quantity + ' ' +
      esc(model.measurement_unit) + ' 收取 ' + model.price_atoms + ' ' + esc(model.credit_unit) +
      ' 最小单位，每笔向上取整。</p>';
  }
  if (!wallets.length) {
    if (model && data.wallets.some(w => w.id === model.owner_account && w.ownerRef === org)) {
      status.textContent += ' · 请使用其他组织的钱包消费。';
      return;
    }
    const unit = model ? model.credit_unit : 'CREDITS';
    const ensure = document.createElement('button');
    ensure.textContent = '开通当前组织的 ' + unit + ' 钱包（不充值）';
    panel.append(ensure);
    ensure.onclick = async () => {
      ensure.disabled = true;
      try {
        const w = await ledgerRpc('credit_wallet_ensure', {
          p_owner_kind:'organization', p_owner_ref:org, p_unit:unit
        });
        if (!w.id || w.owner_kind !== 'organization' || w.owner_ref !== org || w.unit !== unit) throw Error();
        if (screen.contains(panel)) location.reload();
      } catch {
        status.textContent = '未确认组织钱包，请刷新后检查权限和币种。';
        ensure.disabled = false;
      }
    };
    return;
  }
  const form = document.createElement('form');
  form.className = 'meter-form';
  form.innerHTML = '<label>组织钱包<select name="wallet"></select></label>' + (model ?
    '<label>配额资源 · ' + esc(model.quota_resource) + '</label>' +
    '<label>用量上限<input name="capacity" required inputmode="decimal" pattern="[0-9]{1,21}([.][0-9]{1,9})?"></label>' +
    '<label>预留预算（最小单位）<input name="budget" required pattern="[0-9]{1,18}"></label>' +
    '<label>开始时间（本地）<input name="start" type="datetime-local" required></label>' +
    '<label>结束时间（本地）<input name="end" type="datetime-local" required></label>' +
    '<label><input type="checkbox" name="delegate"> 允许提供方提交用量</label>' +
    '<label><input type="checkbox" required> 确认预留组织预算。配额不授予资源访问权限。</label>' :
    '<label>公开模型名称<input name="service" placeholder="Harbor · 存储" maxlength="120" required></label>' +
    '<label>版本（同服务每个计量项使用独立版本）<input name="revision" maxlength="80" required></label>' +
    '<label>计量项（自动加 app. 前缀）<input name="meter" list="meters" pattern="[a-z][a-z0-9_.\\-]{0,75}" required></label>' +
    '<datalist id="meters"><option>artifact_gib_hour</option><option>transfer_gib</option><option>scan</option></datalist>' +
    '<label>计量单位<input name="unit" maxlength="80" required></label>' +
    '<label>每单位价格（Credit 最小单位）<input name="price" pattern="[1-9][0-9]{0,14}" required></label>' +
    '<label><input type="checkbox" required> 公开此版本、计价和收款钱包标识。请勿填写凭据。</label>') +
    '<button class="primary">' + (model ? '预留预算并创建配额' : '发布并生成配置链接') + '</button>';
  for (const w of wallets) form.elements.wallet.add(new Option(w.unit + ' · ' + w.id, w.id));
  panel.append(form);
  const key = crypto.randomUUID();
  form.onsubmit = async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    if (button.disabled) return;
    const v = Object.fromEntries(new FormData(form));
    if (!wallets.some(w => w.id === v.wallet)) return;
    if (!model && (!v.service.trim() || !v.unit.trim() || !v.revision.trim() || v.meter.startsWith('app.'))) {
      status.textContent = '请填写服务、版本和单位，计量项无需 app. 前缀。';
      return;
    }
    if (model && (Number(v.capacity) <= 0 || (model.price_atoms && !BigInt(v.budget)) ||
        new Date(v.end) <= new Date(v.start) || new Date(v.end) <= new Date())) {
      status.textContent = '请检查资源、用量上限、预算和起止时间。';
      return;
    }
    button.disabled = true;
    try {
      const result = model ? await ledgerRpc('bifurcate_quota_create', {
        p_model:id, p_wallet:v.wallet, p_resource_ref:model.quota_resource, p_capacity:v.capacity,
        p_starts:new Date(v.start).toISOString(), p_ends:new Date(v.end).toISOString(),
        p_allow_provider:v.delegate === 'on', p_budget_atoms:v.budget, p_key:key
      }) : await ledgerRpc('bifurcate_model_register', {
        p_owner_account:v.wallet, p_name:v.service.trim(), p_revision:v.revision.trim(),
        p_meter:"app." + v.meter, p_measurement_unit:v.unit.trim(), p_bundle_quantity:1,
        p_price_atoms:v.price, p_public:true
      });
      if (!/^[a-f0-9-]{36}$/.test(result.id)) throw Error();
      form.remove();
      if (model) window.catalogRememberQuota?.(result.id, model.quota_resource);
      status.textContent = model ? '配额已创建 · ' + result.id : '公开配置链接';
      if (model) {
        const link = document.createElement('a');
        link.href = '/#usage/quotas/' + result.id;
        link.textContent = '在「用量与配额」查看、对账或关闭这个配额';
        panel.append(link);
      }
      if (!model) {
        const link = document.createElement('a');
        link.href = '/#bifurcate/' + result.id;
        link.textContent = link.href;
        panel.append(link);
      }
    } catch {
      status.textContent = '未确认结果。请核对账本，重试时保留当前页面和参数。';
      button.disabled = false;
    }
  };
}
