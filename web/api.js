export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function request(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    ...options,
  });
  if (res.status === 401) {
    const err = new ApiError(401, '未登录');
    err.needLogin = true;
    throw err;
  }
  let data = null;
  try { data = await res.json(); } catch { /* 非 JSON 响应 */ }
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || `请求失败（${res.status}）`);
  return data;
}

export const api = {
  authState: () => request('/api/auth-state'),
  login: (password) => request('/api/login', { method: 'POST', body: JSON.stringify({ password }) }),
  config: () => request('/api/config'),
  saveConfig: (photoDirs, recursive) =>
    request('/api/config', { method: 'PUT', body: JSON.stringify({ photoDirs, recursive }) }),
  rescan: () => request('/api/rescan', { method: 'POST' }),
  status: () => request('/api/status'),
  random: (sort, exclude) => {
    const p = new URLSearchParams({ sort });
    if (exclude) p.set('exclude', exclude);
    return request(`/api/random?${p}`);
  },
  window: ({ rel, index, sort, limit = 20, dir }) => {
    const p = new URLSearchParams({ sort, limit: String(limit) });
    if (rel) p.set('rel', rel);
    if (index !== undefined && index !== null) p.set('index', String(index));
    if (dir) p.set('dir', dir);
    return request(`/api/window?${p}`);
  },
  rename: (rel, newName) => request('/api/rename', { method: 'POST', body: JSON.stringify({ rel, newName }) }),
  remove: (rel) => request('/api/delete', { method: 'POST', body: JSON.stringify({ rel }) }),
  reveal: (rel) => request('/api/reveal', { method: 'POST', body: JSON.stringify({ rel }) }),
  thumbUrl: (photo) => `${photo.thumb}?rel=${encodeURIComponent(photo.rel)}`,
};
