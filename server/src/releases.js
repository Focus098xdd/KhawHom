const REPO = 'https://api.github.com/repos/Focus098xdd/KhawHom';
const FILES = { setup: /^KhawHom-Setup-.*\.exe$/, portable: /^KhawHom-Portable-.*\.exe$/, android: /^KhawHom-Android-.*\.apk$/ };
const KEEP_MS = 10 * 60_000;

// "KH3-0.10.0" is newer than "KH3-0.9.0", and than the plain "0.4.2" from before there were generations.
const newer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0;

/** App updates from the GitHub release with the server's own version, so an app never gets ahead of a server it cannot talk to. */
export class Releases {
  constructor({ version, repo = REPO, fetch = (...a) => globalThis.fetch(...a) }) { Object.assign(this, { version, repo, fetch, found: null }); }

  async #asset(kind) {
    if (!Object.hasOwn(FILES, kind)) throw new Error(`ไม่รู้จักแอปแบบ ${kind}`);
    if (!(this.found?.until > Date.now())) {
      const res = await this.fetch(`${this.repo}/releases/tags/${this.version}`, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'khawhom', Accept: 'application/vnd.github+json' } });
      if (res.status === 404) throw new Error(`ยังไม่มี release ${this.version} บน GitHub`);
      if (!res.ok) throw new Error(`GitHub ตอบ HTTP ${res.status}`);
      this.found = { until: Date.now() + KEEP_MS, assets: (await res.json()).assets };
    }
    const asset = this.found.assets.find((a) => FILES[kind].test(a.name));
    if (!asset?.digest?.startsWith('sha256:')) throw new Error(`release ${this.version} ไม่มีไฟล์ของแอปนี้`);
    return asset;
  }

  /** @returns the version to move to, or null when the app is as new as the server */
  async check({ kind, version }) {
    if (!newer(this.version, String(version))) return null;
    await this.#asset(kind);
    return { version: this.version };
  }

  async file(kind) {
    const { browser_download_url: url, name, digest } = await this.#asset(kind);
    return { url, name, sha256: digest.slice(7) };
  }
}
