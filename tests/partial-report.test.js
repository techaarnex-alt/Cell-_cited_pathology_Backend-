const test = require('node:test');
const assert = require('node:assert/strict');
const Report = require('../src/models/Report');
const AuditEvent = require('../src/models/AuditEvent');
const { finalizeReport, reopenReport } = require('../src/services/report.service');
const { finalizeReportSchema } = require('../src/validators/report.validator');

test('partial CBC preserves booked rows for reopening and re-finalisation', async (t) => {
  const laboratoryId = '6afea89e3c0b9ae4477e9de8';
  const actor = { _id: laboratoryId, role: 'administrator' };
  const report = new Report({ laboratoryId, status: 'Draft', items: [
    { testNameSnapshot: 'Basophils', value: '' },
    { testNameSnapshot: 'RBC Count', value: '' },
  ] });
  t.mock.method(Report, 'findOne', async () => report);
  t.mock.method(AuditEvent, 'create', async () => ({}));
  report.save = async () => report;
  const finalize = (data) => finalizeReport(laboratoryId, report.id, data, actor);
  const partial = await finalizeReportSchema.validateAsync({ allowPartial: true });
  await assert.rejects(finalize(partial), /at least one result/);
  report.items[0].value = '0';
  await assert.rejects(finalize({}), /Missing required results/);
  await finalize(partial);
  assert.equal(report.isPartial, true);
  assert.deepEqual(Array.from(report.includedResultItemIds, String), [String(report.items[0]._id)]);
  await reopenReport(laboratoryId, report.id, { reason: 'Add RBC result' }, actor);
  assert.equal(report.items.length, 2);
  assert.equal(report.finalizedRevisions[0].isPartial, true);
  report.items[1].value = '4';
  await finalize({});
  assert.equal(report.isPartial, false);
  assert.equal(report.status, 'Final');
});

test('partial mode also accepts a Widal observation without a final interpretation', async (t) => {
  const laboratoryId = '6afea89e3c0b9ae4477e9de8';
  const report = new Report({ laboratoryId, status: 'Draft', items: [{ testNameSnapshot: 'Widal' }] });
  t.mock.method(Report, 'findOne', async () => report);
  t.mock.method(AuditEvent, 'create', async () => ({}));
  report.save = async () => report;
  const submit = () => finalizeReport(laboratoryId, report.id, { allowPartial: true },
    { _id: laboratoryId, role: 'pathologist' });
  const matrix = (value) => 'CCPL-WIDAL-V1:' + JSON.stringify({ result: '', dilutions: { '1/20': value } });
  report.items[0].value = matrix('');
  await assert.rejects(submit(), /at least one result/);
  report.items[0].value = matrix('+');
  await submit();
  assert.equal(report.status, 'Final');
  assert.equal(report.isPartial, true);
});
