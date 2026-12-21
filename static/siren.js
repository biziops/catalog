// Only derived hints leave this function. Never copy user paths into metric labels.
function serviceSignals(endpoint, operations, pricing) {
  const hints = ['集群负载可先检查 CPU、内存、网络、就绪状态和容器重启。挂载卷后再检查剩余容量。'];
  const routes = operations.filter(op => op.path.startsWith('/'));
  if (/^https?:\/\//i.test(endpoint) || routes.length) {
    hints.push('HTTP 接口建议采集请求速率、状态码类别和耗时直方图，用 P95 对比网关与应用延迟。');
  }
  if (routes.some(op => op.method === 'GET' && op.path === '/metrics')) {
    hints.push('发现 GET /metrics。先验证 Prometheus 或 OpenMetrics 格式、访问范围和样本新鲜度，保持采集地址私有。');
  }
  if (routes.some(op => ['POST','PUT','PATCH','DELETE'].includes(op.method))) {
    hints.push('写操作建议记录业务成功率、重试和重复请求，用 OpenTelemetry 跟踪下游耗时。');
  }
  if (pricing === 'metered' || pricing === 'fixed_and_metered') {
    hints.push('按量服务可对比调用次数和已确认用量。监控采样不能作为扣费凭据。');
  }
  return hints;
}

if (typeof module !== 'undefined') module.exports = serviceSignals;
