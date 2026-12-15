import fs from 'node:fs';

export function readVersionDuringApply(filename) {
  try {
    return JSON.parse(fs.readFileSync(filename, 'utf8')).version;
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}
