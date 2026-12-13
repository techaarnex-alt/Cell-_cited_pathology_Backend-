// Read-only catalogue and activation audit. Never load application startup hooks.
require('dotenv').config();
const mongoose = require('mongoose');
const { matchFormulaTarget } = require('../src/utils/formulaTargets');

async function inspect() {
  const laboratoryId = new mongoose.Types.ObjectId(process.argv[2]);
  await mongoose.connect(process.env.MONGODB_URI, { autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 5000 });
  const db = mongoose.connection.db;
  const filter = { laboratoryId: { $in: [laboratoryId, null] }, isActive: { $ne: false } };
  const groups = await db.collection('testgroups').find(filter, { projection: { tests: 1, panels: 1 } }).toArray();
  const masters = await db.collection('tests').find(filter, { projection: { name: 1, parameters: 1, unit: 1 } }).toArray();
  const services = groups.flatMap(g => [...(g.tests || []), ...(g.panels || [])]).filter(s => s.isActive !== false);
  const formulas = await db.collection('formulas').find({ laboratoryId }).toArray();
  console.log('Lab formula count', formulas.length);
  for (const key of ['inr', 'pct', 'plcc']) {
    const record = formulas.find(f => f.key?.toLowerCase().replace(/[^a-z0-9]/g, '') === key);
    const definition = record?.versions?.at(-1)?.definition || {};
    console.log(key, record ? { activeVersion: record.activeVersion, expression: definition.expression } : 'Formula key missing');
    const matches = [];
    for (const service of [...services, ...masters]) {
      for (const p of service.parameters?.length ? service.parameters : [service]) {
        if (p.isActive === false || !matchFormulaTarget(p.name, [{ key, definition }])) continue;
        matches.push({ service: service.name, name: p.name.trim(), unit: p.unit, id: String(p.id || p._id || ''),
          source: masters.includes(service) ? 'master' : 'catalogue' });
      }
    }
    console.table(matches);
    if (!matches.some(m => m.source === 'catalogue')) console.warn(key, 'No active grouped catalogue target found');
    if (key === 'inr' && record) {
      const configs = await db.collection('parameterconfigurations').find({ laboratoryId,
        'approved.formula.formulaId': String(record._id), 'approved.formula.version': record.activeVersion }).toArray();
      console.log('Approved INR mappings with both constants', configs.filter(c => ['meanNormalPT', 'isi'].every(v =>
        c.approved.formula.bindings.some(b => b.variable === v && b.constant > 0))).length);
    }
  }
}
if (!/^[0-9a-f]{24}$/i.test(process.argv[2])) throw new Error('Supply a laboratory ID.');
inspect().catch(error => {
  console.error('Audit failed', error.name, error.code, error.syscall);
  process.exitCode = 1;
}).finally(() => mongoose.disconnect());
