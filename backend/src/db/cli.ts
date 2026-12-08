import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

import { PostgresStore } from './postgresStore';
import { initializeStore } from './store';

async function main() {
  const command = (process.argv[2] || '').trim().toLowerCase();
  const arg = process.argv[3];

  const dataJsonPath = path.resolve(__dirname, '..', '..', 'data.json');
  const backupDir = path.resolve(__dirname, '..', '..', 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  if (command === 'migrate') {
    const dbUrl = (process.env.DATABASE_URL || '').trim();
    if (!dbUrl) {
      console.error('🚨 DATABASE_URL is required for PostgreSQL migration (`db:migrate`).');
      process.exit(1);
    }

    if (fs.existsSync(dataJsonPath)) {
      const preBackup = path.join(backupDir, `pre-migrate-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
      fs.copyFileSync(dataJsonPath, preBackup);
      console.log(`💾 Created pre-migration backup: ${preBackup}`);
    }

    const pg = new PostgresStore(dbUrl);
    await pg.init();
    if (fs.existsSync(dataJsonPath)) {
      const raw = JSON.parse(fs.readFileSync(dataJsonPath, 'utf-8'));
      await pg.restoreBackup(raw);
      console.log('✅ Migrated data.json records safely into PostgreSQL (non-destructive ON CONFLICT DO NOTHING).');
    }
    const counts = await pg.getCounts();
    console.log('📊 PostgreSQL row counts:', counts);
    await pg.close();
    return;
  }

  if (command === 'backup') {
    const active = await initializeStore();
    const snapshot = await active.exportBackup();
    const outFile = arg
      ? path.resolve(arg)
      : path.join(backupDir, `db-sanitized-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(outFile, JSON.stringify(snapshot, null, 2), 'utf-8');
    console.log(`✅ Sanitized export saved (${active.backendType}) -> ${outFile}`);
    await active.close();
    return;
  }

  if (command === 'restore') {
    if (!arg) {
      console.error('Usage: npm run db:restore -- <path-to-sanitized-backup.json>');
      process.exit(1);
    }
    const filePath = path.resolve(arg);
    if (!fs.existsSync(filePath)) {
      console.error(`Backup file not found: ${filePath}`);
      process.exit(1);
    }
    const active = await initializeStore();
    const payload = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const ok = await active.restoreBackup(payload);
    if (!ok) {
      console.error('🚨 Invalid sanitized backup format.');
      process.exit(1);
    }
    console.log(`✅ Restored sanitized export into ${active.backendType} store:`, await active.getCounts());
    await active.close();
    return;
  }

  if (command === 'backup-full') {
    const active = await initializeStore();
    const envelope = await active.exportEncryptedRecoveryBackup();
    const outFile = arg
      ? path.resolve(arg)
      : path.join(backupDir, `db-full-recovery-${new Date().toISOString().replace(/[:.]/g, '-')}.enc.json`);
    fs.writeFileSync(outFile, JSON.stringify(envelope, null, 2), 'utf-8');
    console.log(`🔒 Encrypted full recovery backup saved (${active.backendType}) -> ${outFile}`);
    await active.close();
    return;
  }

  if (command === 'restore-full') {
    if (!arg) {
      console.error('Usage: npm run db:restore:full -- <path-to-recovery.enc.json>');
      process.exit(1);
    }
    const filePath = path.resolve(arg);
    if (!fs.existsSync(filePath)) {
      console.error(`Recovery archive not found: ${filePath}`);
      process.exit(1);
    }
    const active = await initializeStore();
    const envelope = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const ok = await active.restoreEncryptedRecoveryBackup(envelope);
    if (!ok) {
      console.error('🚨 Invalid encrypted recovery archive.');
      process.exit(1);
    }
    console.log(`✅ Restored full encrypted recovery archive into ${active.backendType}:`, await active.getCounts());
    await active.close();
    return;
  }

  if (command === 'bootstrap-admin') {
    if (!arg || !arg.includes('@')) {
      console.error('Usage: npm run admin:bootstrap -- <admin-email@example.com>');
      process.exit(1);
    }
    const active = await initializeStore();
    const cleanEmail = arg.trim().toLowerCase();
    const existing = await active.findUserByEmail(cleanEmail);
    if (!existing) {
      console.error(`User ${cleanEmail} not found yet. Sign in with Google first, or add email to ADMIN_EMAILS before first sign-in.`);
      await active.close();
      process.exit(1);
    }
    const updated = await active.updateUserRole(existing.id, 'admin', false);
    console.log(`✅ Bootstrapped administrator role for ${updated?.email}`);
    await active.close();
    return;
  }

  console.error('Unknown command. Use: migrate | backup | restore <file> | backup-full | restore-full <file> | bootstrap-admin <email>');
  process.exit(1);
}

main().catch((err) => {
  console.error('🚨 DB CLI failed:', err);
  process.exit(1);
});
