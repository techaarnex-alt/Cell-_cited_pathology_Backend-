const assert = require('assert');
const Test = require('../src/models/Test');
const TestGroup = require('../src/models/TestGroup');
const catalogue = require('../src/services/testCatalogue.service');

const labA = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const labB = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const haemoglobinId = '111111111111111111111111';
const pcvId = '222222222222222222222222';
const glucoseId = '333333333333333333333333';

const groups = [
  {
    _id: 'haematology-group', laboratoryId: labA, name: 'Haematology', order: 1, tests: [{
      id: 'cbc-service', _id: 'cbc-service', name: 'CBC', testType: 'multi_parameter', rate: 450, orderable: true, order: 1,
      parameters: [
        { id: 'cbc-hb', _id: 'cbc-hb', testId: haemoglobinId, name: 'Haemoglobin', unit: 'g/dL', referenceRange: '12-16', rate: 120, formula: 'Hb * 10' },
        { id: 'cbc-pcv', _id: 'cbc-pcv', testId: pcvId, name: 'PCV', unit: '%', referenceRange: '36-46', rate: 80 },
      ],
    }],
    panels: [{
      id: 'lipid-panel', _id: 'lipid-panel', name: 'Lipid Profile', rate: 700, orderable: true, parameters: [
        { id: 'lipid-total', _id: 'lipid-total', name: 'Total Cholesterol', unit: 'mg/dL', referenceRange: '<200', rate: 100 },
      ],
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
    assert.strictEqual(categories.totals.catalogueTests, 4);
    assert.strictEqual(categories.totals.nestedTests, 1);
    assert.strictEqual(categories.totals.panels, 1);
    assert.strictEqual(categories.totals.individualTests, 3);
    assert.strictEqual(categories.categories.find((category) => category.name === 'Haematology').catalogueTestCount, 3);

    const haematology = await catalogue.getCategoryTests(labA, 'Haematology', { limit: 0 });
    assert.strictEqual(haematology.pagination.total, 4);
    assert.deepStrictEqual(haematology.tests.map((test) => test.id).sort(), ['cbc-service', haemoglobinId, 'lipid-panel', pcvId].sort());
    assert.ok(!haematology.tests.some((test) => test.id === 'foreign-service'));

    const searched = await catalogue.getCategoryTests(labA, 'Haematology', { search: 'haemoglobin', page: 1, limit: 1 });
    assert.strictEqual(searched.pagination.total, 2);
    assert.strictEqual(searched.pagination.pages, 2);
    assert.strictEqual(searched.tests.length, 1);

    const cbc = await catalogue.getTestById(labA, 'cbc-service');
    assert.strictEqual(cbc.name, 'CBC');
    assert.strictEqual(cbc.parameters.length, 2);
    assert.strictEqual(cbc.parameters[0].referenceRange, '12-16');
    assert.strictEqual(cbc.parameters[0].linkedDetails._id, haemoglobinId);
    assert.strictEqual(cbc.parameters[0].formula, 'Hb * 10');

    const lipidPanel = await catalogue.getTestById(labA, 'lipid-panel');
    assert.strictEqual(lipidPanel.testType, 'panel');
    assert.strictEqual(lipidPanel.parameters[0].name, 'Total Cholesterol');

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
