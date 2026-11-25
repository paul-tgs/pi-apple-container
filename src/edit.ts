import fs from 'node:fs';
import YAML from 'yaml';
import { isValidEntry } from './allowlist.ts';
import { ConfigError } from './config.ts';

/** Adds entries to egress.allow, keeping the file's comments; makes the file when there is none. Returns what was new. */
export function addAllowEntries(configPath: string, entries: string[]): string[] {
  const bad = entries.filter((e) => !isValidEntry(e));
  if (bad.length) throw new ConfigError(`Not an allowlist entry: ${bad.join(', ')} (use host, *.domain, host:port or *)`);
  const text = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : '';
  const doc = YAML.parseDocument(text);
  if (doc.errors.length) throw new ConfigError(`${configPath}: ${doc.errors[0]!.message}`);
  if (doc.get('egress') === 'open') throw new ConfigError(`${configPath} has egress: open, so every host is reachable already; replace it with egress: { allow: [...] } to limit it`);
  const current = (doc.getIn(['egress', 'allow']) as YAML.YAMLSeq | undefined)?.toJSON() as string[] | undefined;
  const have = new Set((current ?? []).map((e) => e.toLowerCase()));
  const added = [...new Set(entries.map((e) => e.toLowerCase()))].filter((e) => !have.has(e));
  if (added.length === 0) return [];
  if (current) for (const e of added) doc.addIn(['egress', 'allow'], e);
  else {
    // `egress:` left empty (null) or not a map yet
    if (!YAML.isMap(doc.get('egress', true))) doc.set('egress', doc.createNode({}));
    doc.setIn(['egress', 'allow'], doc.createNode(added));
  }
  fs.writeFileSync(configPath, doc.toString());
  return added;
}

export function removeAllowEntries(configPath: string, entries: string[]): string[] {
  if (!fs.existsSync(configPath)) return [];
  const doc = YAML.parseDocument(fs.readFileSync(configPath, 'utf8'));
  const seq = doc.getIn(['egress', 'allow']) as YAML.YAMLSeq | undefined;
  if (!seq) return [];
  const drop = new Set(entries.map((e) => e.toLowerCase()));
  const removed: string[] = [];
  seq.items = seq.items.filter((item) => {
    const v = String((item as YAML.Scalar).value ?? item).toLowerCase();
    if (!drop.has(v)) return true;
    removed.push(v);
    return false;
  });
  if (removed.length) fs.writeFileSync(configPath, doc.toString());
  return removed;
}
