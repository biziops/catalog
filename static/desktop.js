// Render only inside an already registered service's editor. Power operations
// always use a fresh status response, never a UID supplied by the URL.
function desktopControls(service, access, node) {
  const { owner_tenant_ref: owner, service_ref: serviceRef } = service;
  if (serviceRef === 're8ch/merchant/codex-owner') {
    return owner === 're8ch' ? privateOwnerControls(serviceRef, access, node) : '';
  }
  if (!access.desktop(owner, serviceRef)) return '';
  const status = node('p', { role: 'status', class: 'note', text: '查询桌面状态后可以管理虚拟机。' });
  const actions = node('div', { class: 'row' });
  const labels = { Absent: '尚未创建', Provisioning: '正在准备', Stopped: '已关机', Starting: '正在启动',
    Running: '运行中', Stopping: '正在关机', Deleting: '正在删除', Error: '启动异常' };
  const control = (text, action, uid) => node('button', { type: 'button', text, on: { click: () => run(action, uid) } });
  const refresh = () => control('查询状态', 'status');
  let busy = false;
  async function run(action, uid) {
    if (busy || !access.desktop(owner, serviceRef)) return;
    if (action === 'delete' && !window.confirm(`确认删除 ${serviceRef} 的已关机虚拟机？独立磁盘和浏览器资料将保留。`)) return;
    if (action === 'network_detach' &&
        !window.confirm(`为 ${serviceRef} 配置绝对定位鼠标并断开虚拟机网络？桌面将保持关机，磁盘和浏览器资料将保留。`)) return;
    if (action === 'network_attach' &&
        !window.confirm(`将 ${serviceRef} 接入 Google 登录专用代理？桌面将保持关机。只有已批准的网络策略生效后才能接入。`)) return;
    busy = true;
    actions.replaceChildren();
    status.textContent = '正在核对虚拟机状态…';
    try {
      const body = { serviceRef, action };
      if (uid) body.expectedUid = uid;
      const result = await catalogApi('desktopWorkload', { body });
      if (result.tenantRef !== owner || result.serviceRef !== serviceRef ||
          result.namespace !== 're8ch-desktop' || !Object.hasOwn(labels, result.phase) ||
          (uid && uid !== result.uid) || (result.phase === 'Absent' ? result.uid !== '' :
            !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(result.uid))) {
        throw Error('unexpected desktop state');
      }
      if (action === 'network_detach' && (result.phase !== 'Stopped' || result.networkMode !== 'offline')) {
        throw Error('unconfirmed pointer upgrade');
      }
      if (action === 'network_attach' && (result.phase !== 'Stopped' || result.networkMode !== 'google-relay')) {
        throw Error('unconfirmed relay attachment');
      }
      status.textContent = action === 'network_attach' ? '已配置 Google 专用代理网络。桌面仍处于关机状态，启动后请验证连接。' :
        action === 'network_detach' ? '已配置绝对定位鼠标，桌面已断网并保持关机。请重新查询后启动。' :
        labels[result.phase] + (action === 'status' ? '' : '。请重新查询以确认结果。');
      actions.append(refresh());
      if (action !== 'status') return;
      switch (result.phase) {
        case 'Absent':
          actions.append(control('创建桌面', 'create'));
          break;
        case 'Stopped':
          actions.append(control('启动桌面', 'start', result.uid));
          if (serviceRef === 're8ch/merchant/desktop-a') {
            actions.append(control('离线升级鼠标定位', 'network_detach', result.uid),
              control('接入 Google 受控网络', 'network_attach', result.uid));
          }
          actions.append(control('删除虚拟机', 'delete', result.uid));
          break;
        case 'Running':
        case 'Error':
          actions.append(control('关闭桌面', 'stop', result.uid));
      }
    } catch (error) {
      status.textContent = error?.status === 403 ? '请确认当前组织和项目的工作负载权限。' :
        '未能确认虚拟机状态。请重新查询，避免重复提交。';
      actions.replaceChildren(refresh());
    } finally {
      busy = false;
    }
  }
  actions.append(refresh());
  return node('section', { class: 'card', 'aria-label': 'Linux 桌面' },
    node('h3', { text: 'Linux 桌面' }), status, actions);
}

function privateOwnerControls(serviceRef, access, node) {
  const allowed = () => access.active === 're8ch' && access.role('re8ch') === 'admin' &&
    access.can('workload', 're8ch', serviceRef);
  if (!allowed()) return '';
  const status = node('p', { role: 'status', class: 'note', text: '仅限已绑定的商家工作台本人操作。' });
  const actions = node('div', { class: 'row' });
  const control = (text, action) => node('button', { type: 'button', text, on: { click: () => run(action) } });
  const refresh = () => control('查询状态', 'status');
  let busy = false, next = 'status', image = '';
  async function run(action) {
    if (busy || !allowed() || (action !== 'status' && next !== action)) return;
    busy = true;
    next = 'status';
    actions.replaceChildren();
    status.textContent = '正在核实专属工作负载…';
    try {
      const result = await catalogApi('codexOwnerWorkload', { body: { serviceRef, action } });
      if (!allowed() || result.serviceRef !== serviceRef || result.namespace !== 're8ch-merchant-owner' ||
          result.name !== 'catalog-8730a939f4e5fc173bc9b708' || typeof result.image !== 'string' ||
          !/^ghcr\.io\/8iops\/merchant-codex@sha256:[a-f0-9]{64}$/.test(result.image) ||
          (action !== 'status' && result.image !== image)) throw Error('unconfirmed owner');
      actions.append(refresh());
      if (action === 'status') {
        if (typeof result.present !== 'boolean' || typeof result.available !== 'boolean' ||
            (!result.present && result.available)) throw Error('invalid status');
        image = result.image;
        if (!result.present) {
          status.textContent = '尚未创建。先预览专属桌面和临时登录浏览器的配置。';
          next = 'preview';
          actions.append(control('预览配置', next));
        } else if (result.available) {
          status.textContent = '工作负载已就绪。请在商家工作台完成本人授权。';
          actions.append(node('a', { href: 'https://re8ch-merchant-portal.apps.re8ch.com/', text: '打开商家工作台' }));
        } else {
          status.textContent = '工作负载已创建，尚未就绪。请稍后查询。';
        }
      } else if (action === 'preview' && result.applied === false) {
        status.textContent = '预览通过。将在 re8ch-merchant-owner 创建独立工作负载。镜像 ' + image;
        next = 'create';
        actions.append(control('创建专属工作负载', next));
      } else if (action === 'create' && result.applied === true) {
        status.textContent = '创建请求已受理。请查询状态确认是否就绪。';
      } else throw Error('unconfirmed result');
    } catch (error) {
      status.textContent = error?.status === 403 ? '请使用已绑定的 re8ch 管理员账号。' :
        error?.status === 409 ? '专用环境尚未就绪或配置已变化，请重新查询。' :
        '暂时无法确认结果，请先查询状态，避免重复提交。';
      actions.replaceChildren(refresh());
    } finally {
      busy = false;
    }
  }
  actions.append(refresh());
  return node('section', { class: 'card', 'aria-label': 'Codex 专属工作负载' },
    node('h3', { text: 'Codex 专属工作负载' }), status, actions);
}

if (typeof module !== 'undefined') module.exports = desktopControls;
