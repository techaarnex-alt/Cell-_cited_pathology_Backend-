const env = require('../src/config/env');
const { connectDB, disconnectDB } = require('../src/config/db');
const { seedInitialData } = require('../src/utils/seeder');
const logger = require('../src/utils/logger');

const run = async () => {
  if (env.NODE_ENV === 'production') {
    throw new Error('Development seeding is disabled in production.');
  }

  await connectDB();
  try {
    await seedInitialData({ manual: true });
    logger.info('[Seeder] Development seed completed.');
  } finally {
    await disconnectDB();
  }
};

run().catch((error) => {
  logger.error('[Seeder] Development seed failed:', error);
  process.exitCode = 1;
});
