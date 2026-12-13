import { expect, it } from 'vitest';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WorkspaceConfig } from './config';

it('protects unreadable wrappers and legacy credentials, including on save', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'synod-settings-'));
  const file = path.join(dir,'config.json');
  const secure = {isEncryptionAvailable: () => false, encryptString: (text: string) => Buffer.from(text), decryptString: (data:Buffer) => data.toString()};
  const config = new WorkspaceConfig(file,secure);
  try {
    expect(await config.read()).toEqual({});
    await expect(config.save({ default_plan_runner:'typo' })).rejects.toThrow();
    await expect(config.save({ secret_key:'secret' })).rejects.toThrow();
    await config.save({default_plan_runner:'clipboard'});
    expect(await config.read()).toEqual({default_plan_runner:'clipboard'});
    for (const contents of ['{', '{"encrypted":true,"data":"AAAA"}', '{"default_repo_path":3}']) {
      await writeFile(file, contents);
      await expect(config.read()).rejects.toThrow();
      await expect(config.save({})).rejects.toThrow();
      expect(await readFile(file,'utf8')).toBe(contents);
    }
    await writeFile(file,'{"api_key":"secret","default_repo_path":"~"}');
    expect(await config.read()).toEqual({default_repo_path:'~'});
    await expect(config.save({})).rejects.toThrow();
    secure.isEncryptionAvailable = () => true;
    await config.save({default_repo_path:'~/repo'});
    expect(await readFile(file, 'utf8')).not.toContain('secret');
    expect(await config.read()).toEqual({default_repo_path:'~/repo'});
  } finally { await rm(dir,{recursive:true,force:true}); }
});
