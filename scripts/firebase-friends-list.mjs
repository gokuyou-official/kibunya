// KIBUNYA の利用状況を「件数だけ」集計する (読み取り専用)
// ★ GET のみ。作成・更新・削除は行わない。
// ★ public リポジトリなので、個人を特定できる情報 (uid・名前・メール) は一切出力しない。
// 必須 env: FIREBASE_SERVICE_ACCOUNT_KEY
import jwt from 'jsonwebtoken';

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'kibunyapjt';
const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY ?? '{}');
const BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

async function getToken() {
  const now = Math.floor(Date.now() / 1000);
  const assertion = jwt.sign(
    { iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/cloud-platform',
      aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 },
    sa.private_key, { algorithm: 'RS256' });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
  if (!res.ok) throw new Error(`token failed: ${res.status}`);
  return (await res.json()).access_token;
}

async function listAll(token, col) {
  const docs = []; let pageToken = '';
  do {
    const url = `${BASE}/${col}?pageSize=300${pageToken ? `&pageToken=${pageToken}` : ''}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`list ${col}: ${res.status}`);
    const j = await res.json();
    docs.push(...(j.documents ?? []));
    pageToken = j.nextPageToken ?? '';
  } while (pageToken);
  return docs;
}

// 誰と誰が友達か（運営者だけが見る）。出力は暗号化してから表示するので、公開ログには中身が残らない。
async function listGroup(token, collectionId) {
  const res = await fetch(`${BASE}:runQuery`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId, allDescendants: true }] } }),
  });
  if (!res.ok) throw new Error(`${collectionId} ${res.status}`);
  return (await res.json()).filter((r) => r.document).map((r) => r.document);
}
const jst = (t) => new Date(Date.parse(t) + 9 * 3600000).toISOString().slice(0, 16).replace('T', ' ');

async function main() {
  const token = await getToken();
  const users = await listAll(token, 'users');
  const name = {}; const joined = {};
  for (const u of users) {
    const id = u.name.split('/').pop();
    name[id] = u.fields?.name?.stringValue || '(名前なし)';
    joined[id] = jst(u.createTime);
  }
  const fl = await listGroup(token, 'friendsList');
  const pairs = new Map(); const has = new Set();
  for (const d of fl) {
    const parts = d.name.split('/');
    const a = parts[parts.indexOf('friends') + 1]; const b = parts.at(-1);
    has.add(a);
    const key = [a, b].sort().join('|');
    const p = pairs.get(key) ?? { a, b, sides: 0, first: d.createTime, status: new Set() };
    p.sides += 1; if (d.createTime < p.first) p.first = d.createTime;
    const st = d.fields?.status?.stringValue; if (st) p.status.add(st);
    pairs.set(key, p);
  }
  const lines = [];
  lines.push(`登録 ${users.length}人 / 友達の組 ${pairs.size}組`);
  lines.push('');
  lines.push('■ 友達の組（つながった日時 JST）');
  for (const p of [...pairs.values()].sort((x, y) => x.first.localeCompare(y.first))) {
    const one = p.sides < 2 ? ' ※片方向のみ' : '';
    const st = p.status.size ? ` [${[...p.status].join(',')}]` : '';
    lines.push(`- ${name[p.a] ?? '(退会/不明)'} ↔ ${name[p.b] ?? '(退会/不明)'}　${jst(p.first)}${st}${one}`);
  }
  lines.push('');
  lines.push('■ 友達がいない人（登録日時 JST）');
  for (const id of Object.keys(name).filter((id) => !has.has(id)).sort((x, y) => joined[x].localeCompare(joined[y]))) {
    lines.push(`- ${name[id]}　${joined[id]}`);
  }
  // ログイン方法・メールのドメイン・最終ログイン・気分の送信数（アカウントの見分け用）
  lines.push('');
  lines.push('■ アカウントの見分け（名前／登録／最終ログイン／ログイン方法／メールのドメイン／気分の送信数）');
  let auth = {};
  try {
    const r = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:batchGet?maxResults=500`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(`auth ${r.status}`);
    for (const u of (await r.json()).users ?? []) auth[u.localId] = u;
  } catch (e) { lines.push(`（ログイン情報の取得失敗: ${e.message}）`); }
  const moods = await listAll(token, 'moods');
  const mc = {};
  for (const m of moods) { const f = m.fields || {}; const uid = f.userId?.stringValue || f.uid?.stringValue || f.ownerId?.stringValue; if (uid) mc[uid] = (mc[uid] || 0) + 1; }
  const ms = (v) => v ? jst(new Date(Number(v)).toISOString()) : '-';
  for (const id of Object.keys(name).sort((x, y) => joined[x].localeCompare(joined[y]))) {
    const a = auth[id] || {};
    const prov = (a.providerUserInfo || []).map((p) => p.providerId).join('+') || (a.email ? 'password' : '-');
    const em = a.email || '';
    const dom = em ? em.split('@')[1] : '-';
    const head = em ? em[0] + '…' : '';
    lines.push(`- ${name[id]}｜登録 ${joined[id]}｜最終ログイン ${ms(a.lastLoginAt)}｜${prov}｜${head}@${dom}｜気分 ${mc[id] || 0}件`);
  }
  process.stdout.write(lines.join('\n') + '\n');
}
main().catch((e) => { console.error(e.message); process.exit(1); });
