const test = require('node:test');
const assert = require('node:assert/strict');
const drafts = require('../src/constants/formulaDrafts');
const Report = require('../src/models/Report');
const Formula = require('../src/models/Formula');
const ParameterConfiguration = require('../src/models/ParameterConfiguration');
const AuditEvent = require('../src/models/AuditEvent');
const reportService = require('../src/services/report.service');
const parameterConfigurationService = require('../src/services/parameterConfiguration.service');

const definition = (key) => drafts.find((item) => item.key === key);
const query = (records) => ({ session: () => ({ lean: async () => records }) });

test('legacy draft Result Entry save attaches, recalculates, and persists an approved formula', async () => {
  const originalReportFind = Report.findOne;
  const originalFormulaFind = Formula.find;
  const originalConfigurationFind = ParameterConfiguration.find;
  const originalAuditCreate = AuditEvent.create;
  const laboratoryId = '6afea89e3c0b9ae4477e9de8';
  const actor = { _id: '6afea8aca66c8e089c37e22f', role: 'technician' };
  let saves = 0;
  const item = (id, name, unit, value = '') => ({
    _id: id,
    laboratoryId,
    reportId: '6b0e6d6cd6cd645d674a7e99',
    bookedServiceId: 'cbc-service',
    bookableTestId: 'cbc-service',
    parameterDefId: id,
    testNameSnapshot: name,
    unitSnapshot: unit,
    categorySnapshot: 'Haematology',
    value,
    toObject() { return { ...this }; },
  });
  const report = {
    _id: '6b0e6d6cd6cd645d674a7e99',
    laboratoryId,
    status: 'Draft',
    version: 1,
    sampleType: 'Blood',
    items: [item('hb', 'Haemoglobin', 'g/dL'), item('hct', 'PCV', '%'), item('mchc', 'MCHC', 'g/dL')],
    toObject() { return { ...this, items: this.items.map((row) => ({ ...row })) }; },
    async save() { saves += 1; return this; },
  };

  try {
    Report.findOne = async () => report;
    Formula.find = () => query([{
      _id: '6b0e6d6cd6cd645d674a7e13', laboratoryId, key: 'mchc', activeVersion: 1,
      versions: [{ number: 1, definition: definition('mchc'), approvedAt: new Date() }],
    }]);
    ParameterConfiguration.find = () => query([]);
    AuditEvent.create = async () => null;

    const first = await reportService.updateResults(laboratoryId, report._id, {
      expectedVersion: 1,
      // Mimics a legacy frontend payload that still includes a blank target row.
      items: [
        { reportItemId: 'hb', testName: 'Haemoglobin', value: '12' },
        { reportItemId: 'hct', testName: 'PCV', value: '36' },
        { reportItemId: 'mchc', testName: 'MCHC', value: '' },
      ],
    }, actor);

    const calculated = first.items.find((row) => row._id === 'mchc');
    assert.equal(saves, 1);
    assert.equal(first.version, 2);
    assert.equal(calculated.formulaSnapshot.formulaId, '6b0e6d6cd6cd645d674a7e13');
    assert.equal(calculated.resultConfig.control, 'calculated');
    assert.equal(calculated.calculation.status, 'CALCULATED');
    assert.equal(calculated.value, '33.33');

    const second = await reportService.updateResults(laboratoryId, report._id, {
      expectedVersion: 2,
      items: [{ reportItemId: 'hct', testName: 'PCV', value: '30' }],
    }, actor);
    assert.equal(second.version, 3);
    assert.equal(second.items.find((row) => row._id === 'mchc').value, '40.00');
  } finally {
    Report.findOne = originalReportFind;
    Formula.find = originalFormulaFind;
    ParameterConfiguration.find = originalConfigurationFind;
    AuditEvent.create = originalAuditCreate;
  }
});

test('approved formulas are discovered from existing grouped CBC, LFT, KFT, RFT, Lipid and Iron report items', async () => {
  const originalFormulaFind = Formula.find;
  const originalConfigurationFind = ParameterConfiguration.find;
  const laboratoryId = '6afea89e3c0b9ae4477e9de8';
  const item = (id, service, name, unit, value = '') => ({
    _id: id,
    laboratoryId,
    reportId: 'draft-report',
    bookedServiceId: service,
    bookableTestId: service,
    parameterDefId: id,
    testNameSnapshot: name,
    unitSnapshot: unit,
    value,
    toObject() { return { ...this }; },
  });
  const rows = [
    // CBC
    item('cbc-hct', 'cbc', 'PCV', '%', '36'), item('cbc-rbc', 'cbc', 'RBC Count', 'million/uL', '4.5'),
    item('cbc-mcv', 'cbc', 'MCV', 'fL'),
    // LFT
    item('lft-protein', 'lft', 'Total Protein', 'g/dL', '7.2'), item('lft-albumin', 'lft', 'Serum Albumin', 'g/dL', '4.2'),
    item('lft-globulin', 'lft', 'Globulin', 'g/dL'),
    // KFT and RFT can be booked independently while using the same approved formulas.
    item('kft-urea', 'kft', 'Serum Urea', 'mg/dL', '40'), item('kft-bun', 'kft', 'Blood Urea Nitrogen', 'mg/dL'),
    item('rft-urea', 'rft', 'Serum Urea', 'mg/dL', '40'), item('rft-creatinine', 'rft', 'Serum Creatinine', 'mg/dL', '1'),
    item('rft-ratio', 'rft', 'Urea/Creatinine Ratio', ''),
    // Lipid profile
    item('lipid-tg', 'lipid', 'Triglycerides', 'mg/dL', '150'), item('lipid-vldl', 'lipid', 'VLDL Cholesterol', 'mg/dL'),
    // Iron profile
    item('iron-tibc', 'iron', 'TIBC', 'ug/dL', '300'), item('iron-serum', 'iron', 'Serum Iron', 'ug/dL', '90'),
    item('iron-uibc', 'iron', 'UIBC', 'ug/dL'),
  ];
  const formulas = drafts.map((draft, index) => ({
    _id: `formula-${index}`,
    laboratoryId,
    key: draft.key,
    activeVersion: 1,
    versions: [{ number: 1, definition: draft, approvedAt: new Date() }],
  }));

  try {
    ParameterConfiguration.find = () => query([]);
    Formula.find = () => query(formulas);

    const applied = await parameterConfigurationService.snapshotConfigurations(laboratoryId, rows, null);
    parameterConfigurationService.recalculate({ items: rows, patientSnapshot: {} });

    assert.equal(applied, 6);
    for (const target of ['cbc-mcv', 'lft-globulin', 'kft-bun', 'rft-ratio', 'lipid-vldl', 'iron-uibc']) {
      const row = rows.find((candidate) => candidate._id === target);
      assert.equal(row.resultConfig.control, 'calculated');
      assert.equal(row.calculation.status, 'CALCULATED');
    }
    assert.equal(rows.find((row) => row._id === 'cbc-mcv').value, '80.0');
    assert.equal(rows.find((row) => row._id === 'lft-globulin').value, '3.00');
    assert.equal(rows.find((row) => row._id === 'kft-bun').value, '18.68');
    assert.equal(rows.find((row) => row._id === 'rft-ratio').value, '40.00');
    assert.equal(rows.find((row) => row._id === 'lipid-vldl').value, '30.00');
    assert.equal(rows.find((row) => row._id === 'iron-uibc').value, '210.00');
  } finally {
    Formula.find = originalFormulaFind;
    ParameterConfiguration.find = originalConfigurationFind;
  }
});

test('a legacy blank VLDL row with a normal input control receives its approved automatic snapshot', async () => {
  const originalFormulaFind = Formula.find;
  const originalConfigurationFind = ParameterConfiguration.find;
  const laboratoryId = '6afea89e3c0b9ae4477e9de8';
  const item = (id, name, unit, value = '') => ({
    _id: id,
    laboratoryId,
    reportId: 'legacy-lipid-draft',
    bookedServiceId: 'lipid-profile',
    bookableTestId: 'lipid-profile',
    parameterDefId: id,
    testNameSnapshot: name,
    unitSnapshot: unit,
    value,
  });
  const triglycerides = item('tg', 'Triglycerides', 'mg/dL', '150');
  const vldl = {
    ...item('vldl', 'VLDL Cholesterol', 'mg/dL'),
    // This is the legacy state that previously made formulasOnly skip VLDL.
    resultConfig: { control: 'numeric', required: true, options: [] },
  };

  try {
    ParameterConfiguration.find = () => query([]);
    Formula.find = () => query([{
      _id: 'vldl-formula', laboratoryId, key: 'vldl', activeVersion: 1,
      versions: [{ number: 1, definition: definition('vldl'), approvedAt: new Date() }],
    }]);

    const applied = await parameterConfigurationService.snapshotConfigurations(
      laboratoryId, [triglycerides, vldl], null, { formulasOnly: true }
    );
    parameterConfigurationService.recalculate({ items: [triglycerides, vldl], patientSnapshot: {} });

    assert.equal(applied, 1);
    assert.equal(vldl.formulaSnapshot.formulaId, 'vldl-formula');
    assert.equal(vldl.resultConfig.control, 'calculated');
    assert.equal(vldl.calculation.status, 'CALCULATED');
    assert.equal(vldl.value, '30.00');
  } finally {
    Formula.find = originalFormulaFind;
    ParameterConfiguration.find = originalConfigurationFind;
  }
});
