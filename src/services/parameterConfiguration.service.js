const ParameterConfiguration = require('../models/ParameterConfiguration');
const Formula = require('../models/Formula');
const { matchFormulaTarget } = require('../utils/formulaTargets');
const { clinicalIdentityMatches, referenceId } = require('../utils/formulaDependency');
const { calculateReport } = require('../utils/formulaGraph');
const ApiError = require('../utils/ApiError');
const ERROR_CODES = require('../constants/errorCodes');
const { getResultFlag } = require('../utils/referenceRange');
const { isDeepStrictEqual } = require('node:util');

const activeFormulaEntries = (formulas) => formulas.flatMap((formula) => {
  const version = formula.versions?.find((item) => item.number === formula.activeVersion && item.approvedAt);
  return version ? [{ record: formula, key: formula.key, version, definition: version.definition }] : [];
});

const sameBookedService = (left, right) => {
  const leftId = referenceId(left?.bookedServiceId || left?.bookableTestId);
  const rightId = referenceId(right?.bookedServiceId || right?.bookableTestId);
  return Boolean(leftId && rightId && leftId === rightId);
};

// Only infer a formula when every input resolves to one unambiguous parameter
// in the same booked service. Saved parameter configurations always take
// priority, and formulas that need constants or verified external context stay
// manually configured.
const automaticFormulaAssignment = (row, rows, entries) => {
  // Never replace an observation already entered on an existing draft. It can
  // be reviewed and converted deliberately, but must not be overwritten by
  // automatic matching when the report is saved.
  if (String(row?.value ?? '').trim()) return null;
  const match = matchFormulaTarget(row.testNameSnapshot, entries);
  if (!match || match.definition.requiredContext) return null;
  const bindings = [];

  for (const dependency of match.definition.dependencies || []) {
    if (dependency.source === 'constant') return null;
    const candidates = rows.filter((candidate) => candidate !== row && sameBookedService(candidate, row) &&
      clinicalIdentityMatches({ variable: dependency.variable, sourceType: 'local' }, candidate, dependency));
    if (candidates.length !== 1 || !candidates[0].parameterDefId) return null;
    const [candidate] = candidates;
    bindings.push({
      variable: dependency.variable,
      sourceType: 'local',
      parameterId: String(candidate.parameterDefId),
      sourceName: candidate.testNameSnapshot.trim(),
      sourceUnit: candidate.unitSnapshot || '',
    });
  }

  return {
    formulaId: String(match.record._id),
    version: match.version.number,
    bindings,
  };
};

async function snapshotConfigurations(laboratoryId, rows, session, { formulasOnly = false, refreshStale = false } = {}) {
  const configs = await ParameterConfiguration.find({
    laboratoryId, approved: { $ne: null },
    $or: [
      { testId: { $in: rows.flatMap((row) => [row.bookableTestId, row.testId].filter(Boolean).map(String)) } },
      { testId: null, parameterId: { $in: rows.map((row) => referenceId(row.parameterDefId)).filter((id) => id && id !== 'primary') } },
    ],
  }).session(session).lean();
  const byId = new Map(configs.map((config) => [JSON.stringify([config.testId, config.parameterId]), config.approved]));
  const configuredFormulaIds = configs.map((config) => config.approved.formula?.formulaId).filter(Boolean);
  const formulas = await Formula.find({
    laboratoryId,
    $or: [{ _id: { $in: configuredFormulaIds } }, { activeVersion: { $ne: null } }],
  }).session(session).lean();
  const byFormulaId = new Map(formulas.map((formula) => [String(formula._id), formula]));
  const automaticEntries = activeFormulaEntries(formulas);
  let applied = 0;
  for (const row of rows) {
    if (formulasOnly && String(row.value ?? '').trim() !== '') continue;
    const parameter = referenceId(row.parameterDefId) || 'primary';
    const service = referenceId(row.bookableTestId);
    const config = byId.get(JSON.stringify([service, parameter])) ||
      (parameter === service && byId.get(JSON.stringify([service, 'primary']))) ||
      (parameter !== 'primary' && byId.get(JSON.stringify([null, parameter])));
    const inherited = row.testId && byId.get(JSON.stringify([String(row.testId), 'primary']));
    const result = config?.result || (inherited?.result?.control !== 'calculated' ? inherited?.result : undefined);
    const automaticAssignment = !config?.formula && !result
      ? automaticFormulaAssignment(row, rows, automaticEntries)
      : null;
    const assignment = config?.formula || automaticAssignment;
    const formula = assignment && byFormulaId.get(String(assignment.formulaId));
    const version = formula?.versions.find((item) => item.number === assignment.version && item.approvedAt);
    const active = Boolean(version && formula.activeVersion === assignment.version);
    if (formulasOnly && !active) continue;
    const snapshot = row.formulaSnapshot;
    const refreshable = refreshStale && !row.calculationOverride && !row.calculationSourceSelections &&
      (snapshot ? snapshot.disabled || String(snapshot.formulaId) !== String(assignment?.formulaId) ||
        snapshot.version !== assignment?.version || !isDeepStrictEqual(snapshot.bindings, assignment?.bindings)
        : row.resultConfig?.control === 'calculated');
    // Legacy draft rows can carry a normal input control without an approved
    // formula snapshot. That metadata must not prevent an otherwise unique,
    // active formula from being attached to a blank output row. Preserve rows
    // that are already calculated/snapshotted unless an explicit refresh is
    // requested; non-calculated controls are safe to replace only after the
    // strict automatic-assignment checks above have succeeded.
    const alreadyCalculated = Boolean(snapshot || row.resultConfig?.control === 'calculated');
    if (formulasOnly && alreadyCalculated && !refreshable) continue;
    if (!result && !assignment) continue;
    applied++;
    row.resultConfig = result || { control: 'calculated', required: true, options: [] };
    row.optional = result ? !result.required : row.optional;
    if (assignment || result?.control === 'calculated') {
      row.value = '';
    } else {
      row.value = row.value ?? '';
      row.resultDisplay = undefined;
    }
    if (assignment) {
      row.formulaSnapshot = { ...assignment, definition: version?.definition,
        disabled: !active, automatic: Boolean(automaticAssignment) };
      const key = formula?.key?.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (active && key === 'pct') {
        row.unitSnapshot = '%';
        row.formulaSnapshot.outputDecimalPlaces = 3;
      } else if (active && key === 'plcc') {
        row.unitSnapshot = 'thou/mm³';
      } else if (version && !row.unitSnapshot?.trim()) row.unitSnapshot = version.definition.outputUnit;
    }
  }
  return applied;
}

function setObservedValue(row, input) {
  if (input.value === undefined && input.optionIds === undefined) return;
  if (row.formulaSnapshot || row.resultConfig?.control === 'calculated') {
    throw new ApiError(422, 'Calculated values are written by the server.', ERROR_CODES.INVALID_INPUT);
  }
  const config = row.resultConfig;
  const value = input.value !== undefined && input.value !== null ? String(input.value).trim() : '';
  if (['select', 'radio', 'multi-select'].includes(config?.control)) {
    const ids = input.optionIds ?? (value ? [value] : []);
    const options = ids.map((id) => config.options.find((option) => option.id === id && option.isActive));
    if (options.some((option) => !option) || new Set(ids).size !== ids.length ||
        (config.control !== 'multi-select' && ids.length > 1)) {
      throw new ApiError(422, 'Invalid result option.', ERROR_CODES.INVALID_INPUT);
    }
    row.selectedOptions = options;
    row.value = options.map((option) => option.value).join(', ');
    row.resultDisplay = options.map((option) => option.reportLabel || option.label).join(', ');
    row.resultFlag = options.some((option) => option.interpretation === 'abnormal') ? 'A' : '';
    if (!row.formulaSnapshot && row.calculation !== undefined) row.calculation = undefined;
    return;
  }
  if (input.optionIds !== undefined) throw new ApiError(422, 'This field does not accept option IDs.', ERROR_CODES.INVALID_INPUT);
  if (value && ['numeric', 'integer', 'decimal'].includes(config?.control) &&
      (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) || !Number.isFinite(Number(value)) ||
      (config.control === 'integer' && !Number.isInteger(Number(value))))) {
    throw new ApiError(422, 'Enter a valid numeric result.', ERROR_CODES.INVALID_INPUT);
  }
  row.value = value;
  row.resultDisplay = config ? value : undefined;
  if (!row.formulaSnapshot && row.calculation !== undefined) row.calculation = undefined;
}

function recalculate(report) {
  const results = calculateReport(report);
  for (const row of report.items) {
    const result = row._id != null || row.reportItemId != null
      ? results.get(String(row._id ?? row.reportItemId))
      : undefined;
    if (result && row.formulaSnapshot) {
      const { overrideInputSignature, ...calculation } = result;
      if (overrideInputSignature !== undefined) {
        row.calculationOverride = { ...row.calculationOverride, inputSignature: overrideInputSignature };
      }
      row.calculation = calculation;
      row.value = result.value != null ? String(result.value) : '';
      row.resultDisplay = row.value;
    } else if (!row.formulaSnapshot) {
      if (row.calculation !== undefined) row.calculation = undefined;
      if (row.resultConfig?.control && !['select', 'radio', 'multi-select'].includes(row.resultConfig.control)) {
        row.resultDisplay = row.value != null ? String(row.value) : '';
      } else if (!row.resultConfig) {
        row.resultDisplay = undefined;
      }
    }
    if (!['select', 'radio', 'multi-select'].includes(row.resultConfig?.control)) {
      row.resultFlag = getResultFlag(row.value, row.rangeSnapshot, row.alertableSnapshot, report.patientSnapshot?.gender);
    }
    row.isOutOfRange = Boolean(row.resultFlag);
  }
}

async function getFormulaPreviews(laboratoryId, rows) {
  const candidates = rows.filter((row) => !row.formulaSnapshot && row.testNameSnapshot);
  if (!candidates.length) return {};
  const records = await Formula.find({
    $or: [{ laboratoryId, 'versions.0': { $exists: true } },
      { laboratoryId: null, status: 'draft', approvalStatus: 'pending', isActive: false, expression: { $type: 'string' } }],
  }).lean();
  const configurations = await ParameterConfiguration.find({ laboratoryId,
    testId: { $in: [null, ...candidates.map((row) => row.bookableTestId).filter(Boolean)] },
  }).lean();
  const { adaptFormula } = require('./labSeed.service');
  const byKey = new Map();
  for (const record of records) {
    const version = record.versions?.find((item) => item.number === record.activeVersion) || record.versions?.at(-1);
    const seed = version ? null : adaptFormula(record);
    const key = seed?.key || record.key;
    if (!byKey.has(key) || record.laboratoryId) {
      byKey.set(key, { record, key, version, definition: version?.definition || seed.definition });
    }
  }
  const entries = [...byKey.values()];
  const previews = {};
  for (const row of candidates) {
    const match = matchFormulaTarget(row.testNameSnapshot, entries);
    if (!match) continue;
    const { record, version, definition } = match;
    const config = configurations.find((item) => item.testId === row.bookableTestId &&
      item.parameterId === (row.parameterDefId || 'primary')) ||
      configurations.find((item) => item.testId == null && item.parameterId !== 'primary' &&
        item.parameterId === referenceId(row.parameterDefId));
    const active = version?.approvedAt && version.number === record.activeVersion;
    const assignmentMessage = !active ? 'Approve and enable this formula in Formula Management.'
      : !config?.draft?.formula ? 'Assign this formula to this parameter and approve the configuration.'
      : !config.approved?.formula ? 'The formula assignment is saved as a draft and needs approval.'
      : row.value?.trim() ? 'This draft already has a manual result. Use a new booking to test calculation.'
      : 'The current formula assignment has not loaded into this report. Reopen Result Entry.';
    previews[String(row._id)] = { formulaId: String(record._id), version: version?.number || 1,
      definition, pendingAssignment: true, assignmentMessage,
      testId: row.bookableTestId, parameterId: row.parameterDefId, category: row.categorySnapshot };
  }
  return previews;
}

module.exports = {
  getFormulaPreviews,
  snapshotConfigurations,
  setObservedValue,
  recalculate,
  automaticFormulaAssignment,
};
