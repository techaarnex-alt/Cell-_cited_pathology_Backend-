const test = require('node:test');
const assert = require('node:assert/strict');
const Formula = require('../src/models/Formula');
const Config = require('../src/models/ParameterConfiguration');
const { snapshotConfigurations, recalculate } = require('../src/services/parameterConfiguration.service');

const row = (id, name, unitSnapshot, value = '') => ({
  _id: id, parameterDefId: id, testId: null, bookedServiceId: 'service', bookableTestId: 'panel',
  testNameSnapshot: name, unitSnapshot, value,
});
const query = (data) => ({ session: () => ({ lean: async () => data }) });
const formula = (key, expression, units, outputUnit, decimalPlaces) => ({
  key, _id: key, activeVersion: 1, versions: [{ number: 1, approvedAt: new Date(), definition: {
    name: key, expression, outputUnit, decimalPlaces, outputType: 'numeric',
    dependencies: Object.entries(units).map(([variable, requiredUnit]) => ({
      variable, requiredUnit, source: ['meanNormalPT', 'isi'].includes(variable) ? 'constant' : 'measurement',
    })),
  } }],
});

test('approved platelet formulas survive a report round trip and recalculate in both engines', async (t) => {
  const formulas = [formula('pct', '(plt * mpv) / 10000', { plt: '10^9/L', mpv: 'fL' }, '%', 3),
    formula('p-lcc', '(plt * plcr) / 100', { plt: 'thou/mm3', plcr: '%' }, 'thou/mm3', 0)];
  t.mock.method(Config, 'find', () => query([]));
  t.mock.method(Formula, 'find', () => query(formulas));
  const items = [row('a', ' Platelet Count ', ' thou/mm³ ', '250'), row('b', 'Mean Platelet Volume (MPV)', 'fL', '10'),
    row('c', ' P-LCR ', '%', '40'), row('d', ' PCT ', ''), row('e', ' P-LCC ', '')];
  formulas[0].activeVersion = null;
  await snapshotConfigurations('lab', items, null);
  assert.equal(items[3].formulaSnapshot, undefined);
  formulas[0].activeVersion = 1;
  await snapshotConfigurations('lab', items, null);
  recalculate({ items });
  const restored = JSON.parse(JSON.stringify({ items }));
  assert.deepEqual(restored.items.slice(3).map(r => [r.value, r.resultDisplay, r.unitSnapshot]),
    [['0.250', '0.250', '%'], ['100', '100', 'thou/mm³']]);
  const browser = await import('../../Cell cited pathology/Cell cited pathology/src/utils/formulaEngine/formulaGraph.js');
  restored.items[0].value = '200';
  const preview = browser.calculateReport(restored);
  recalculate(restored);
  assert.deepEqual(restored.items.slice(3).map(r => r.value), ['0.200', '80']);
  for (const r of restored.items.slice(3)) assert.equal(preview.get(r._id).value, r.value);
  restored.items[1].value = '';
  recalculate(restored);
  assert.equal(restored.items[3].value, '');
});

test('INR needs approved constants and accepts a parameter-only configuration', async (t) => {
  const inr = formula('inr', 'pow(patientPT / meanNormalPT, isi)', { patientPT: 's', meanNormalPT: 's', isi: 'ratio' }, 'ratio', 2);
  t.mock.method(Formula, 'find', () => query([inr]));
  const configs = [];
  t.mock.method(Config, 'find', filter => {
    assert.ok(filter.$or.some(branch => branch.testId === null && branch.parameterId.$in.includes('out')));
    return query(configs);
  });
  const items = [row('pt', ' Patient PT ', 'secs', '18'), row('out', ' INR ', '')];
  await snapshotConfigurations('lab', items, null);
  assert.equal(items[1].formulaSnapshot, undefined);
  configs.push({ testId: null, parameterId: 'out', approved: { formula: { formulaId: 'inr', version: 1,
    bindings: [{ variable: 'patientPT', parameterId: 'pt' }, { variable: 'meanNormalPT', constant: 12 },
      { variable: 'isi', constant: 2 }] } } });
  await snapshotConfigurations('lab', items, null);
  recalculate({ items });
  assert.equal(items[1].resultDisplay, '2.25');
  items[0].value = '24';
  recalculate({ items });
  assert.equal(items[1].value, '4.00');
});
