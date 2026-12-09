import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import request from 'supertest';
import { expect, it } from 'vitest';
import { hashPassword } from '../contrasenas.ts';

const qaUrl = process.env.QA_TEST_DATABASE_URL;

it.skipIf(!qaUrl)('conserva la cuenta renombrada al arrancar y rechaza su sesión anterior', async () => {
  const url = new URL(qaUrl!);
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/lyn_qa_retest') throw Error('Requiere PostgreSQL local de pruebas');
  const control = new pg.Client({ connectionString: url.href });
  const name = 'lyn_qa_rotation_' + randomUUID().replaceAll('-', '');
  const previousUrl = process.env.DATABASE_URL;
  const initial = process.env.CEO_INITIAL_PASSWORD;
  let server: typeof import('../server.ts') | undefined;
  let created = false;
  await control.connect();
  try {
    await control.query('CREATE DATABASE ' + name);
    created = true;
    url.pathname = '/' + name;
    process.env.DATABASE_URL = url.href;
    process.env.CEO_INITIAL_PASSWORD = randomUUID();
    server = await import('../server.ts');
    const { app, pool, ensureDatabaseSchema } = server;
    await pool.query(await readFile(new URL('../../schema.sql', import.meta.url), 'utf8'));
    await ensureDatabaseSchema();
    const login = (usuario: string, password: string) => request(app).post('/api/auth/ceo-login').send({ usuario, password });
    const first = await login('superadmin', process.env.CEO_INITIAL_PASSWORD).expect(200);
    await request(app).get('/api/roles').auth(first.body.token, { type: 'bearer' }).expect(200);

    const nextLogin = 'qa-renamed-admin';
    const password = randomUUID();
    const { id, rol } = first.body.usuario;
    const count = await pool.query('SELECT count(*) FROM usuarios');
    await pool.query('UPDATE usuarios SET usuario=$1, password_hash=$2 WHERE id=$3', [nextLogin, hashPassword(password), id]);
    await request(app).get('/api/roles').auth(first.body.token, { type: 'bearer' }).expect(401);
    await ensureDatabaseSchema();
    await ensureDatabaseSchema();
    expect((await pool.query('SELECT count(*) FROM usuarios')).rows).toEqual(count.rows);
    expect((await pool.query('SELECT id FROM usuarios WHERE usuario=$1', ['superadmin'])).rowCount).toBe(0);
    await login('superadmin', process.env.CEO_INITIAL_PASSWORD).expect(401);
    await login(nextLogin, process.env.CEO_INITIAL_PASSWORD).expect(401);
    const next = await login(nextLogin, password).expect(200);
    expect(next.body.usuario).toMatchObject({ id, rol, usuario: nextLogin });
    await request(app).get('/api/roles').auth(next.body.token, { type: 'bearer' }).expect(200);
  } finally {
    if (previousUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = previousUrl;
    if (initial === undefined) delete process.env.CEO_INITIAL_PASSWORD; else process.env.CEO_INITIAL_PASSWORD = initial;
    try {
      await server?.pool.end();
      if (created) await control.query('DROP DATABASE ' + name);
    } finally {
      await control.end();
    }
  }
}, 60000);
