const assert = require('assert');
const Test = require('../src/models/Test');
const TestGroup = require('../src/models/TestGroup');
const catalogue = require('../src/services/testCatalogue.service');
const { resolveEmbeddedDefinition } = require('../src/services/report.service');

const labA = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const labB = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const haemoglobinId = '111111111111111111111111';
const pcvId = '222222222222222222222222';
const glucoseId = '333333333333333333333333';
const makeParameters = (prefix, count) => Array.from({ length: count }, (_, index) => ({
  id: `${prefix}-param-${index + 1}`,
  _id: `${prefix}-param-${index + 1}`,
  testId: `${prefix}-master-${index + 1}`,
  code: `${prefix.toUpperCase()}${index + 1}`,
  name: `${prefix.toUpperCase()} parameter ${index + 1}`,
  unit: 'unit',
  referenceRange: 'reference range',
  rate: index + 1,
}));
const cbcParameters = makeParameters('cbc', 19);
cbcParameters[0] = { id: 'cbc-hb', _id: 'cbc-hb', testId: haemoglobinId, code: 'HB', name: 'Haemoglobin', unit: 'g/dL', referenceRange: '12-16', rate: 120, formula: 'Hb * 10' };
cbcParameters[1] = { id: 'cbc-pcv', _id: 'cbc-pcv', testId: pcvId, code: 'PCV', name: 'PCV', unit: '%', referenceRange: '36-46', rate: 80 };

const groups = [
  {
    _id: 'haematology-group', laboratoryId: labA, name: 'Haematology', order: 1, tests: [
      { id: 'cbc-service', _id: 'cbc-service', code: 'CBC', name: 'CBC', testType: 'multi_parameter', rate: 450, orderable: true, order: 1, parameters: cbcParameters },
      { id: 'lft-service', _id: 'lft-service', code: 'LFT', name: 'LFT', testType: 'multi_parameter', rate: 500, order: 2, parameters: makeParameters('lft', 10) },
      { id: 'kft-service', _id: 'kft-service', code: 'KFT', name: 'KFT', testType: 'multi_parameter', rate: 500, order: 3, parameters: makeParameters('kft', 9) },
      { id: 'rft-service', _id: 'rft-service', code: 'RFT', name: 'RFT', testType: 'multi_parameter', rate: 500, order: 4, parameters: makeParameters('rft', 10) },
      { id: 'lipid-service', _id: 'lipid-service', code: 'LIPID', name: 'Lipid Profile', testType: 'multi_parameter', rate: 700, order: 5, parameters: makeParameters('lipid', 6) },
    ],
    panels: [{
      id: 'cbc-empty-panel', _id: 'cbc-empty-panel', code: 'CBC', name: 'CBC', rate: 450, orderable: true, parameters: [],
    }],
  },
  { _id: 'biochemistry-group', laboratoryId: labA, name: 'Biochemistry', order: 2, tests: [], panels: [] },
  {
    _id: 'foreign-group', laboratoryId: labB, name: 'Haematology', order: 1,
    tests: [{ id: 'foreign-service', _id: 'foreign-service', name: 'Foreign CBC', parameters: [] }], panels: [],
  },
];

const standaloneTests = [
  { _id: haemoglobinId, laboratoryId: labA, name: 'Haemoglobin', category: 'Haematology', unit: 'g/dL', referenceRange: '12-16', rate: 120, isActive: true },
  { _id: pcvId, laboratoryId: labA, name: 'PCV', category: 'Haematology', unit: '%', referenceRange: '36-46', rate: 80, isActive: true },
  { _id: '555555555555555555555555', laboratoryId: labA, code: 'HB', name: 'Hemoglobin', category: 'Haematology', unit: 'g/dL', referenceRange: '12-16', rate: 120, isActive: true },
  { _id: glucoseId, laboratoryId: labA, name: 'Glucose', category: 'Biochemistry', unit: 'mg/dL', referenceRange: '70-110', rate: 90, isActive: true },
  { _id: '444444444444444444444444', laboratoryId: labB, name: 'Foreign Test', category: 'Haematology', isActive: true },
];

const scoped = (records, filter) => {
  const allowedLabIds = (filter?.$or || []).map((condition) => String(condition.laboratoryId || '')).filter(Boolean);
  return records.filter((record) => !allowedLabIds.length || allowedLabIds.includes(String(record.laboratoryId || '')) || !record.laboratoryId);
};
const query = (records) => ({
  sort() { return this; },
  select() { return this; },
  session() { return this; },
  lean: async () => records,
});

async function run() {
  const originalGroupFind = TestGroup.find;
  const originalTestFind = Test.find;
  try {
    TestGroup.find = (filter) => query(scoped(groups, filter));
    Test.find = (filter) => {
      let records = scoped(standaloneTests, filter);
      if (filter?._id?.$in) {
        const ids = new Set(filter._id.$in.map(String));
        records = records.filter((record) => ids.has(String(record._id)));
      }
      return query(records);
    };

    const categories = await catalogue.getCategories(labA);
    assert.strictEqual(categories.categories.length, 10);
    assert.strictEqual(categories.totals.catalogueTests, 6);
    assert.strictEqual(categories.totals.nestedTests, 5);
    assert.strictEqual(categories.totals.panels, 0);
    assert.strictEqual(categories.totals.individualTests, 1);
    assert.strictEqual(categories.categories.find((category) => category.name === 'Haematology').catalogueTestCount, 5);

    const haematology = await catalogue.getCategoryTests(labA, 'Haematology', { limit: 0 });
    assert.strictEqual(haematology.pagination.total, 5);
    assert.deepStrictEqual(haematology.tests.map((test) => test.id).sort(), ['cbc-service', 'lft-service', 'kft-service', 'rft-service', 'lipid-service'].sort());
    assert.ok(!haematology.tests.some((test) => test.id === 'foreign-service'));
    assert.deepStrictEqual(
      Object.fromEntries(haematology.tests.map((test) => [test.name, test.parameterCount])),
      { CBC: 19, LFT: 10, KFT: 9, RFT: 10, 'Lipid Profile': 6 },
    );

    const searched = await catalogue.getCategoryTests(labA, 'Haematology', { search: 'haemoglobin', page: 1, limit: 1 });
    assert.strictEqual(searched.pagination.total, 1);
    assert.strictEqual(searched.pagination.pages, 1);
    assert.strictEqual(searched.tests.length, 1);

    const cbc = await catalogue.getTestById(labA, 'cbc-service');
    assert.strictEqual(cbc.name, 'CBC');
    assert.strictEqual(cbc.parameters.length, 19);
    assert.strictEqual(cbc.parameters[0].referenceRange, '12-16');
    assert.strictEqual(cbc.parameters[0].linkedDetails._id, haemoglobinId);
    assert.strictEqual(cbc.parameters[0].formula, 'Hb * 10');

    const cbcPanelAlias = await catalogue.getTestById(labA, 'cbc-empty-panel');
    assert.strictEqual(cbcPanelAlias.id, 'cbc-service');
    assert.strictEqual(cbcPanelAlias.parameters.length, 19);

    const bookingDefinition = resolveEmbeddedDefinition(
      groups[0].tests,
      groups[0].panels,
      'cbc-empty-panel',
    );
    assert.strictEqual(bookingDefinition.def.id, 'cbc-service');
    assert.strictEqual(bookingDefinition.isPanel, false);
    assert.strictEqual(bookingDefinition.def.parameters.length, 19);
    assert.strictEqual(bookingDefinition.def.rate, 450);

    const glucose = await catalogue.getTestById(labA, glucoseId);
    assert.strictEqual(glucose.name, 'Glucose');
    assert.strictEqual(glucose.parameters.length, 0);

    await assert.rejects(() => catalogue.getTestById(labA, 'foreign-service'));
    console.log('Catalogue retrieval fixtures passed without database writes.');
  } finally {
    TestGroup.find = originalGroupFind;
    Test.find = originalTestFind;
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
