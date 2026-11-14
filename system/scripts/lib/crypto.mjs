// Same formats as apps/api/src/common/crypto.ts (kept dependency-free for scripts).
import crypto from 'node:crypto';

const N = 16384, R = 8, P = 1, KEYLEN = 32;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

/** AES-256-GCM field encryption: "v1:<iv>:<tag>:<ciphertext>" (base64 parts). */
export function encryptField(plain, keyB64) {
  const key = Buffer.from(keyB64, 'base64');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${ct.toString('base64')}`;
}

export function bankFingerprint(bankAccountId, date, amount, description, reference) {
  return crypto.createHash('sha256')
    .update(`${bankAccountId}|${date}|${Number(amount).toFixed(2)}|${description}|${reference ?? ''}`)
    .digest('hex').slice(0, 32);
}
