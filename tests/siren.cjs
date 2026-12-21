const assert = require('node:assert/strict');
const hints = require('../static/siren.js');
assert.equal(hints('finops:wallet', [], 'fixed').length, 1);
assert.equal(hints('https://example.invalid', [], 'fixed').length, 2);
const result = hints('', [{method:'GET',path:'/metrics'}, {method:'POST',path:'/orders/{customer}'}], 'metered').join(' ');
for (const term of ['OpenMetrics','OpenTelemetry','扣费']) assert(result.includes(term));
assert(!result.includes('customer'));
assert(!hints('', [{method:'POST',path:'/metrics'}], 'fixed').join(' ').includes('发现 GET'));
