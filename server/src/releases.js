const REPO = 'https://api.github.com/repos/Focus098xdd/KhawHom';
const FILES = { setup: /^KhawHom-Setup-.*\.exe$/, portable: /^KhawHom-Portable-.*\.exe$/, android: /^KhawHom-Android-.*\.apk$/ };
const KEEP_MS = 10 * 60_000;

const newer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0;

/**
 * App updates from the GitHub release with the server's own version, so an app never gets ahead of a server it cannot talk to.
 * The server asks because a private repository needs a token, and the token stays here.
 */
export class Releases {
  constructor({ version, secrets, repo = REPO, fetch = (...a) => globalThis.fetch(...a) }) { Object.assign(this, { version, secrets, repo, fetch, found: null }); }

  #get(url, options = {}) {
    const token = this.secrets.get('GITHUB_TOKEN');
    return this.fetch(url, { signal: AbortSignal.timeout(8000), ...options, headers: { 'User-Agent': 'khawhom', Accept: 'application/vnd.github+json', ...options.headers, ...(token && { Authorization: `Bearer ${token}` }) } });
  }

  async #asset(kind) {
    if (!Object.hasOwn(FILES, kind)) throw new Error(`ไม่รู้จักแอปแบบ ${kind}`);
    if (!(this.found?.until > Date.now())) {
      const res = await this.#get(`${this.repo}/releases/tags/v${this.version}`);
      if (res.status === 404 || res.status === 401) throw new Error(`หา release v${this.version} บน GitHub ไม่ได้ ถ้า repo เป็นส่วนตัว ให้ใส่ GITHUB_TOKEN ในตั้งค่า > คีย์`);
      if (!res.ok) throw new Error(`GitHub ตอบ HTTP ${res.status}`);
      this.found = { until: Date.now() + KEEP_MS, assets: (await res.json()).assets };
    }
    const asset = this.found.assets.find((a) => FILES[kind].test(a.name));
    if (!asset?.digest?.startsWith('sha256:')) throw new Error(`release v${this.version} ไม่มีไฟล์ของแอปนี้`);
    return asset;
  }

  /** @returns the version to move to, or null when the app is as new as the server */
  async check({ kind, version }) {
    if (!newer(this.version, String(version))) return null;
    await this.#asset(kind);
    return { version: this.version };
  }

  /** A download address that works for a few minutes, without the token. */
  async file(kind) {
    const { url, name, digest } = await this.#asset(kind);
    const res = await this.#get(url, { redirect: 'manual', headers: { Accept: 'application/octet-stream' } });
    const at = res.headers.get('location');
    if (!at) throw new Error(`GitHub ไม่ให้ไฟล์ (HTTP ${res.status})`);
    return { url: at, name, sha256: digest.slice(7) };
  }
}
