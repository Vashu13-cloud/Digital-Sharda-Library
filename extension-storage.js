'use strict';

// Durable storage for API modules added during the Buuggu -> Supabase integration.
// Existing library_* tables are intentionally left untouched. New tables are isolated
// behind this adapter and created by the reviewed migration in migrations/.
const fs = require('node:fs');
const path = require('node:path');

class ExtensionStorage {
  constructor({ pool = null, root = __dirname } = {}) {
    this.pool = pool;
    this.root = root;
    this.dataDir = path.join(root, 'data');
    this.photoDir = path.join(this.dataDir, 'photos');
    this.backupDir = path.join(this.dataDir, 'backups');
    this.auditFile = path.join(this.dataDir, 'audit.log');
    this.kind = pool ? 'supabase-extension-tables' : 'local-files';
  }

  async init() {
    for (const dir of [this.dataDir, this.photoDir, this.backupDir]) fs.mkdirSync(dir, { recursive: true });
    if (!this.pool) return;
    // Schema changes are explicit migrations, never silently applied by app startup.
    const result = await this.pool.query(`
      SELECT c.relname, c.relrowsecurity
      FROM pg_class c
      WHERE c.oid IN (
        to_regclass('public.library_server_backups'),
        to_regclass('public.library_student_photos'),
        to_regclass('public.library_audit_events')
      )
    `);
    const required = new Set(['library_server_backups', 'library_student_photos', 'library_audit_events']);
    for (const row of result.rows) if (row.relrowsecurity) required.delete(row.relname);
    if (required.size) {
      throw new Error('Supabase extension tables are missing or Row Level Security is disabled. Apply migrations/001_server_extensions.sql in the Supabase SQL Editor, then restart the server.');
    }
    const policies = await this.pool.query(`
      SELECT tablename,roles FROM pg_policies
      WHERE schemaname='public' AND tablename = ANY($1::text[])
    `, [['library_server_backups', 'library_student_photos', 'library_audit_events']]);
    const publicPolicies = policies.rows.filter(row => (row.roles || []).some(role => ['public', 'anon', 'authenticated'].includes(String(role).toLowerCase())));
    if (publicPolicies.length) {
      throw new Error('Supabase extension tables have a policy granting client-role access. Remove public/anon/authenticated policies; these tables must be accessed only by the private Node.js server.');
    }
  }

  async appendAudit(entry) {
    const { at, event, ip, ...detail } = entry || {};
    if (this.pool) {
      await this.pool.query(
        'INSERT INTO public.library_audit_events (created_at,event,ip,detail) VALUES ($1,$2,$3,$4::jsonb)',
        [at || new Date().toISOString(), String(event || 'unknown'), ip || null, JSON.stringify(detail)]
      );
      return;
    }
    const line = JSON.stringify({ at: at || new Date().toISOString(), event: String(event || 'unknown'), ...(ip ? { ip } : {}), ...detail }) + '\n';
    if (fs.existsSync(this.auditFile) && fs.statSync(this.auditFile).size > 5 * 1024 * 1024) {
      const oldFile = this.auditFile.replace(/\.log$/, '.old.log');
      try { fs.rmSync(oldFile, { force: true }); } catch {}
      fs.renameSync(this.auditFile, oldFile);
    }
    fs.appendFileSync(this.auditFile, line, { mode: 0o600 });
  }

  async readAudit(limit = 50) {
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 50));
    if (this.pool) {
      const result = await this.pool.query(
        'SELECT created_at,event,ip,detail FROM public.library_audit_events ORDER BY created_at DESC,id DESC LIMIT $1',
        [safeLimit]
      );
      return result.rows.map(row => ({ at: new Date(row.created_at).toISOString(), event: row.event, ...(row.ip ? { ip: row.ip } : {}), ...(row.detail || {}) }));
    }
    try {
      return fs.readFileSync(this.auditFile, 'utf8').split('\n').filter(Boolean).slice(-safeLimit)
        .map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean).reverse();
    } catch { return []; }
  }

  async putBackup(name, content) {
    if (this.pool) {
      await this.pool.query(
        `INSERT INTO public.library_server_backups (name,size_bytes,content,created_at)
         VALUES ($1,$2,$3,now()) ON CONFLICT (name) DO UPDATE
         SET size_bytes=EXCLUDED.size_bytes,content=EXCLUDED.content,created_at=now()`,
        [name, Buffer.byteLength(content), content]
      );
      return;
    }
    const target = path.join(this.backupDir, name);
    const temp = target + '.tmp';
    fs.writeFileSync(temp, content, { mode: 0o600 });
    fs.renameSync(temp, target);
  }

  async listBackups(namePattern) {
    if (this.pool) {
      const result = await this.pool.query('SELECT name,size_bytes,created_at FROM public.library_server_backups ORDER BY name DESC');
      return result.rows.filter(row => namePattern.test(row.name)).map(row => ({
        name: row.name, size: Number(row.size_bytes), createdAt: new Date(row.created_at).toISOString()
      }));
    }
    return fs.readdirSync(this.backupDir).filter(name => namePattern.test(name)).map(name => {
      const stat = fs.statSync(path.join(this.backupDir, name));
      return { name, size: stat.size, createdAt: stat.mtime.toISOString() };
    }).sort((a, b) => b.name.localeCompare(a.name));
  }

  async getBackup(name) {
    if (this.pool) {
      const result = await this.pool.query('SELECT content FROM public.library_server_backups WHERE name=$1', [name]);
      return result.rows[0]?.content ?? null;
    }
    const target = path.join(this.backupDir, name);
    return fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
  }

  async deleteBackup(name) {
    if (this.pool) {
      await this.pool.query('DELETE FROM public.library_server_backups WHERE name=$1', [name]);
      return;
    }
    try { fs.unlinkSync(path.join(this.backupDir, name)); } catch {}
  }

  async putPhoto(id, mimeType, buffer) {
    if (this.pool) {
      await this.pool.query(
        'INSERT INTO public.library_student_photos (id,mime_type,image_data) VALUES ($1,$2,$3)',
        [id, mimeType, buffer]
      );
      return;
    }
    const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' }[mimeType];
    if (!ext) throw new Error('Unsupported photo type.');
    fs.writeFileSync(path.join(this.photoDir, id + ext), buffer, { mode: 0o600 });
  }

  async getPhoto(id) {
    if (!/^[a-f0-9]{32}$/.test(String(id))) return null;
    if (this.pool) {
      const result = await this.pool.query('SELECT mime_type,image_data FROM public.library_student_photos WHERE id=$1', [id]);
      const row = result.rows[0];
      return row ? { mime: row.mime_type, buffer: row.image_data } : null;
    }
    for (const [ext, mime] of [['.jpg','image/jpeg'],['.png','image/png'],['.webp','image/webp']]) {
      const file = path.join(this.photoDir, id + ext);
      if (fs.existsSync(file)) return { mime, buffer: fs.readFileSync(file) };
    }
    return null;
  }

  async cleanupPhotos(usedIds, olderThanMs) {
    const ids = [...usedIds].filter(id => /^[a-f0-9]{32}$/.test(id));
    if (this.pool) {
      await this.pool.query(
        `DELETE FROM public.library_student_photos
         WHERE NOT (id = ANY($1::text[]))
         AND created_at < now() - ($2::text || ' milliseconds')::interval`,
        [ids, String(Math.max(0, Math.floor(olderThanMs)))]
      );
      return;
    }
    for (const name of fs.readdirSync(this.photoDir)) {
      const id = name.replace(/\.[a-z]+$/i, '');
      const file = path.join(this.photoDir, name);
      if (!usedIds.has(id) && Date.now() - fs.statSync(file).mtimeMs > olderThanMs) fs.unlinkSync(file);
    }
  }
}

module.exports = { ExtensionStorage };
