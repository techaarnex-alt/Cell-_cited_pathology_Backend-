const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const isProduction = process.env.NODE_ENV === 'production';
const mongodbUri = process.env.MONGODB_URI;

if (isProduction && !mongodbUri) {
  throw new Error('MONGODB_URI must be defined in production environment');
}

function seconds(name, fallback) {
  const value = Number(process.env[name] || fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > 31536000) throw Error('Invalid ' + name);
  return value;
}
const env = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: parseInt(process.env.PORT, 10) || 5000,
  MONGODB_URI: mongodbUri || 'mongodb://localhost:27017/cell_cited',
  JWT_SECRET: process.env.JWT_SECRET,
  JWT_ISSUER: process.env.JWT_ISSUER || 'cell-cited-api',
  JWT_AUDIENCE: process.env.JWT_AUDIENCE || 'cell-cited-web',
  ACCESS_SECONDS: seconds('ACCESS_TOKEN_SECONDS', 900),
  SESSION_MS: seconds('SESSION_MAX_SECONDS', 604800) * 1000,
  IDLE_MS: seconds('SESSION_IDLE_SECONDS', 1800) * 1000,
  CLIENT_URL: process.env.CLIENT_URL ? process.env.CLIENT_URL.split(',').map((url) => url.trim()) : ['http://localhost:5173', 'http://localhost:3000'],
  EMAILJS_SERVICE_ID: process.env.EMAILJS_SERVICE_ID || '',
  EMAILJS_TEMPLATE_ID: process.env.EMAILJS_TEMPLATE_ID || '',
  EMAILJS_PUBLIC_KEY: process.env.EMAILJS_PUBLIC_KEY || process.env.EMAILJS_USER_ID || '',
  EMAILJS_PRIVATE_KEY: process.env.EMAILJS_PRIVATE_KEY || process.env.EMAILJS_ACCESS_TOKEN || '',
};

if (!env.JWT_SECRET || Buffer.byteLength(env.JWT_SECRET) < 32) {
  throw Error('Set JWT_SECRET to at least 32 random bytes.');
}
if (isProduction && (!process.env.CLIENT_URL || env.CLIENT_URL.some(url => !url.startsWith('https://')))) {
  throw Error('Configure HTTPS frontend origins in CLIENT_URL');
}

module.exports = env;
