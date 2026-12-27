import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Ajv } from 'ajv';
import { atomicWrite, readText } from './files.js';

const NAME = /^[a-z0-9][a-z0-9-]{1,39}$/;
const SCRIPT_TIMEOUT_MS = 60_000;

const draftSchema = {
  type: 'object', required: ['name', 'description', 'instructions'], additionalProperties: false,
  properties: {
    name: { type: 'string', pattern: NAME.source, description: 'ภาษาอังกฤษตัวเล็กคั่นด้วย -' },
    description: { type: 'string', minLength: 5, maxLength: 300, description: 'ทำอะไร และควรใช้เมื่อไร' },
    instructions: { type: 'string', minLength: 10, maxLength: 8000, description: 'ขั้นตอนเป็น Markdown' },
    example: { type: 'string', maxLength: 200, description: 'ประโยคจริงหนึ่งประโยคที่ผู้ใช้จะพูดเพื่อลองสกิลนี้' },
  },
};
// Same fields without the explanations, which create_skill already gives the model.
const updateSchema = { ...draftSchema, properties: Object.fromEntries(Object.entries(draftSchema.properties).map(([k, { description, ...rest }]) => [k, rest])) };
const manifestSchema = {
  type: 'object', required: ['tools'],
  properties: { tools: { type: 'array', items: {
    type: 'object', required: ['name', 'description', 'command'],
    properties: {
      name: { type: 'string', pattern: '^[a-z0-9_]{1,30}$' }, description: { type: 'string' }, parameters: { type: 'object' },
      command: { type: 'array', minItems: 1, items: { type: 'string' } }, destructive: { type: 'boolean' },
    },
  } } },
};
const DRAFT_PROMPT = `ออกแบบหรือปรับปรุงสกิลให้ผู้ช่วยเสียงภาษาไทย
- description บอกว่าทำอะไรและใช้เมื่อไร ใส่คำที่ผู้ใช้น่าจะพูดจริง เพราะใช้ตัดสินว่าจะหยิบสกิลไหน
- instructions สั้น เป็นขั้นตอน บอกเหตุผลของข้อสำคัญ ใช้ได้กับหลายกรณี ระบุรูปแบบคำตอบ อ้างเฉพาะเครื่องมือที่มี
- ถ้ามีสกิลเดิม ให้แก้ตามคำแนะนำของผู้ใช้โดยหาสาเหตุเบื้องหลัง เก็บส่วนที่ดีไว้ และตัดส่วนที่ไม่ช่วยออก
ตอบเป็น JSON object เดียวตาม schema นี้ ห้ามมีข้อความอื่น:`;
const readable = (draft) => `${draft.name}\n${draft.description}\n\n${draft.instructions}`;
const ajv = new Ajv({ strict: false });
const checkDraft = ajv.compile(draftSchema);
const checkManifest = ajv.compile(manifestSchema);

export function parseSkill(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error('SKILL.md ต้องขึ้นต้นด้วย frontmatter (---)');
  const meta = Object.fromEntries(m[1].split(/\r?\n/).map((l) => /^(\w+):\s*(.*)$/.exec(l)).filter(Boolean).map((x) => [x[1], x[2].trim()]));
  if (!meta.description) throw new Error('SKILL.md ไม่มี description');
  return { description: meta.description, body: m[2].trim() };
}

export class SkillManager {
  constructor({ dir, getDisabled, registry, llm, log, onChange }) {
    Object.assign(this, { dir, getDisabled, registry, llm, log, onChange, skills: [] });
    fs.mkdirSync(dir, { recursive: true });
  }

  reload() {
    this.skills = fs.readdirSync(this.dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map(({ name }) => {
      const skill = { name, enabled: !this.getDisabled().includes(name), description: '', tools: [], error: null };
      try {
        if (!NAME.test(name)) throw new Error('ชื่อโฟลเดอร์ต้องเป็น a-z 0-9 และ -');
        Object.assign(skill, parseSkill(readText(path.join(this.dir, name, 'SKILL.md'))));
        const manifest = readText(path.join(this.dir, name, 'skill.json'));
        if (manifest) {
          const parsed = JSON.parse(manifest);
          if (!checkManifest(parsed)) throw new Error(`skill.json: ${ajv.errorsText(checkManifest.errors)}`);
          skill.tools = parsed.tools;
        }
      } catch (err) { skill.error = err.message; }
      return skill;
    });
    const active = this.active();
    this.registry.replaceSource('skills', [
      ...(active.length ? [{
        name: 'load_skill', permission: 'allow',
        description: 'อ่านขั้นตอนเต็มของสกิลก่อนลงมือทำงานที่ตรงกับสกิลนั้น',
        parameters: { type: 'object', properties: { name: { enum: active.map((s) => s.name) } }, required: ['name'], additionalProperties: false },
        run: ({ name }) => this.skills.find((s) => s.name === name).body,
      }] : []),
      {
        name: 'create_skill',
        description: 'บันทึกสกิลใหม่ เรียก load_skill อ่าน skill-creator ก่อนเสมอ เพื่อถามผู้ใช้ให้ครบก่อนเขียน',
        parameters: draftSchema, preview: readable,
        run: (draft) => ({ created: this.save(draft) }),
      },
      {
        name: 'update_skill', destructive: true,
        description: 'แก้สกิลเดิมตามคำแนะนำของผู้ใช้ ส่งเนื้อหาใหม่ทั้งหมด อ่านของเดิมด้วย load_skill ก่อน',
        parameters: updateSchema,
        preview: (draft) => { if (!this.skills.some((s) => s.name === draft.name)) throw new Error(`ไม่มีสกิล ${draft.name}`); return readable(draft); },
        run: (draft) => ({ updated: this.save(draft, { update: true }) }),
      },
      ...active.flatMap((skill) => skill.tools.map((t) => ({
        name: `skill__${skill.name.replaceAll('-', '_')}__${t.name}`.slice(0, 64),
        description: t.description, parameters: t.parameters, destructive: t.destructive,
        run: (args, { signal }) => runScript(t.command, args, { cwd: path.join(this.dir, skill.name), signal }),
      }))),
    ]);
    this.onChange?.();
  }

  active() { return this.skills.filter((s) => s.enabled && !s.error); }

  watch() {
    this.watcher = fs.watch(this.dir, { recursive: true }, () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => { this.reload(); this.log?.info('skills.reloaded', { count: this.skills.length }); }, 250);
    });
    this.watcher.on('error', (err) => this.log?.warn('skills.watch', { error: err.message }));
  }

  close() { this.watcher?.close(); clearTimeout(this.timer); }

  /** Asks the model for a draft, or for a better version of `current` following the advice in `request`. Nothing is written until save(). */
  async draft(request, current) {
    const { content } = await this.llm.chat({
      task: 'tools',
      messages: [
        { role: 'system', content: `${DRAFT_PROMPT}\n${JSON.stringify(draftSchema)}\nเครื่องมือที่มี: ${this.registry.list().map((t) => t.name).join(', ')}` },
        { role: 'user', content: current ? JSON.stringify({ สกิลเดิม: current, คำแนะนำของผู้ใช้: request }) : request },
      ],
    });
    let draft;
    try { draft = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1)); } catch { throw new Error('โมเดลไม่ได้ตอบเป็นร่างสกิล ลองใหม่หรือเช็ก provider'); }
    if (current) draft.name = current.name;
    if (!checkDraft(draft)) throw new Error(`ร่างสกิลไม่ครบ: ${ajv.errorsText(checkDraft.errors)}`);
    return draft;
  }

  /** Creates a skill, or with `update` replaces the text of an existing one. Its scripts stay, and the old text is kept as SKILL.md.bak. */
  save(draft, { update = false } = {}) {
    if (!checkDraft(draft)) throw new Error(ajv.errorsText(checkDraft.errors));
    const file = path.join(this.dir, draft.name, 'SKILL.md');
    if (fs.existsSync(path.dirname(file)) !== update) throw new Error(update ? `ไม่มีสกิล ${draft.name}` : `มีสกิล ${draft.name} อยู่แล้ว`);
    atomicWrite(file, `---\nname: ${draft.name}\ndescription: ${draft.description.replace(/\s+/g, ' ')}\n---\n\n${draft.instructions.trim()}\n`, { backup: update });
    this.reload();
    return draft.name;
  }
}

// Arguments go in as JSON on stdin, never on a command line, so no shell quoting is involved.
export function runScript([command, ...args], input, { cwd, signal }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, signal, timeout: SCRIPT_TIMEOUT_MS, windowsHide: true, shell: false });
    const out = { stdout: '', stderr: '' };
    for (const k of ['stdout', 'stderr']) child[k].setEncoding('utf8').on('data', (d) => { if (out[k].length < 100_000) out[k] += d; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out.stdout.trim()) : reject(new Error(`สคริปต์จบด้วยโค้ด ${code}: ${out.stderr.slice(0, 300)}`))));
    child.stdin.on('error', () => {}); // the script may exit without reading stdin
    child.stdin.end(JSON.stringify(input));
  });
}
