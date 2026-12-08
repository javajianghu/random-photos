import { api } from './api.js';

const LIMIT = 20;
const EDGE = 6;

// 以锚点照片为中心维护一段连续窗口；滑到边缘时向对应方向延伸，
// 内存中始终只有几十条元数据，与目录总量无关。
export class PhotoWindow {
  constructor() {
    this.items = [];
    this.startIndex = 0;
    this.total = 0;
    this.sort = 'time_desc';
    this.anchorRel = null;
    this.busy = false;
  }

  get length() { return this.items.length; }

  findIndex(rel) { return this.items.findIndex((p) => p.rel === rel); }

  at(i) { return this.items[i] || null; }

  async loadAnchor(rel, sort) {
    const data = await api.window({ rel, sort, limit: LIMIT });
    this.items = data.photos;
    this.startIndex = data.startIndex;
    this.total = data.total;
    this.sort = sort;
    this.anchorRel = rel;
    return this.findIndex(rel);
  }

  async loadRandom(sort, excludeRel = null) {
    const data = await api.random(sort, excludeRel);
    const idx = await this.loadAnchor(data.photo.rel, sort);
    return idx;
  }

  async loadIndex(index, sort) {
    const data = await api.window({ index, sort, limit: LIMIT });
    this.items = data.photos;
    this.startIndex = data.startIndex;
    this.total = data.total;
    this.sort = sort;
    this.anchorRel = data.photos[index - data.startIndex]?.rel || null;
    return index - data.startIndex;
  }

  // 返回前部新补入的照片数量：补入后所有已有下标整体后移，调用方需据此校正当前下标
  async ensureAround(i) {
    if (this.busy || !this.items.length) return 0;
    this.busy = true;
    let prepended = 0;
    try {
      if (i <= EDGE && this.startIndex > 0) {
        const from = Math.max(0, this.startIndex - LIMIT);
        const data = await api.window({ index: from, sort: this.sort, limit: this.startIndex - from });
        if (data.photos.length) {
          // 用服务端返回的实际起点，拼接前去掉可能重叠的旧照片，避免窗口出现重复
          const have = new Set(this.items.map((p) => p.rel));
          const fresh = data.photos.filter((p) => !have.has(p.rel));
          if (fresh.length) {
            this.items = fresh.concat(this.items);
            this.startIndex = data.startIndex;
            prepended = fresh.length;
          }
        }
      }
      const end = this.startIndex + this.items.length;
      if (i >= this.items.length - EDGE && end < this.total) {
        const data = await api.window({ index: end, sort: this.sort, limit: Math.min(LIMIT, this.total - end) });
        if (data.photos.length) {
          const have = new Set(this.items.map((p) => p.rel));
          this.items = this.items.concat(data.photos.filter((p) => !have.has(p.rel)));
        }
      }
    } finally {
      this.busy = false;
    }
    return prepended;
  }

  // 删除后：优先用同位置的新照片补位，保持浏览不中断
  afterDelete(i) {
    this.items.splice(i, 1);
    this.total = Math.max(0, this.total - 1);
    if (!this.items.length) return -1;
    const ni = Math.min(i, this.items.length - 1);
    this.anchorRel = this.items[ni].rel;
    return ni;
  }

  replaceAt(i, photo) {
    this.items[i] = photo;
    this.anchorRel = photo.rel;
  }

  reindex() {
    this.items.forEach((p, i) => { p.rank = this.startIndex + i; });
  }
}
