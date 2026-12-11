const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { connectDB, disconnectDB } = require('../src/config/db');
const { Laboratory, Test, TestGroup } = require('../src/models');

const getOption = (name) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? null : process.argv[index + 1];
};

const parseExport = (filePath, label) => {
  if (!filePath) throw new Error(`Supply ${label} with its JSON export path.`);
  const raw = fs.readFileSync(path.resolve(filePath), 'utf8');
  const records = mongoose.mongo.BSON.EJSON.parse(raw, { relaxed: false });
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`${label} must be a non-empty JSON array.`);
  }
  return records;
};

const findLaboratoryId = (records, label) => {
  const ids = [...new Set(records.map((record) => String(record.laboratoryId || '')).filter(Boolean))];
  if (ids.length !== 1) throw new Error(`${label} must contain exactly one laboratoryId.`);
  return ids[0];
};

const remapGroupLaboratory = (group, laboratoryId) => ({
  ...group,
  laboratoryId,
  panels: Array.isArray(group.panels)
    ? group.panels.map((panel) => ({ ...panel, laboratoryId }))
    : group.panels,
});

const restore = async () => {
  const tests = parseExport(getOption('--tests'), '--tests');
  const groups = parseExport(getOption('--groups'), '--groups');
  const laboratoryCode = getOption('--laboratory');
  const apply = process.argv.includes('--apply');
  if (!laboratoryCode) throw new Error('Supply --laboratory with the destination laboratory code.');
  const testLaboratoryId = findLaboratoryId(tests, 'Test export');
  const groupLaboratoryId = findLaboratoryId(groups, 'Group export');
  if (testLaboratoryId !== groupLaboratoryId) {
    throw new Error('Test and group exports belong to different laboratories.');
  }

  await connectDB();
  try {
    const laboratory = await Laboratory.findOne({ code: laboratoryCode.trim().toUpperCase() }).select('_id code').lean();
    if (!laboratory) throw new Error(`Destination laboratory ${laboratoryCode} does not exist in this database.`);
    const laboratoryId = laboratory._id;
    const importedTests = tests.map((document) => ({ ...document, laboratoryId }));
    const importedGroups = groups.map((document) => remapGroupLaboratory(document, laboratoryId));

    const [existingTests, existingGroups] = await Promise.all([
      Test.countDocuments({ laboratoryId }),
      TestGroup.countDocuments({ laboratoryId }),
    ]);
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', exportLaboratoryId: testLaboratoryId, destinationLaboratoryCode: laboratory.code, destinationLaboratoryId: String(laboratoryId), existingTests, existingGroups, importTests: importedTests.length, importGroups: importedGroups.length }));
    if (!apply) return;

    await Test.collection.bulkWrite(importedTests.map((document) => ({
      replaceOne: { filter: { _id: document._id }, replacement: document, upsert: true },
    })), { ordered: true });
    await TestGroup.collection.bulkWrite(importedGroups.map((document) => ({
      replaceOne: { filter: { _id: document._id }, replacement: document, upsert: true },
    })), { ordered: true });

    const testIds = importedTests.map((document) => document._id);
    const groupIds = importedGroups.map((document) => document._id);
    const [removedTests, removedGroups] = await Promise.all([
      Test.deleteMany({ laboratoryId, _id: { $nin: testIds } }),
      TestGroup.deleteMany({ laboratoryId, _id: { $nin: groupIds } }),
    ]);
    const [finalTests, finalGroups] = await Promise.all([
      Test.countDocuments({ laboratoryId }),
      TestGroup.countDocuments({ laboratoryId }),
    ]);
    if (finalTests !== importedTests.length || finalGroups !== importedGroups.length) {
      throw new Error(`Restore verification failed: expected ${importedTests.length} tests and ${importedGroups.length} groups, received ${finalTests} tests and ${finalGroups} groups.`);
    }
    console.log(JSON.stringify({ restoredTests: finalTests, restoredGroups: finalGroups, removedTests: removedTests.deletedCount, removedGroups: removedGroups.deletedCount }));
  } finally {
    await disconnectDB();
  }
};

restore().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
