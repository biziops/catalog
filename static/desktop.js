// Render only inside an already registered service's editor. Power operations
// always use a fresh status response, never a UID supplied by the URL.
function desktopControls(service, access, node) {
  const { owner_tenant_ref: owner, service_ref: serviceRef } = service;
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

if (typeof module !== 'undefined') module.exports = desktopControls;
