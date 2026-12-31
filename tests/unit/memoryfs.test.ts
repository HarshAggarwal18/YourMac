import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryFs } from '../../src/system/fs/memory';

let fs: MemoryFs;
const H = '/Users/guest';

beforeEach(async () => {
  fs = new MemoryFs({ home: H, quota: 64 * 1024 });
  await fs.ready();
});

const names = async (p: string) => (await fs.list(p)).map((e) => e.name).sort();

describe('MemoryFs', () => {
  it('creates the standard folders', async () => {
    expect(await names(H)).toEqual(expect.arrayContaining(['Desktop', 'Documents', 'Downloads']));
  });

  it('writes, reads and lists files', async () => {
    await fs.writeText(`${H}/Documents/a.txt`, 'hello');
    expect(await fs.readText(`${H}/Documents/a.txt`)).toBe('hello');
    const st = await fs.stat(`${H}/Documents/a.txt`);
    expect(st?.kind).toBe('file');
    expect(st?.size).toBe(5);
  });

  it('refuses to overwrite with mkdir or rename', async () => {
    await fs.mkdir(`${H}/Documents/x`);
    await expect(fs.mkdir(`${H}/Documents/x`)).rejects.toMatchObject({ code: 'EEXIST' });
    await fs.writeText(`${H}/Documents/y.txt`, '');
    await expect(fs.rename(`${H}/Documents/y.txt`, `${H}/Documents/x`)).rejects.toBeTruthy();
  });

  it('will not move a folder into itself', async () => {
    await fs.mkdir(`${H}/Documents/p`);
    await expect(fs.rename(`${H}/Documents/p`, `${H}/Documents/p/q`)).rejects.toBeTruthy();
  });

  it('copies folders deeply', async () => {
    await fs.mkdir(`${H}/Documents/src`);
    await fs.writeText(`${H}/Documents/src/f.txt`, 'one');
    await fs.copy(`${H}/Documents/src`, `${H}/Documents/dst`);
    await fs.writeText(`${H}/Documents/src/f.txt`, 'two');
    expect(await fs.readText(`${H}/Documents/dst/f.txt`)).toBe('one');
  });

  it('moves to the Trash and puts back', async () => {
    await fs.writeText(`${H}/Desktop/t.txt`, 'x');
    await fs.trash(`${H}/Desktop/t.txt`);
    expect(await names(`${H}/Desktop`)).not.toContain('t.txt');
    const trashed = await fs.list(fs.dirs.trash);
    expect(trashed.map((e) => e.name)).toContain('t.txt');
    await fs.putBack(trashed.find((e) => e.name === 't.txt')!.path);
    expect(await names(`${H}/Desktop`)).toContain('t.txt');
  });

  it('deletes for good when trashing something already in the Trash', async () => {
    await fs.writeText(`${H}/Desktop/a.txt`, 'a');
    await fs.writeText(`${H}/Desktop/b.txt`, 'b');
    await fs.trash(`${H}/Desktop/a.txt`);
    await fs.trash(`${H}/Desktop/b.txt`);
    const a = (await fs.list(fs.dirs.trash)).find((e) => e.name === 'a.txt')!;
    await fs.trash(a.path);
    expect(await names(fs.dirs.trash)).toEqual(['b.txt']);
    await fs.emptyTrash();
    expect(await names(fs.dirs.trash)).toEqual([]);
  });

  it('enforces its storage quota', async () => {
    await expect(fs.writeText(`${H}/Documents/big.txt`, 'x'.repeat(200 * 1024))).rejects.toMatchObject({ code: 'ENOSPC' });
  });

  it('finds files by name', async () => {
    await fs.writeText(`${H}/Documents/Quarterly Report.txt`, '');
    const hits = await fs.search('quarterly', 10);
    expect(hits.map((e) => e.name)).toContain('Quarterly Report.txt');
  });
});
