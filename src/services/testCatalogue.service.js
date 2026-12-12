const { loadLinkedMasters, resolveParameterUnit, referenceId, parameterId } = require('./catalogueParameters.service');
const mongoose = require('mongoose');
const TestGroup = require('../models/TestGroup');
const Test = require('../models/Test');
const ApiError = require('../utils/ApiError');
const ERROR_CODES = require('../constants/errorCodes');
const { logAuditEvent } = require('./audit.service');

const REQUIRED_CATEGORIES = [
  'Haematology',
  'Biochemistry',
  'Serology & Immunology',
  'Clinical Pathology',
  'Cytology',
  'Microbiology',
  'Endocrinology',
  'Histopathology',
  'Others',
  'Miscellaneous',
];

const buildLabFilter = (laboratoryId, extra = {}) => {
  const filter = { ...extra };
  if (laboratoryId) {
    filter.$or = [
      { laboratoryId },
      { laboratoryId: null },
      { laboratoryId: { $exists: false } },
    ];
  }
  return filter;
};

const normaliseCategory = (value) => String(value || 'Others').trim().toLowerCase();
const sourceId = (record) => String(record?.id || record?._id || '');
const isScopedRecord = (record, laboratoryId) => !laboratoryId ||
  !record?.laboratoryId || String(record.laboratoryId) === String(laboratoryId);
const recordCodes = (record) => [record?.code, record?.testCode]
  .map((value) => String(value || '').trim().toLowerCase())
  .filter(Boolean);
const recordReferenceIds = (record) => [
  record?.id,
  record?._id,
  record?.testId,
  record?.masterTestId,
  record?.sourceTestId,
].map(referenceId).filter(Boolean);
const recordIdentityKeys = (record) => [
  ...recordReferenceIds(record).map((value) => `id:${value}`),
  ...recordCodes(record).map((value) => `code:${value}`),
];

const categoryOrderFor = (category, groups) => {
  const group = groups.find((item) => normaliseCategory(item.name) === normaliseCategory(category));
  if (group && group.order !== undefined) return Number(group.order);
  const fallback = REQUIRED_CATEGORIES.findIndex((name) => normaliseCategory(name) === normaliseCategory(category));
  return fallback === -1 ? 999 : fallback + 1;
};

const nestedCatalogueTests = (groups, laboratoryId) => {
  const tests = [];
  const seenIdentities = new Set();

  groups
    .filter((group) => isScopedRecord(group, laboratoryId))
    .sort((left, right) => Number(Boolean(right.laboratoryId)) - Number(Boolean(left.laboratoryId)))
    .forEach((group) => {
      const addEmbeddedRecord = (test, index, source) => {
        if (!test) return;
        const id = sourceId(test);
        const identityKeys = recordIdentityKeys(test);
        const key = id ? `id:${id}` : `${source}:${String(group._id)}:${index}`;
        if (identityKeys.some((identity) => seenIdentities.has(identity)) || seenIdentities.has(key)) return;
        identityKeys.forEach((identity) => seenIdentities.add(identity));
        seenIdentities.add(key);

        const parameters = Array.isArray(test.parameters) ? test.parameters : [];
        // A panel shell with no stored parameter definitions cannot produce a
        // correct Result Entry. Its matching rich service remains canonical.
        if (source === 'panel' && parameters.length === 0) return;
        tests.push({
          ...test,
          id: id || key,
          _id: String(test._id || test.id || key),
          category: group.name,
          categoryId: String(group._id),
          categoryOrder: categoryOrderFor(group.name, groups),
          order: test.order !== undefined ? Number(test.order) : index + 1,
          testType: source === 'panel' ? 'panel' : (test.testType || (parameters.length > 1 ? 'multi_parameter' : 'single_parameter')),
          status: test.status || (test.isActive === false ? 'inactive' : 'active'),
          isActive: test.isActive !== false && test.status !== 'inactive',
          parameters,
          parameterCount: parameters.length,
          catalogueSource: source,
        });
      };

      (group.tests || []).forEach((test, index) => addEmbeddedRecord(test, index, 'nested'));
      (group.panels || []).forEach((panel, index) => addEmbeddedRecord(panel, index, 'panel'));
    });

  return tests;
};

const standaloneCatalogueTests = (records, groups, embeddedIds) => {
  const seen = new Set();
  return records.reduce((tests, test, index) => {
    const id = String(test._id || test.id || '');
    const identityKeys = recordIdentityKeys(test);
    if (!id || identityKeys.some((identity) => embeddedIds.has(identity)) || seen.has(id)) return tests;
    seen.add(id);

    // A standalone Test document is already a bookable record. Do not invent
    // parameter documents for it: only return parameter data that exists in
    // MongoDB so IDs and formulas remain source-of-truth values.
    const parameters = Array.isArray(test.parameters) ? test.parameters : [];
    const category = test.category || 'Others';
    tests.push({
      ...test,
      id,
      _id: id,
      category,
      categoryId: null,
      categoryOrder: categoryOrderFor(category, groups),
      order: test.sortOrder !== undefined ? Number(test.sortOrder) : (test.order !== undefined ? Number(test.order) : index + 1),
      testType: test.testType || (parameters.length > 1 ? 'multi_parameter' : 'single_parameter'),
      status: test.status || (test.isActive === false ? 'inactive' : 'active'),
      isActive: test.isActive !== false && test.status !== 'inactive',
      parameters,
      parameterCount: parameters.length,
      catalogueSource: 'standalone',
    });
    return tests;
  }, []);
};

const catalogueRows = (groups, standaloneTests, laboratoryId) => {
  const embedded = nestedCatalogueTests(groups, laboratoryId);
  const embeddedIds = new Set();

  // A master Test referenced by an embedded service parameter is metadata for
  // that service, not a second bookable row. Keep the document untouched and
  // available by ID, but do not display it again in the booking catalogue.
  embedded.forEach((test) => {
    recordIdentityKeys(test).forEach((identity) => embeddedIds.add(identity));
    (test.parameters || []).forEach((parameter) => {
      recordIdentityKeys(parameter).forEach((identity) => embeddedIds.add(identity));
    });
  });

  return [...embedded, ...standaloneCatalogueTests(standaloneTests, groups, embeddedIds)];
};

/**
 * Get category counts from both standalone tests and embedded services.
 * Embedded services remain authoritative for their own IDs and parameters.
 */
const getCategories = async (laboratoryId) => {
  const [groups, standaloneTests] = await Promise.all([
    TestGroup.find(buildLabFilter(laboratoryId)).sort({ order: 1, name: 1 }).lean(),
    Test.find(buildLabFilter(laboratoryId)).sort({ category: 1, name: 1, investigation: 1, _id: 1 }).lean(),
  ]);
  const rows = catalogueRows(groups, standaloneTests, laboratoryId);
  const categoryNames = new Map();
  groups.forEach((group) => categoryNames.set(normaliseCategory(group.name), group.name));
  standaloneTests.forEach((test) => categoryNames.set(normaliseCategory(test.category), test.category || 'Others'));
  REQUIRED_CATEGORIES.forEach((name) => categoryNames.set(normaliseCategory(name), categoryNames.get(normaliseCategory(name)) || name));

  const categories = [...categoryNames.entries()].map(([key, name], index) => {
    const group = groups.find((item) => normaliseCategory(item.name) === key) || null;
    const categoryRows = rows.filter((row) => normaliseCategory(row.category) === key);
    const nestedRows = categoryRows.filter((row) => row.catalogueSource === 'nested');
    const panelRows = categoryRows.filter((row) => row.catalogueSource === 'panel');
    const individualRows = categoryRows.filter((row) => row.catalogueSource === 'standalone');
    return {
      _id: group?._id || null,
      id: group ? String(group._id) : `standard-${key.replace(/[^a-z0-9]+/g, '-')}`,
      name,
      order: categoryOrderFor(name, groups) || index + 1,
      labSmartCategoryId: group?.labSmartCategoryId || null,
      catalogueTestCount: nestedRows.length + individualRows.length,
      nestedTestCount: nestedRows.length,
      nestedParameterCount: [...nestedRows, ...panelRows].reduce((sum, row) => sum + row.parameterCount, 0),
      panelCount: panelRows.length,
      individualTestCount: individualRows.length,
      individualActiveCount: individualRows.filter((row) => row.isActive).length,
      isActive: group ? group.isActive !== false : true,
    };
  }).sort((left, right) => left.order - right.order || left.name.localeCompare(right.name));

  const nestedRows = rows.filter((row) => row.catalogueSource === 'nested');
  const panelRows = rows.filter((row) => row.catalogueSource === 'panel');
  const individualRows = rows.filter((row) => row.catalogueSource === 'standalone');

  return {
    categories,
    totals: {
      catalogueTests: nestedRows.length + individualRows.length,
      nestedTests: nestedRows.length,
      nestedParameters: [...nestedRows, ...panelRows].reduce((sum, row) => sum + row.parameterCount, 0),
      panels: panelRows.length,
      individualTests: individualRows.length,
    },
  };
};

/**
 * Get tests for a specific category or All categories
 */
const getCategoryTests = async (laboratoryId, categoryName, query = {}) => {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = query.limit !== undefined ? Math.max(0, parseInt(query.limit, 10)) : 25; // 0 means show all
  const search = (query.search || '').trim().toLowerCase();
  const testTypeFilter = (query.testType || '').trim().toLowerCase();
  const statusFilter = (query.status || '').trim().toLowerCase();

  const isAll = !categoryName || categoryName === 'All';
  const [groups, standaloneTests] = await Promise.all([
    TestGroup.find(buildLabFilter(laboratoryId)).sort({ order: 1, name: 1 }).lean(),
    Test.find(buildLabFilter(laboratoryId)).sort({ category: 1, name: 1, investigation: 1, _id: 1 }).lean(),
  ]);
  let allTests = catalogueRows(groups, standaloneTests, laboratoryId);
  if (!isAll) {
    const categoryKey = normaliseCategory(categoryName);
    allTests = allTests.filter((test) => normaliseCategory(test.category) === categoryKey);
  }

  // Filter by search
  if (search) {
    allTests = allTests.filter((t) => {
      const name = (t.name || '').toLowerCase();
      const shortName = (t.shortName || '').toLowerCase();
      const code = (t.code || '').toLowerCase();
      const testCode = (t.testCode || '').toLowerCase();
      const investigation = (t.investigation || '').toLowerCase();
      const cat = (t.category || '').toLowerCase();
      const unit = (t.unit || '').toLowerCase();
      const paramMatches = Array.isArray(t.parameters) && t.parameters.some((p) =>
        [p.name, p.unit, p.referenceRange, p.code].some((value) => String(value || '').toLowerCase().includes(search))
      );

      return (
        name.includes(search) ||
        shortName.includes(search) ||
        code.includes(search) ||
        testCode.includes(search) ||
        investigation.includes(search) ||
        cat.includes(search) ||
        unit.includes(search) ||
        paramMatches
      );
    });
  }

  // Filter by testType
  if (testTypeFilter && testTypeFilter !== 'all') {
    allTests = allTests.filter((t) => (t.testType || '').toLowerCase() === testTypeFilter);
  }

  // Filter by status
  if (statusFilter && statusFilter !== 'all') {
    allTests = allTests.filter((t) => (t.status || '').toLowerCase() === statusFilter);
  }

  // Sort by order within category, then category order
  allTests.sort((a, b) => {
    if (a.categoryOrder !== b.categoryOrder) {
      return a.categoryOrder - b.categoryOrder;
    }
    if ((a.order || 0) !== (b.order || 0)) return (a.order || 0) - (b.order || 0);
    return String(a.name || a.investigation || '').localeCompare(String(b.name || b.investigation || ''));
  });

  const totalItems = allTests.length;
  let paginatedTests = allTests;

  if (limit > 0) {
    const skip = (page - 1) * limit;
    paginatedTests = allTests.slice(skip, skip + limit);
  }

  return {
    tests: paginatedTests,
    pagination: {
      page,
      limit,
      total: totalItems,
      pages: limit > 0 ? Math.ceil(totalItems / limit) : 1,
    },
  };
};

/**
 * Get single test details by testId, with populated parameters from `tests`
 */
const getTestById = async (laboratoryId, testId) => {
  if (!testId) {
    throw ApiError.badRequest('Test ID is required');
  }

  const groups = await TestGroup.find(buildLabFilter(laboratoryId)).lean();
  const orderedGroups = [...groups].sort((left, right) => {
    const leftLocal = String(left.laboratoryId || '') === String(laboratoryId || '');
    const rightLocal = String(right.laboratoryId || '') === String(laboratoryId || '');
    return Number(rightLocal) - Number(leftLocal);
  });

  let foundTest = null;
  let foundGroup = null;
  let foundSource = 'nested';

  for (const group of orderedGroups) {
    const tests = Array.isArray(group.tests) ? group.tests : [];
    const nestedTest = tests.find(
      (item) => String(item.id || item._id) === String(testId)
    );
    const panel = !nestedTest && Array.isArray(group.panels)
      ? group.panels.find((item) => String(item.id || item._id) === String(testId))
      : null;
    const canonicalNestedTest = panel && (!Array.isArray(panel.parameters) || panel.parameters.length === 0)
      ? tests.find((item) => {
        const panelKeys = new Set(recordIdentityKeys(panel));
        return recordIdentityKeys(item).some((identity) => panelKeys.has(identity));
      })
      : null;
    if (nestedTest || panel) {
      foundTest = nestedTest || canonicalNestedTest || panel;
      foundGroup = group;
      foundSource = panel && !canonicalNestedTest ? 'panel' : 'nested';
      break;
    }
  }

  if (!foundTest) {
    const lookup = String(testId).trim().toLowerCase();
    const standaloneCandidates = await Test.find(buildLabFilter(laboratoryId)).lean();
    const standalone = standaloneCandidates
      .filter((test) => [test._id, test.id, test.name, test.investigation, test.code, test.testCode]
        .some((value) => String(value || '').trim().toLowerCase() === lookup))
      .sort((left, right) => {
        const leftLocal = String(left.laboratoryId || '') === String(laboratoryId || '');
        const rightLocal = String(right.laboratoryId || '') === String(laboratoryId || '');
        return Number(rightLocal) - Number(leftLocal);
      })[0];
    if (!standalone) throw ApiError.notFound('Test not found in catalogue');
    return standaloneCatalogueTests([standalone], groups, new Set())[0];
  }

  // Populate parameter links from `tests` collection
  const parameters = Array.isArray(foundTest.parameters) ? [...foundTest.parameters] : [];
  const linkedTestsMap = await loadLinkedMasters(laboratoryId, parameters.map((parameter) => parameter.testId));

  const populatedParameters = parameters.map((p, idx) => {
    const linkedId = referenceId(p.testId) || null;
    const linkedDoc = linkedId ? linkedTestsMap.get(linkedId) : null;

    return {
      ...p,
      id: parameterId(p) || String(idx + 1),
      _id: String(p._id || p.id || idx + 1),
      order: p.order !== undefined ? p.order : idx + 1,
      name: p.name || linkedDoc?.name || '',
      testId: linkedId || p.testId || null,
      status: p.status || (linkedDoc ? 'linked' : 'unlinked'),
      unit: resolveParameterUnit(p.unit, linkedDoc?.unit),
      unitOverride: p.unit || '',
      referenceRange: p.referenceRange || linkedDoc?.referenceRange || '',
      rate: p.rate !== undefined ? p.rate : (linkedDoc?.rate || 0),
      defaultResult: p.defaultResult || '',
      inputType: p.inputType || 'numeric',
      optional: Boolean(p.optional),
      linkedDetails: linkedDoc || null,
    };
  });

  return {
    ...foundTest,
    id: String(foundTest.id || foundTest._id),
    _id: String(foundTest._id || foundTest.id),
    category: foundGroup.name,
    categoryId: String(foundGroup._id),
    categoryOrder: foundGroup.order,
    testType: foundSource === 'panel' ? 'panel' : (foundTest.testType || (populatedParameters.length > 1 ? 'multi_parameter' : 'single_parameter')),
    status: foundTest.status || (foundTest.isActive === false ? 'inactive' : 'active'),
    isActive: foundTest.isActive !== false && foundTest.status !== 'inactive',
    parameters: populatedParameters,
    parameterCount: populatedParameters.length,
  };
};

/**
 * Create a new test in a specific category
 */
const createTest = async (laboratoryId, categoryName, testData, user = null, req = null) => {
  const group = await TestGroup.findOne(
    buildLabFilter(laboratoryId, { name: new RegExp(`^${categoryName.trim()}$`, 'i') })
  );

  if (!group) {
    throw ApiError.notFound(`Category '${categoryName}' not found`);
  }

  const existingTests = Array.isArray(group.tests) ? group.tests : [];
  
  // Calculate next order
  const maxOrder = existingTests.reduce((max, t) => Math.max(max, t.order || 0), 0);
  const newId = new mongoose.Types.ObjectId().toString();

  const formattedParameters = (testData.parameters || []).map((p, idx) => ({
    id: p.id || new mongoose.Types.ObjectId().toString(),
    _id: p._id || new mongoose.Types.ObjectId().toString(),
    order: p.order !== undefined ? p.order : idx + 1,
    name: p.name || '',
    testId: p.testId ? (mongoose.isValidObjectId(p.testId) ? new mongoose.Types.ObjectId(p.testId) : p.testId) : null,
    unit: p.unit || '',
    referenceRange: p.referenceRange || '',
    defaultResult: p.defaultResult || '',
    inputType: p.inputType || 'numeric',
    rate: Number(p.rate) || 0,
    optional: Boolean(p.optional),
    status: p.status || 'active',
  }));

  const newTest = {
    id: newId,
    _id: newId,
    order: testData.order !== undefined ? Number(testData.order) : maxOrder + 1,
    name: (testData.name || '').trim(),
    shortName: (testData.shortName || '').trim(),
    code: (testData.code || '').trim().toUpperCase(),
    testType: testData.testType || (formattedParameters.length > 1 ? 'multi_parameter' : 'single_parameter'),
    unit: testData.unit || '',
    inputType: testData.inputType || 'numeric',
    defaultResult: testData.defaultResult || '',
    referenceRange: testData.referenceRange || '',
    rate: Number(testData.rate) || 0,
    optional: Boolean(testData.optional),
    alertable: testData.alertable !== false,
    status: testData.status || 'active',
    orderable: testData.orderable !== false,
    note: testData.note || '',
    source: testData.source || 'user_entry',
    parameters: formattedParameters,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  group.tests.push(newTest);
  await group.save();

  const targetLabId = laboratoryId || group.laboratoryId;
  if (targetLabId) {
    await logAuditEvent({
      laboratoryId: targetLabId,
      actorId: user?._id,
      actorRole: user?.role,
      entityType: 'CATALOGUE_TEST',
      entityId: newId,
      action: 'CREATE',
      afterJson: newTest,
      reason: `Created test '${newTest.name}' in '${categoryName}'`,
      req,
    });
  }

  return {
    ...newTest,
    category: group.name,
    categoryId: String(group._id),
  };
};

/**
 * Update an existing test in the catalogue
 */
const updateTest = async (laboratoryId, testId, updateData, user = null, req = null) => {
  const groups = await TestGroup.find(buildLabFilter(laboratoryId));

  let sourceGroup = null;
  let testIndex = -1;

  for (const group of groups) {
    const tests = Array.isArray(group.tests) ? group.tests : [];
    const idx = tests.findIndex(
      (item) => String(item.id || item._id) === String(testId)
    );
    if (idx !== -1) {
      sourceGroup = group;
      testIndex = idx;
      break;
    }
  }

  if (!sourceGroup || testIndex === -1) {
    throw ApiError.notFound('Test not found in catalogue');
  }

  const existingTest = sourceGroup.tests[testIndex];
  const targetCategoryName = updateData.category ? updateData.category.trim() : sourceGroup.name;
  const isMovingCategory = targetCategoryName.toLowerCase() !== sourceGroup.name.toLowerCase();

  // Prepare updated test object
  const formattedParameters = Array.isArray(updateData.parameters)
    ? updateData.parameters.map((p, idx) => ({
        id: String(p.id || p._id || new mongoose.Types.ObjectId()),
        _id: String(p._id || p.id || new mongoose.Types.ObjectId()),
        order: p.order !== undefined ? p.order : idx + 1,
        name: p.name || '',
        testId: p.testId ? (mongoose.isValidObjectId(p.testId) ? new mongoose.Types.ObjectId(p.testId) : p.testId) : null,
        unit: p.unit || '',
        referenceRange: p.referenceRange || '',
        defaultResult: p.defaultResult || '',
        inputType: p.inputType || 'numeric',
        rate: Number(p.rate) || 0,
        optional: Boolean(p.optional),
        status: p.status || 'active',
      }))
    : existingTest.parameters;

  const updatedTest = {
    ...existingTest,
    ...updateData,
    id: String(existingTest.id || existingTest._id),
    _id: String(existingTest._id || existingTest.id),
    name: updateData.name !== undefined ? updateData.name.trim() : existingTest.name,
    shortName: updateData.shortName !== undefined ? updateData.shortName.trim() : existingTest.shortName,
    code: updateData.code !== undefined ? updateData.code.trim().toUpperCase() : existingTest.code,
    testType: updateData.testType || existingTest.testType,
    unit: updateData.unit !== undefined ? updateData.unit : existingTest.unit,
    inputType: updateData.inputType || existingTest.inputType || 'numeric',
    defaultResult: updateData.defaultResult !== undefined ? updateData.defaultResult : existingTest.defaultResult,
    referenceRange: updateData.referenceRange !== undefined ? updateData.referenceRange : existingTest.referenceRange,
    rate: updateData.rate !== undefined ? Number(updateData.rate) : existingTest.rate,
    optional: updateData.optional !== undefined ? Boolean(updateData.optional) : existingTest.optional,
    alertable: updateData.alertable !== undefined ? Boolean(updateData.alertable) : existingTest.alertable,
    status: updateData.status || existingTest.status || 'active',
    orderable: updateData.orderable !== undefined ? Boolean(updateData.orderable) : existingTest.orderable,
    order: updateData.order !== undefined ? Number(updateData.order) : existingTest.order,
    note: updateData.note !== undefined ? updateData.note : existingTest.note,
    parameters: formattedParameters,
    updatedAt: new Date(),
  };

  if (isMovingCategory) {
    // Remove from source group
    sourceGroup.tests.splice(testIndex, 1);
    await sourceGroup.save();

    // Add to target group
    const targetGroup = await TestGroup.findOne(
      buildLabFilter(laboratoryId, { name: new RegExp(`^${targetCategoryName}$`, 'i') })
    );

    if (!targetGroup) {
      throw ApiError.notFound(`Target category '${targetCategoryName}' not found`);
    }

    const maxOrder = (targetGroup.tests || []).reduce((max, t) => Math.max(max, t.order || 0), 0);
    updatedTest.order = maxOrder + 1;
    targetGroup.tests.push(updatedTest);
    await targetGroup.save();

    const targetLabId = laboratoryId || sourceGroup.laboratoryId;
    if (targetLabId) {
      await logAuditEvent({
        laboratoryId: targetLabId,
        actorId: user?._id,
        actorRole: user?.role,
        entityType: 'CATALOGUE_TEST',
        entityId: testId,
        action: 'MOVE_CATEGORY',
        beforeJson: { category: sourceGroup.name },
        afterJson: { category: targetGroup.name },
        reason: `Moved test '${updatedTest.name}' from '${sourceGroup.name}' to '${targetGroup.name}'`,
        req,
      });
    }

    return {
      ...updatedTest,
      category: targetGroup.name,
      categoryId: String(targetGroup._id),
    };
  } else {
    // If modifying a global catalogue template from a laboratory session, clone for the lab to prevent cross-lab mutation
    let groupToSave = sourceGroup;
    if (!sourceGroup.laboratoryId && laboratoryId) {
      const cloned = new TestGroup({
        ...sourceGroup.toObject(),
        _id: new mongoose.Types.ObjectId(),
        laboratoryId,
      });
      cloned.tests[testIndex] = updatedTest;
      await cloned.save();
      groupToSave = cloned;
    } else {
      sourceGroup.tests[testIndex] = updatedTest;
      await sourceGroup.save();
    }

    const targetLabId = laboratoryId || groupToSave.laboratoryId;
    if (targetLabId) {
      await logAuditEvent({
        laboratoryId: targetLabId,
        actorId: user?._id,
        actorRole: user?.role,
        entityType: 'CATALOGUE_TEST',
        entityId: testId,
        action: 'UPDATE',
        beforeJson: existingTest,
        afterJson: updatedTest,
        reason: `Updated test '${updatedTest.name}'`,
        req,
      });
    }

    return {
      ...updatedTest,
      category: sourceGroup.name,
      categoryId: String(sourceGroup._id),
    };
  }
};

/**
 * Delete / retire a test from catalogue
 */
const deleteTest = async (laboratoryId, testId, user = null, req = null) => {
  const groups = await TestGroup.find(buildLabFilter(laboratoryId));

  let sourceGroup = null;
  let testIndex = -1;

  for (const group of groups) {
    const tests = Array.isArray(group.tests) ? group.tests : [];
    const idx = tests.findIndex(
      (item) => String(item.id || item._id) === String(testId)
    );
    if (idx !== -1) {
      sourceGroup = group;
      testIndex = idx;
      break;
    }
  }

  if (!sourceGroup || testIndex === -1) {
    throw ApiError.notFound('Test not found in catalogue');
  }

  const removed = sourceGroup.tests.splice(testIndex, 1)[0];
  await sourceGroup.save();

  const targetLabId = laboratoryId || sourceGroup.laboratoryId;
  if (targetLabId) {
    await logAuditEvent({
      laboratoryId: targetLabId,
      actorId: user?._id,
      actorRole: user?.role,
      entityType: 'CATALOGUE_TEST',
      entityId: testId,
      action: 'DELETE',
      beforeJson: removed,
      reason: `Deleted test '${removed.name}' from '${sourceGroup.name}'`,
      req,
    });
  }

  return { success: true, removedTestId: testId };
};

/**
 * 3-Level Reordering:
 * Level 1: Category reordering
 */
const reorderCategories = async (laboratoryId, orderedCategoryNames) => {
  if (!Array.isArray(orderedCategoryNames)) {
    throw ApiError.badRequest('orderedCategoryNames must be an array of category names');
  }

  const groups = await TestGroup.find(buildLabFilter(laboratoryId));
  const updates = [];

  for (let i = 0; i < orderedCategoryNames.length; i++) {
    const catName = orderedCategoryNames[i];
    const group = groups.find((g) => g.name.toLowerCase() === catName.toLowerCase());
    if (group) {
      group.order = i + 1;
      updates.push(group.save());
    }
  }

  await Promise.all(updates);
  return getCategories(laboratoryId);
};

/**
 * 3-Level Reordering:
 * Level 2: Test reordering within a category
 */
const reorderCategoryTests = async (laboratoryId, categoryName, orderedTestIds) => {
  if (!Array.isArray(orderedTestIds)) {
    throw ApiError.badRequest('orderedTestIds must be an array of test IDs');
  }

  const group = await TestGroup.findOne(
    buildLabFilter(laboratoryId, { name: new RegExp(`^${categoryName.trim()}$`, 'i') })
  );

  if (!group) {
    throw ApiError.notFound(`Category '${categoryName}' not found`);
  }

  const tests = Array.isArray(group.tests) ? group.tests : [];
  const testMap = new Map();
  tests.forEach((t) => {
    testMap.set(String(t.id || t._id), t);
  });

  const reordered = [];
  let currentOrder = 1;

  // Place tests in provided order
  orderedTestIds.forEach((id) => {
    const t = testMap.get(String(id));
    if (t) {
      t.order = currentOrder++;
      reordered.push(t);
      testMap.delete(String(id));
    }
  });

  // Append any remaining tests not in orderedTestIds
  testMap.forEach((t) => {
    t.order = currentOrder++;
    reordered.push(t);
  });

  group.tests = reordered;
  await group.save();

  return getCategoryTests(laboratoryId, categoryName, { limit: 0 });
};

/**
 * 3-Level Reordering:
 * Level 3: Parameter reordering within a test
 */
const reorderTestParameters = async (laboratoryId, testId, orderedParamIds) => {
  if (!Array.isArray(orderedParamIds)) {
    throw ApiError.badRequest('orderedParamIds must be an array of parameter IDs');
  }

  const groups = await TestGroup.find(buildLabFilter(laboratoryId));
  let targetGroup = null;
  let targetTest = null;

  for (const group of groups) {
    const tests = Array.isArray(group.tests) ? group.tests : [];
    const t = tests.find((item) => String(item.id || item._id) === String(testId));
    if (t) {
      targetGroup = group;
      targetTest = t;
      break;
    }
  }

  if (!targetGroup || !targetTest) {
    throw ApiError.notFound('Test not found in catalogue');
  }

  const params = Array.isArray(targetTest.parameters) ? targetTest.parameters : [];
  const paramMap = new Map();
  params.forEach((p) => {
    paramMap.set(String(p.id || p._id), p);
  });

  const reorderedParams = [];
  let currentOrder = 1;

  orderedParamIds.forEach((id) => {
    const p = paramMap.get(String(id));
    if (p) {
      p.order = currentOrder++;
      reorderedParams.push(p);
      paramMap.delete(String(id));
    }
  });

  paramMap.forEach((p) => {
    p.order = currentOrder++;
    reorderedParams.push(p);
  });

  targetTest.parameters = reorderedParams;
  await targetGroup.save();

  return getTestById(laboratoryId, testId);
};

/**
 * Add parameter to test
 */
const addParameter = async (laboratoryId, testId, paramData) => {
  const groups = await TestGroup.find(buildLabFilter(laboratoryId));
  let targetGroup = null;
  let targetTest = null;

  for (const group of groups) {
    const tests = Array.isArray(group.tests) ? group.tests : [];
    const t = tests.find((item) => String(item.id || item._id) === String(testId));
    if (t) {
      targetGroup = group;
      targetTest = t;
      break;
    }
  }

  if (!targetGroup || !targetTest) {
    throw ApiError.notFound('Test not found in catalogue');
  }

  const params = Array.isArray(targetTest.parameters) ? targetTest.parameters : [];
  const maxOrder = params.reduce((max, p) => Math.max(max, p.order || 0), 0);
  const newParamId = new mongoose.Types.ObjectId().toString();

  const newParam = {
    id: newParamId,
    _id: newParamId,
    order: paramData.order !== undefined ? Number(paramData.order) : maxOrder + 1,
    name: (paramData.name || '').trim(),
    testId: paramData.testId ? (mongoose.isValidObjectId(paramData.testId) ? new mongoose.Types.ObjectId(paramData.testId) : paramData.testId) : null,
    unit: paramData.unit || '',
    referenceRange: paramData.referenceRange || '',
    defaultResult: paramData.defaultResult || '',
    inputType: paramData.inputType || 'numeric',
    rate: Number(paramData.rate) || 0,
    optional: Boolean(paramData.optional),
    status: paramData.status || 'active',
  };

  params.push(newParam);
  targetTest.parameters = params;
  if (params.length > 1 && targetTest.testType === 'single_parameter') {
    targetTest.testType = 'multi_parameter';
  }

  await targetGroup.save();
  return getTestById(laboratoryId, testId);
};

/**
 * Update parameter in test
 */
const updateParameter = async (laboratoryId, testId, paramId, paramData) => {
  const groups = await TestGroup.find(buildLabFilter(laboratoryId));
  let targetGroup = null;
  let targetTest = null;

  for (const group of groups) {
    const tests = Array.isArray(group.tests) ? group.tests : [];
    const t = tests.find((item) => String(item.id || item._id) === String(testId));
    if (t) {
      targetGroup = group;
      targetTest = t;
      break;
    }
  }

  if (!targetGroup || !targetTest) {
    throw ApiError.notFound('Test not found in catalogue');
  }

  const params = Array.isArray(targetTest.parameters) ? targetTest.parameters : [];
  const paramIdx = params.findIndex((p) => String(p.id || p._id) === String(paramId));
  if (paramIdx === -1) {
    throw ApiError.notFound('Parameter not found in test');
  }

  const existingParam = params[paramIdx];
  params[paramIdx] = {
    ...existingParam,
    ...paramData,
    id: String(existingParam.id || existingParam._id),
    _id: String(existingParam._id || existingParam.id),
    name: paramData.name !== undefined ? paramData.name.trim() : existingParam.name,
    testId: paramData.testId !== undefined ? (paramData.testId && mongoose.isValidObjectId(paramData.testId) ? new mongoose.Types.ObjectId(paramData.testId) : paramData.testId) : existingParam.testId,
    unit: paramData.unit !== undefined ? paramData.unit : existingParam.unit,
    referenceRange: paramData.referenceRange !== undefined ? paramData.referenceRange : existingParam.referenceRange,
    defaultResult: paramData.defaultResult !== undefined ? paramData.defaultResult : existingParam.defaultResult,
    inputType: paramData.inputType || existingParam.inputType || 'numeric',
    rate: paramData.rate !== undefined ? Number(paramData.rate) : existingParam.rate,
    optional: paramData.optional !== undefined ? Boolean(paramData.optional) : existingParam.optional,
    status: paramData.status || existingParam.status || 'active',
    order: paramData.order !== undefined ? Number(paramData.order) : existingParam.order,
  };

  targetTest.parameters = params;
  await targetGroup.save();
  return getTestById(laboratoryId, testId);
};

/**
 * Remove parameter from test
 */
const removeParameter = async (laboratoryId, testId, paramId) => {
  const groups = await TestGroup.find(buildLabFilter(laboratoryId));
  let targetGroup = null;
  let targetTest = null;

  for (const group of groups) {
    const tests = Array.isArray(group.tests) ? group.tests : [];
    const t = tests.find((item) => String(item.id || item._id) === String(testId));
    if (t) {
      targetGroup = group;
      targetTest = t;
      break;
    }
  }

  if (!targetGroup || !targetTest) {
    throw ApiError.notFound('Test not found in catalogue');
  }

  const params = Array.isArray(targetTest.parameters) ? targetTest.parameters : [];
  targetTest.parameters = params.filter((p) => String(p.id || p._id) !== String(paramId));

  await targetGroup.save();
  return getTestById(laboratoryId, testId);
};

module.exports = {
  REQUIRED_CATEGORIES,
  getCategories,
  getCategoryTests,
  getTestById,
  createTest,
  updateTest,
  deleteTest,
  reorderCategories,
  reorderCategoryTests,
  reorderTestParameters,
  addParameter,
  updateParameter,
  removeParameter,
};
