/** 作品内文件管理写接口角色权限测试：开启用户验证时拒绝 guest，允许 user 与 administrator。 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { startTestApp } from '../helpers/app';
import type { TestApp } from '../helpers/app';
import { getJson, postJson, request } from '../helpers/http';
import { seedWorkWithTrack } from '../helpers/db';
import { TEST_MEDIA_ROOT } from '../setup/isolate';
import { knex } from '../../src/database/db';
import { md5 } from '../../src/auth/utils';

async function login(baseUrl: string, name: string, password: string): Promise<string> {
  const res = await postJson(baseUrl + '/api/auth/me', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, password }),
  });
  assert.equal(res.status, 200, 'login ' + name);
  return (res.body as { token: string }).token;
}

describe('作品内文件管理 /api/files/:id 角色权限', () => {
  let app: TestApp;
  let guestToken = '';
  let userToken = '';
  let adminToken = '';
  let workDir = '';
  let workId = 0;

  before(async () => {
    app = await startTestApp({ auth: true });
    await knex('t_user').insert({ name: 'guest01', password: md5('guest01pass'), group: 'guest' });
    await knex('t_user').insert({ name: 'user01', password: md5('user01pass'), group: 'user' });
    guestToken = await login(app.baseUrl, 'guest01', 'guest01pass');
    userToken = await login(app.baseUrl, 'user01', 'user01pass');
    adminToken = await login(app.baseUrl, 'admin', 'admin');

    workDir = 'wf-auth-' + Date.now().toString(36);
    fs.mkdirSync(path.join(TEST_MEDIA_ROOT, workDir), { recursive: true });
    fs.writeFileSync(path.join(TEST_MEDIA_ROOT, workDir, 'note.txt'), 'hello');
    const seeded = await seedWorkWithTrack({
      workDir,
      relPath: 'note.txt',
      ext: '.txt',
      duration: 0,
      title: 'WF auth',
    });
    workId = seeded.workId;
  });

  after(async () => {
    await app.close();
  });

  it('guest 可以读取文件树、预览和下载', async () => {
    const headers = { authorization: 'Bearer ' + guestToken };
    const tree = await getJson(`${app.baseUrl}/api/files/${workId}/tree`, { headers });
    assert.equal(tree.status, 200);

    const content = await request(`${app.baseUrl}/api/files/${workId}/content?path=note.txt`, { headers });
    assert.equal(content.status, 200);
    assert.equal(content.text, 'hello');

    const download = await request(`${app.baseUrl}/api/files/${workId}/download?path=note.txt`, { headers });
    assert.equal(download.status, 200);
    assert.equal(download.text, 'hello');
  });

  it('guest 调用全部 7 个写接口均返回 403 且不会写入文件', async () => {
    const headers = { authorization: 'Bearer ' + guestToken, 'content-type': 'application/json' };
    const authOnly = { authorization: 'Bearer ' + guestToken };

    const mkdir = await postJson(`${app.baseUrl}/api/files/${workId}/mkdir`, { headers, body: JSON.stringify({ path: '', name: 'nope' }) });
    assert.equal(mkdir.status, 403);

    const rename = await postJson(`${app.baseUrl}/api/files/${workId}/rename`, { headers, body: JSON.stringify({ path: 'note.txt', newName: 'x.txt' }) });
    assert.equal(rename.status, 403);

    const move = await postJson(`${app.baseUrl}/api/files/${workId}/move`, { headers, body: JSON.stringify({ paths: ['note.txt'], target: '' }) });
    assert.equal(move.status, 403);

    const copy = await postJson(`${app.baseUrl}/api/files/${workId}/copy`, { headers, body: JSON.stringify({ paths: ['note.txt'], target: '' }) });
    assert.equal(copy.status, 403);

    const del = await postJson(`${app.baseUrl}/api/files/${workId}/delete`, { headers, body: JSON.stringify({ paths: ['note.txt'], recursive: false }) });
    assert.equal(del.status, 403);

    const gbk = await postJson(`${app.baseUrl}/api/files/${workId}/fix-gbk`, { headers, body: JSON.stringify({ paths: [], dryRun: true }) });
    assert.equal(gbk.status, 403);

    const form = new FormData();
    form.append('path', '');
    form.append('files', new Blob(['blocked']), 'blocked.lrc');
    const upload = await request(`${app.baseUrl}/api/files/${workId}/upload`, {
      method: 'POST',
      headers: authOnly,
      body: form,
    });
    assert.equal(upload.status, 403);
    assert.equal(fs.existsSync(path.join(TEST_MEDIA_ROOT, workDir, 'blocked.lrc')), false);
    assert.equal(fs.existsSync(path.join(TEST_MEDIA_ROOT, workDir, 'nope')), false);
  });

  it('user 与 administrator 可以调用写接口', async () => {
    const userHeaders = { authorization: 'Bearer ' + userToken };
    const userJsonHeaders = { ...userHeaders, 'content-type': 'application/json' };
    const adminHeaders = { authorization: 'Bearer ' + adminToken };

    const mkdir = await postJson(`${app.baseUrl}/api/files/${workId}/mkdir`, { headers: userJsonHeaders, body: JSON.stringify({ path: '', name: 'user-dir' }) });
    assert.equal(mkdir.status, 200);
    assert.equal(fs.statSync(path.join(TEST_MEDIA_ROOT, workDir, 'user-dir')).isDirectory(), true);

    const userForm = new FormData();
    userForm.append('path', 'user-dir');
    userForm.append('files', new Blob(['user-lrc']), 'a.lrc');
    const userUpload = await request(`${app.baseUrl}/api/files/${workId}/upload`, {
      method: 'POST',
      headers: userHeaders,
      body: userForm,
    });
    assert.equal(userUpload.status, 200);
    assert.equal((userUpload.body as { success?: boolean }).success, true);

    const adminForm = new FormData();
    adminForm.append('path', 'user-dir');
    adminForm.append('onConflict', 'overwrite');
    adminForm.append('files', new Blob(['admin-lrc']), 'a.lrc');
    const adminUpload = await request(`${app.baseUrl}/api/files/${workId}/upload`, {
      method: 'POST',
      headers: adminHeaders,
      body: adminForm,
    });
    assert.equal(adminUpload.status, 200);
    assert.equal((adminUpload.body as { success?: boolean }).success, true);
    assert.equal(fs.readFileSync(path.join(TEST_MEDIA_ROOT, workDir, 'user-dir', 'a.lrc'), 'utf8'), 'admin-lrc');
  });
});
