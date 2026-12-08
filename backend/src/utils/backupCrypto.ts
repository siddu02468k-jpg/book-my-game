import crypto from 'crypto';

export interface EncryptedRecoveryEnvelope {
  format: 'bmg-recovery-aes256gcm-v1';
  alg: 'aes-256-gcm';
  exportedAt: string;
  salt: string;
  iv: string;
  authTag: string;
  ciphertext: string;
}

export function resolveRecoveryPassphrase(explicitPassphrase?: string): string {
  const candidate = (explicitPassphrase || process.env.BACKUP_ENCRYPTION_KEY || '').trim();
  if (candidate.length >= 32) {
    return candidate;
  }
  throw new Error(
    'BACKUP_ENCRYPTION_KEY (>= 32 characters) is required for encrypted full database recovery backups.'
  );
}

export function encryptRecoveryPayload(payloadObj: unknown, explicitPassphrase?: string): EncryptedRecoveryEnvelope {
  const passphrase = resolveRecoveryPassphrase(explicitPassphrase);
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(passphrase, salt, 32);
  const iv = crypto.randomBytes(12);

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    format: 'bmg-recovery-aes256gcm-v1',
    alg: 'aes-256-gcm',
    exportedAt: new Date().toISOString(),
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

export function decryptRecoveryPayload<T = any>(envelope: EncryptedRecoveryEnvelope, explicitPassphrase?: string): T {
  if (!envelope || envelope.format !== 'bmg-recovery-aes256gcm-v1' || envelope.alg !== 'aes-256-gcm') {
    throw new Error('Invalid encrypted recovery backup format.');
  }
  const passphrase = resolveRecoveryPassphrase(explicitPassphrase);
  const salt = Buffer.from(envelope.salt, 'base64');
  const iv = Buffer.from(envelope.iv, 'base64');
  const authTag = Buffer.from(envelope.authTag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');

  const key = crypto.scryptSync(passphrase, salt, 32);
  if (iv.length !== 12 || authTag.length !== 16 || salt.length !== 16) {
    throw new Error('Invalid encrypted recovery envelope header.');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8')) as T;
}
