const out = document.querySelector('#out');
const codeInput = document.querySelector('#code');
const keyOnce = document.querySelector('#key-once');
const keys = document.querySelector('#keys');
const keyLabel = document.querySelector('#key-label');
const fromHash = new URLSearchParams(location.hash.replace(/^#/, '')).get('c');
if (fromHash) codeInput.value = fromHash;

function show(text) { out.textContent = text; }

document.querySelector('#lookup').addEventListener('submit', async (event) => {
  event.preventDefault();
  const code = codeInput.value.trim();
  const response = await fetch(`/api/batch/device/${encodeURIComponent(code)}`, { credentials: 'same-origin' });
  const data = await response.json();
  if (!response.ok) { show(data.error || '无法查看这批计划'); return; }
  out.replaceChildren();
  const digest = document.createElement('pre');
  digest.textContent = data.payloadDigest;
  const list = document.createElement('ul');
  for (const work of data.works ?? []) {
    const item = document.createElement('li');
    item.textContent = `${work.key} · ${work.task} · ${work.title || '未命名'} · ${work.compressedBytes} 字节`;
    list.append(item);
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '确认这一批的完整摘要';
  button.addEventListener('click', async () => {
    const approved = await fetch(`/api/batch/${encodeURIComponent(data.batchId)}/approve`, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userCode: code, payloadDigest: data.payloadDigest }),
    });
    const result = await approved.json();
    show(approved.ok ? `已确认 ${result.payloadDigest}` : (result.error || '确认失败'));
  });
  out.append('完整摘要：', digest, list, button);
});

function fmt(value) {
  return value ? new Date(value).toLocaleString('zh-CN') : '—';
}

async function refreshKeys() {
  const response = await fetch('/api/batch/keys', { credentials: 'same-origin' });
  if (!response.ok) { keys.textContent = '读取密钥失败'; return; }
  const data = await response.json();
  keys.replaceChildren();
  if (!(data.keys ?? []).length) { keys.textContent = '还没有密钥。'; return; }
  for (const key of data.keys) {
    const row = document.createElement('div');
    row.className = 'key-row';
    const state = key.revokedAt ? '已吊销' : (key.expired ? '已过期' : '有效');
    row.textContent = `${key.label || '未命名'} · ${state} · 过期 ${fmt(key.expiresAt)} · 最后使用 ${fmt(key.lastUsedAt)} `;
    if (!key.revokedAt && !key.expired) {
      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.textContent = '吊销';
      revoke.addEventListener('click', async () => {
        const done = await fetch(`/api/batch/keys/${encodeURIComponent(key.id)}`, { method: 'DELETE', credentials: 'same-origin' });
        const result = await done.json();
        if (!done.ok) { window.alert(result.error || '吊销失败'); return; }
        refreshKeys();
      });
      row.append(revoke);
    }
    keys.append(row);
  }
}

document.querySelector('#create-key').addEventListener('submit', async (event) => {
  event.preventDefault();
  const response = await fetch('/api/batch/keys', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ label: keyLabel.value.trim() }),
  });
  const data = await response.json();
  if (!response.ok) { keyOnce.textContent = data.error || '生成失败'; return; }
  keyLabel.value = '';
  const once = document.createElement('div');
  once.className = 'key-token';
  once.textContent = `只显示这一次，请立即复制：${data.token}`;
  keyOnce.replaceChildren(once);
  refreshKeys();
});

refreshKeys();
