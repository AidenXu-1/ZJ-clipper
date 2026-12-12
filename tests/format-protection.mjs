import { readFile } from 'node:fs/promises';

/** Keep the original baseline immutable; pin only explicitly accepted changes. */
export async function formatProtection() {
  const frozen = JSON.parse(await readFile(new URL('./fixtures/format-protection.json', import.meta.url), 'utf8'));
  const approved = JSON.parse(await readFile(new URL('./fixtures/format-approved-changes.json', import.meta.url), 'utf8'));
  const expected = { ...frozen };
  const allowed = new Set(['utils/extract-core.ts', 'utils/extractors/feishu.ts', 'entrypoints/content.ts']);
  if (approved.release !== '4.2.1' || Object.keys(approved.files).length !== allowed.size) {
    throw new Error('Unexpected format approval scope');
  }
  for (const [file, change] of Object.entries(approved.files)) {
    if (!allowed.has(file) || frozen[file] !== change.previousSHA256 || !/^[a-f0-9]{64}$/.test(change.approvedSHA256)) {
      throw new Error('Invalid approved format baseline: ' + file);
    }
    expected[file] = change.approvedSHA256;
  }
  return expected;
}
